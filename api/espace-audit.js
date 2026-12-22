// ============================================================================
// api/espace-audit.js — LECTURE SEULE, TEMPORAIRE (22/12/2026)
// ----------------------------------------------------------------------------
// Contrôle à blanc de l'espace élève : combien de comptes Academy sont reliés
// sans ambiguïté à leurs paiements et factures ? N'ÉCRIT RIEN.
//
//   POST { eleves: [{ h: [empreintes d'e-mail], v, acces, off }] }
//   En-tête x-audit-key = variable Vercel ESPACE_AUDIT_KEY (preview de la
//   branche espace-eleve seulement). Absente ou fausse → 404.
//
// Les e-mails arrivent en empreintes (HMAC avec la même clé) ; la réponse ne
// contient que des TOTAUX. Ne pas fusionner sur main.
// ============================================================================
'use strict';

const crypto = require('crypto');
const { db } = require('./_firebaseAdmin');
const { indexer, rapprocher, croiser } = require('./_espaceEleve');

const EMISES = ['validated', 'sent', 'paid'];

function keyOk(req) {
  const want = String(process.env.ESPACE_AUDIT_KEY || '');
  const got = String((req.headers && req.headers['x-audit-key']) || '');
  if (want.length < 24 || got.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

async function lire(col, champs) {
  const s = await db.collection(col).select.apply(db.collection(col), champs).get();
  return s.docs.map(function (d) { return Object.assign({}, d.data(), { id: d.id }); });
}
function plus(o, k, n) { o[k] = (o[k] || 0) + (n === undefined ? 1 : n); }

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!keyOk(req) || req.method !== 'POST') { res.status(404).json({ error: 'Not found' }); return; }
  const eleves = req.body && Array.isArray(req.body.eleves) ? req.body.eleves : [];
  if (!eleves.length) { res.status(400).json({ error: 'eleves requis' }); return; }

  try {
    const lus = await Promise.all([
      lire('signature_requests', ['status', 'audience', 'leadId', 'clientEmail', 'signers']),
      lire('leads', ['email', '_merged']),
      lire('payments', ['leadId', 'leadEmail', 'contractRequestId', 'gcCustomerId', 'gcPaymentId', 'gcSubscriptionId', 'gcInstalmentScheduleId', 'paymentsHistory', 'status', 'type']),
      lire('invoice_clients', ['email', 'gcCustomerId', 'gocardlessCustomerId', 'billingScope']),
      lire('invoices', ['clientId', 'gcPaymentId', 'status', 'pdfHash', '_archived', '_rejetGc.etat']),
      db.collection('_config').doc('billing').get(),
    ]);
    const billing = lus[5].exists ? lus[5].data() : {};
    const secret = process.env.ESPACE_AUDIT_KEY;
    const ix = indexer({
      contrats: lus[0], leads: lus[1], paiements: lus[2], fiches: lus[3], factures: lus[4],
      eiCustomerIds: Array.isArray(billing.eiCustomerIds) ? billing.eiCustomerIds : [],
    }, function (e) { return crypto.createHmac('sha256', secret).update(e).digest('hex'); });

    const R = croiser(eleves.map(function (x) { return rapprocher(x.h, ix); }));
    const out = {
      lus: { contrats: lus[0].length, leads: lus[1].length, paiements: lus[2].length, fiches: lus[3].length, factures: lus[4].length },
      eleves: eleves.length, parGroupe: {}, raisons: {}, relies: {},
    };
    R.forEach(function (r, n) {
      const x = eleves[n];
      const g = (x.off ? 'desactive' : (x.acces ? 'actif' : 'sans_acces')) + ' · ' + (x.v === 'v2' ? 'nouveau_parcours' : 'ancien_espace');
      out.parGroupe[g] = out.parGroupe[g] || {};
      plus(out.parGroupe[g], r.etat);
      r.raisons.forEach(function (k) { plus(out.raisons, k); });
      if (r.etat !== 'relie' && r.etat !== 'relie_email') return;
      const s = out.relies[r.etat] = out.relies[r.etat] || {};
      const emises = r.factures.filter(function (i) { return EMISES.indexOf(i.status) >= 0; });
      plus(s, 'eleves');
      plus(s, 'avec_facture_emise', emises.length ? 1 : 0);
      plus(s, 'factures_emises', emises.length);
      plus(s, 'factures_sans_pdf', emises.filter(function (i) { return !i.pdfHash; }).length);
      plus(s, 'brouillons_en_attente', r.factures.filter(function (i) { return i.status === 'draft'; }).length);
      plus(s, 'factures_de_rejet', r.factures.filter(function (i) { return i._rejetGc && i._rejetGc.etat; }).length);
      plus(s, 'sans_payeur_gocardless', r.customers.length ? 0 : 1);
      plus(s, 'avec_ancien_abonnement', r.paiements.some(function (p) { return p.gcSubscriptionId; }) ? 1 : 0);
      plus(s, 'avec_echeancier', r.paiements.some(function (p) { return p.gcInstalmentScheduleId; }) ? 1 : 0);
    });
    res.status(200).json(out);
  } catch (e) {
    console.error('[espace-audit]', e && e.message);
    res.status(500).json({ error: 'internal' });
  }
};
