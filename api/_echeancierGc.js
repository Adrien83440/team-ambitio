// ============================================================================
// api/_echeancierGc.js — ÉCHÉANCIERS GOCARDLESS (« Instalment ») ↔ payments
// ----------------------------------------------------------------------------
// 01/12/2026 : un paiement fractionné est désormais un échéancier GoCardless
// (api/gocardless-payment.js, POST /instalment_schedules/create_with_dates),
// relié au document payments par `gcInstalmentScheduleId`.
//
// La Cloud Function onWebhookInbox ne connaît pas cet objet, et un événement
// « payments » de GoCardless ne porte que l'identifiant du prélèvement (pas
// le mandat ni l'échéancier) : elle ne retrouvait déjà pas les mensualités
// des anciens abonnements. Plutôt que de la redéployer, le webhook Vercel
// (api/gocardless-webhook.js) traite ici, AVANT d'écrire webhook_inbox :
//   · instalment_schedules.* → état de l'échéancier sur le paiement
//     (created / completed / cancelled / errored ; creation_failed → le
//     paiement redevient « mandat actif », sans échéancier, pour pouvoir être
//     relancé — l'erreur est gardée dans gcScheduleFailure) ;
//   · payments.paid_out d'un prélèvement de l'échéancier → paidCount,
//     paidAmount, paymentsHistory (une seule fois par prélèvement, même
//     format que la Cloud Function) ; échec → lastPaymentFailure ;
//     confirmed → lastPaymentEvent.
// La facture, elle, reste faite par la Cloud Function (une par prélèvement
// encaissé, au montant réel) : rien ne change de ce côté.
// Ne lève jamais : un échec ici ne doit pas faire échouer le webhook.
// ============================================================================

const ETAT_ECHEANCIER = {
  created: 'active', resumed: 'active', completed: 'completed', cancelled: 'cancelled',
  errored: 'errored', creation_failed: 'creation_failed',
};
const ECHECS = ['failed', 'cancelled', 'charged_back', 'chargeback_settled', 'customer_approval_denied'];
const MAX_LECTURES = 25;

async function docDeLEcheancier(db, scheduleId) {
  if (!scheduleId) return null;
  const q = await db.collection('payments').where('gcInstalmentScheduleId', '==', scheduleId).limit(1).get();
  return q.empty ? null : q.docs[0].ref;
}

async function surEcheancier(db, admin, ev) {
  const id = ev.links && ev.links.instalment_schedule;
  const ref = await docDeLEcheancier(db, id);
  if (!ref) return;
  const FV = admin.firestore.FieldValue;
  const etat = ETAT_ECHEANCIER[ev.action] || ev.action || '';
  const trace = { action: ev.action || '', eventId: ev.id || null, at: new Date().toISOString(), cause: (ev.details && ev.details.cause) || '', description: (ev.details && ev.details.description) || '' };
  const upd = { gcScheduleStatus: etat, gcScheduleHistory: FV.arrayUnion(trace), gcLastSyncAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp() };
  if (ev.action === 'completed') upd.status = 'completed';
  else if (ev.action === 'cancelled') upd.status = 'cancelled';
  else if (ev.action === 'creation_failed') {
    /* Aucun prélèvement n'a été créé : on rend la main pour relancer. */
    upd.status = 'mandate_active';
    upd.gcInstalmentScheduleId = FV.delete();
    upd.gcScheduleFailure = Object.assign({ scheduleId: id }, trace);
  }
  await ref.update(upd);
}

async function surPrelevement(db, admin, ev, gcGet) {
  const pid = ev.links && ev.links.payment;
  if (!pid) return;
  const pm = await gcGet('/payments/' + encodeURIComponent(pid));
  const p = pm && pm.payments;
  const sid = p && p.links && p.links.instalment_schedule;
  if (!sid) return; // prélèvement hors échéancier : la Cloud Function s'en occupe comme avant
  const ref = await docDeLEcheancier(db, sid);
  if (!ref) return;
  const FV = admin.firestore.FieldValue;
  if (ev.action === 'paid_out') {
    const amount = Math.round(Number(p.amount) || 0) / 100;
    await db.runTransaction(async function (t) {
      const snap = await t.get(ref);
      const d = snap.exists ? (snap.data() || {}) : {};
      const deja = Array.isArray(d.paymentsHistory) && d.paymentsHistory.some(function (h) { return h && h.gcPaymentId === pid; });
      const upd = { lastPaymentEvent: { action: 'paid_out', paymentId: pid, at: new Date().toISOString() }, gcLastSyncAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp() };
      if (!deja) {
        upd.paidCount = FV.increment(1);
        upd.paidAmount = FV.increment(amount);
        upd.paymentsHistory = FV.arrayUnion({ amount: amount, date: p.charge_date || '', gcPaymentId: pid, status: 'paid_out', eventAt: new Date().toISOString() });
      }
      t.update(ref, upd);
    });
  } else if (ev.action === 'confirmed') {
    await ref.update({ lastPaymentEvent: { action: 'confirmed', paymentId: pid, at: new Date().toISOString() }, gcLastSyncAt: FV.serverTimestamp() });
  } else if (ECHECS.indexOf(ev.action) >= 0) {
    await ref.update({ lastPaymentFailure: { action: ev.action, paymentId: pid, at: new Date().toISOString() }, gcLastSyncAt: FV.serverTimestamp() });
  }
}

/* events : la liste reçue par le webhook. gcGet(path) → JSON ou null. */
async function traiterEvenements(db, admin, events, gcGet) {
  let lectures = 0;
  for (const ev of events || []) {
    if (!ev || typeof ev !== 'object') continue;
    try {
      if (ev.resource_type === 'instalment_schedules') await surEcheancier(db, admin, ev);
      else if (ev.resource_type === 'payments' && (ev.action === 'paid_out' || ev.action === 'confirmed' || ECHECS.indexOf(ev.action) >= 0)) {
        if (lectures >= MAX_LECTURES) continue; // le reste : resynchro par api/gocardless-status
        lectures++;
        await surPrelevement(db, admin, ev, gcGet);
      }
    } catch (e) {
      console.warn('[echeancierGc]', ev.resource_type, ev.action, e && e.message);
    }
  }
}

module.exports = { traiterEvenements, ETAT_ECHEANCIER };
