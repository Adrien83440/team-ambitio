// ==========================================================================
// api/gocardless-payment.js
// --------------------------------------------------------------------------
// Déclenche un paiement GoCardless sur un mandat existant.
// - Paiement intégral  → POST /payments
// - Fractionné         → POST /instalment_schedules/create_with_dates
//   (01/12/2026, demande d'Adrien : un paiement fractionné est UN paiement
//   global découpé, l'« Instalment » de GoCardless — plus un abonnement.
//   Le 1er prélèvement peut différer des suivants : echeancier-core.js.
//   Les paiements fractionnés déjà lancés en abonnement continuent tels quels.)
//
// Body : { paymentId }
// Auth : Bearer Firebase ID token — admin, flag paymentsTrigger (tout rôle),
//        ou sales sur ses propres paiements (historique)
// ==========================================================================

const { db, admin } = require('./_firebaseAdmin');
const { requirePaymentsTrigger } = require('./_verifyFirebaseAuth');
const parseBody = require('./_parseBody');
const { notifyCloseSms } = require('./_closeSms');
const { ouvrirSiPaye } = require('./_accesPaiement');
const Echeancier = require('../echeancier-core.js');

const GC_BASE = process.env.GOCARDLESS_ENVIRONMENT === 'sandbox'
  ? 'https://api-sandbox.gocardless.com'
  : 'https://api.gocardless.com';

async function gcRequest(method, path, body) {
  const token = process.env.GOCARDLESS_ACCESS_TOKEN;
  if (!token) throw new Error('GOCARDLESS_ACCESS_TOKEN not configured');
  const resp = await fetch(`${GC_BASE}${path}`, {
    method,
    headers: {
      'Authorization': `Bearer ${token}`,
      'GoCardless-Version': '2015-07-06',
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await resp.json();
  if (!resp.ok) throw new Error(`GoCardless ${resp.status}: ${JSON.stringify(json.error || json)}`);
  return json;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }

  const auth = await requirePaymentsTrigger(req, res);
  if (!auth) return;

  try {
    const { paymentId } = parseBody(req);
    if (!paymentId) { res.status(400).json({ error: 'paymentId requis' }); return; }

    const paySnap = await db.collection('payments').doc(paymentId).get();
    if (!paySnap.exists) { res.status(404).json({ error: 'Paiement introuvable' }); return; }
    const pay = paySnap.data();

    if (!auth.canTriggerAll && pay.createdBy !== auth.uid) {
      res.status(403).json({ error: 'Accès non autorisé' }); return;
    }
    if (!pay.gcMandateId) {
      res.status(400).json({ error: 'Aucun mandat actif — le client doit d\'abord renseigner son IBAN' }); return;
    }
    if (pay.gcPaymentId || pay.gcSubscriptionId || pay.gcInstalmentScheduleId) {
      res.status(400).json({ error: 'Un paiement ou abonnement existe déjà pour ce mandat' }); return;
    }

    const description = pay.description || 'Programme Business Phénix';

    let gcId, gcType, update;

    if (pay.type === 'installments' && pay.installmentsCount > 1) {
      // Échéancier GoCardless (Instalment) : un montant et une date par prélèvement.
      const rep = Echeancier.duPaiement(pay);
      if (!rep || !rep.ok) { res.status(400).json({ error: (rep && rep.erreur) || 'Échéancier invalide' }); return; }
      let startDate = pay.startDate || new Date().toISOString().slice(0, 10);

      // GoCardless refuse une date antérieure à la première date de
      // prélèvement possible du mandat (préavis SEPA) : on cale le 1er
      // prélèvement dessus si la date voulue est trop tôt.
      try {
        const mandateResp = await gcRequest('GET', `/mandates/${pay.gcMandateId}`);
        const npcd = mandateResp && mandateResp.mandates && mandateResp.mandates.next_possible_charge_date;
        if (npcd && startDate < npcd) startDate = npcd;
      } catch (mErr) {
        console.warn('[gocardless-payment] lecture mandat impossible, start_date conservée:', mErr.message);
      }

      const dates = Echeancier.dates(startDate, rep.centimes.length);
      const n = rep.centimes.length;
      const instalments = rep.centimes.map(function (c, k) {
        return { amount: c, charge_date: dates[k], description: ('Échéance ' + (k + 1) + '/' + n + ' — ' + description).slice(0, 140) };
      });
      const isResp = await gcRequest('POST', '/instalment_schedules/create_with_dates', {
        instalment_schedules: {
          name: description.slice(0, 140),
          currency: 'EUR',
          total_amount: rep.centimes.reduce(function (a, b) { return a + b; }, 0),
          instalments: instalments,
          metadata: { team_payment: String(paymentId).slice(0, 50) },
          links: { mandate: pay.gcMandateId }
        }
      });
      gcId = isResp.instalment_schedules.id;
      gcType = 'instalment_schedule';
      update = {
        gcInstalmentScheduleId: gcId,
        gcScheduleStatus: isResp.instalment_schedules.status || 'pending',
        status: 'active',
        paidCount: 0,
        startDate,
        firstInstallmentAmount: rep.premier,
        installmentAmount: rep.suivant,
        echeances: rep.montants.map(function (m, k) { return { n: k + 1, date: dates[k], amount: m }; }),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      };
    } else {
      // Paiement unique
      const payResp = await gcRequest('POST', '/payments', {
        payments: {
          amount: Math.round(pay.totalAmount * 100),
          currency: 'EUR',
          description,
          links: { mandate: pay.gcMandateId }
        }
      });
      gcId = payResp.payments.id;
      gcType = 'payment';
      update = {
        gcPaymentId: gcId,
        status: 'active',
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      };
    }

    await db.collection('payments').doc(paymentId).update(update);
    /* Signé + prélèvement parti = close : SMS « Nouvelle vente » (21/10/2026).
       Avant res.json — Vercel coupe la fonction dès la réponse. Ne lève jamais. */
    await notifyCloseSms(pay.leadId, 'paiement');
    /* L'Academy s'ouvre au paiement (30/10/2026). Ne lève jamais. */
    await ouvrirSiPaye(pay.leadId, 'paiement');
    res.json({ gcId, gcType });

  } catch (e) {
    console.error('[gocardless-payment]', e.message);
    res.status(500).json({ error: e.message });
  }
};
