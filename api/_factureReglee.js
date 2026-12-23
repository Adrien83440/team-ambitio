// ============================================================================
// api/_factureReglee.js — MARQUER UNE FACTURE ÉMISE COMME PAYÉE
// (sorti d'invoice-mark-paid.js le 23/12/2026, exclu du routing)
// ----------------------------------------------------------------------------
// Partie commune au bouton de l'admin (api/invoice-mark-paid.js) et au
// règlement par carte d'une échéance refusée (api/_paiementCarteActions.js).
// L'appelant a déjà vérifié que la facture est émise et pas encore payée.
// ============================================================================
'use strict';

const { admin } = require('./_firebaseAdmin');
const qontoFlow = require('./_qonto-invoice-flow');

/* o : { montant, le: Date, via, ref, par, parEmail, plus } — `plus` : champs
   ajoutés à la même écriture. Rend le résultat du report chez Qonto, ou null. */
async function marquerPayee(invRef, invoice, o) {
  await invRef.update(Object.assign({
    status: 'paid',
    paidAt: admin.firestore.Timestamp.fromDate(o.le),
    paidAmount: o.montant,
    paidVia: o.via,
    paymentRef: o.ref || null,
    paidBy: o.par,
    paidByEmail: o.parEmail || null,
    paidMarkedAt: admin.firestore.FieldValue.serverTimestamp(),
    timeline: admin.firestore.FieldValue.arrayUnion({
      type: 'invoice_paid',
      at: new Date().toISOString(),
      by: o.par,
      byEmail: o.parEmail || null,
      amount: o.montant,
      via: o.via,
      ref: o.ref || null,
    }),
  }, o.plus || {}));

  /* ── Report du paiement chez Qonto ──
     Uniquement si la facture y existe déjà : une facture en PDF maison n'a
     rien à y synchroniser. On ne regarde volontairement PAS le flag
     d'activation — si la facture est chez Qonto, elle doit y rester juste,
     même si la génération a été désactivée entre-temps.

     Best-effort strict : le marquage dans Alteore est déjà écrit et fait
     foi. Un échec Qonto est tracé sur la facture, jamais remonté en erreur —
     sinon un incident chez eux empêcherait d'encaisser chez nous.

     L'écriture de la trace précède la réponse HTTP : Vercel coupe la
     fonction dès res.end(). */
  const qontoInvoiceId = (invoice.qonto && invoice.qonto.invoiceId) || null;
  if (!qontoInvoiceId) return null;
  const qontoPaid = await qontoFlow.markPaidAtQonto(qontoInvoiceId, o.le);
  try {
    await invRef.update({
      'qonto.paidSyncedAt': qontoPaid.ok ? admin.firestore.FieldValue.serverTimestamp() : null,
      'qonto.paidSyncError': qontoPaid.ok ? null : (qontoPaid.reason || 'échec'),
    });
  } catch (traceErr) {
    console.error('[facture-reglee] trace Qonto non écrite:', traceErr && traceErr.message);
  }
  return qontoPaid;
}

module.exports = { marquerPayee };
