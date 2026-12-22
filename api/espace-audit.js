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
/* Nom sans accent, mots triés : même règle que la route de l'Academy. */
function nomCle(x) {
  const s = String(x || '');
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).sort().join(' ');
}
function plus(o, k, n) { o[k] = (o[k] || 0) + (n === undefined ? 1 : n); }

/* Second passage : pourquoi certains élèves n'ont rien ? Le nom ne RELIE
   jamais : il compte seulement les cas à vérifier par une personne. */
function passage2(eleves, R, lus, ix, h) {
  const emises = lus[4].filter(function (i) { return i._archived !== true && EMISES.indexOf(i.status) >= 0; });
  const nb = {};
  emises.forEach(function (i) { plus(nb, i.clientId || '-'); });
  const parNom = {}, coachEmail = {}, coachNom = {};
  function noter(nom, o) { const c = nomCle(nom); if (c.length > 3) { const k = h('nom:' + c); (parNom[k] = parNom[k] || []).push(o); } }
  lus[3].forEach(function (f) {
    const cs = [f.gcCustomerId, f.gocardlessCustomerId].filter(Boolean);
    const o = { id: f.id, ei: f.billingScope === 'ei' || cs.some(function (c) { return ix.ei[c]; }), payeur: cs.length > 0, factures: nb[f.id] || 0 };
    noter((f.contactFirstName || '') + ' ' + (f.contactLastName || ''), o); noter(f.companyName, o);
  });
  lus[2].forEach(function (p) { if (p.gcCustomerId) noter(p.leadName, { id: 'p:' + p.gcCustomerId, payeur: true, factures: 0 }); });
  lus[6].forEach(function (c) {
    const e = String(c.email || '').trim().toLowerCase(); if (e) coachEmail[h(e)] = 1;
    const n = nomCle(c.nom || c.name); if (n.length > 3) coachNom[h('nom:' + n)] = 1;
  });

  const out = { actifs_sans_rien: { total: 0, cause: {}, annee_contrat: {}, fiche_coaching: {} }, email_sans_facture: { total: 0, cause: {} }, factures: {} };
  const rattachees = {}, homonymes = {};
  R.forEach(function (r, n) {
    const x = eleves[n];
    if (r.etat === 'relie' || r.etat === 'relie_email') r.fiches.forEach(function (f) { rattachees[f.id] = 1; });
    const vus = [].concat.apply([], (x.n || []).map(function (k) { return parNom[k] || []; }));
    vus.forEach(function (o) { homonymes[o.id] = 1; });
    if (x.acces && !x.off && (r.etat === 'sans_finance' || r.etat === 'introuvable')) {
      const a = out.actifs_sans_rien; a.total++;
      const c = vus.some(function (o) { return o.ei; }) ? 'meme_nom_client_EI'
        : vus.some(function (o) { return o.factures; }) ? 'meme_nom_avec_factures'
          : vus.some(function (o) { return o.payeur; }) ? 'meme_nom_avec_paiement'
            : vus.length ? 'meme_nom_fiche_vide' : 'aucun_nom_correspondant';
      plus(a.cause, c);
      plus(a.annee_contrat, x.an || 'inconnue');
      plus(a.fiche_coaching, x.h.some(function (k) { return coachEmail[k]; }) ? 'par_email' : ((x.n || []).some(function (k) { return coachNom[k]; }) ? 'par_nom_seulement' : 'aucune'));
    }
    if (r.etat === 'relie_email' && !r.factures.some(function (i) { return EMISES.indexOf(i.status) >= 0; })) {
      const m = out.email_sans_facture; m.total++;
      const paye = r.paiements.some(function (p) { return p.paidCount > 0 || (p.paymentsHistory || []).length; });
      plus(m.cause, (r.fiches.length ? 'fiche' : 'sans_fiche') + (paye ? '_paye' : '_rien_encaisse') + (r.factures.length ? '_brouillons' : ''));
      r.paiements.forEach(function (p) { plus(m.statuts = m.statuts || {}, p.status || 'vide'); });
    }
  });
  const f = out.factures; f.emises = emises.length;
  f.rattachees = emises.filter(function (i) { return rattachees[i.clientId]; }).length;
  const reste = emises.filter(function (i) { return !rattachees[i.clientId]; });
  f.non_rattachees_meme_nom_qu_un_eleve = reste.filter(function (i) { return homonymes[i.clientId]; }).length;
  f.non_rattachees_sans_eleve = reste.length - f.non_rattachees_meme_nom_qu_un_eleve;
  f.clients_sans_eleve = new Set(reste.filter(function (i) { return !homonymes[i.clientId]; }).map(function (i) { return i.clientId || '-'; })).size;
  return out;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!keyOk(req) || req.method !== 'POST') { res.status(404).json({ error: 'Not found' }); return; }
  const eleves = req.body && Array.isArray(req.body.eleves) ? req.body.eleves : [];
  if (!eleves.length) { res.status(400).json({ error: 'eleves requis' }); return; }

  try {
    const lus = await Promise.all([
      lire('signature_requests', ['status', 'audience', 'leadId', 'clientEmail', 'signers']),
      lire('leads', ['email', '_merged']),
      lire('payments', ['leadId', 'leadEmail', 'contractRequestId', 'gcCustomerId', 'gcPaymentId', 'gcSubscriptionId', 'gcInstalmentScheduleId', 'paymentsHistory', 'status', 'type', 'leadName', 'paidCount']),
      lire('invoice_clients', ['email', 'gcCustomerId', 'gocardlessCustomerId', 'billingScope', 'contactFirstName', 'contactLastName', 'companyName']),
      lire('invoices', ['clientId', 'gcPaymentId', 'status', 'pdfHash', '_archived', '_rejetGc.etat']),
      db.collection('_config').doc('billing').get(),
      lire('clients', ['email', 'nom', 'name']),
    ]);
    const billing = lus[5].exists ? lus[5].data() : {};
    const secret = process.env.ESPACE_AUDIT_KEY;
    const h = function (e) { return crypto.createHmac('sha256', secret).update(e).digest('hex'); };
    const ix = indexer({
      contrats: lus[0], leads: lus[1], paiements: lus[2], fiches: lus[3], factures: lus[4],
      eiCustomerIds: Array.isArray(billing.eiCustomerIds) ? billing.eiCustomerIds : [],
    }, h);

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
    out.passage2 = passage2(eleves, R, lus, ix, h);
    res.status(200).json(out);
  } catch (e) {
    console.error('[espace-audit]', e && e.message);
    res.status(500).json({ error: 'internal' });
  }
};
