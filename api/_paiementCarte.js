// ============================================================================
// api/_paiementCarte.js — PAYER PAR CARTE UNE ÉCHÉANCE REFUSÉE : LES RÈGLES
// (23/12/2026, exclu du routing)
// ----------------------------------------------------------------------------
// Un prélèvement GoCardless refusé peut être réglé par carte depuis l'espace
// élève de l'Academy, avec des frais fixes. Ici : qui peut payer quoi, combien,
// et comment un prélèvement réglé par carte doit être lu. AUCUNE écriture.
// Les actions (ouvrir un lien, confirmer, suites) : api/_paiementCarteActions.js.
//
// Réglage : _config/paiement_carte
//   actif (faux), modeTest (vrai : seulement testEmails), frais (40 €, TTC),
//   depuis ('AAAA-MM-JJ', posé à l'allumage : un prélèvement plus ancien exige
//   d'être validé un par un), echeancesValidees { <id opaque>: { par, le } },
//   echeancesFermees { <id opaque>: { par, le, motif, note } } : refus d'un admin,
//   qui l'emporte toujours, même sur un prélèvement récent ouvert d'office,
//   fermeture (faux) : l'espace se ferme quand une échéance ouverte au paiement
//   n'est pas réglée en 7 jours (api/_paiementCarteFermeture.js),
//   emailEleve (faux), emailDepuis : prévenir l'élève par e-mail d'un prélèvement
//   refusé, daté de ce jour ou après (api/_paiementCarteEmail.js).
// Un client en recouvrement ou perdu ne paie plus rien par carte, quelles que
// soient les réponses ci-dessus (api/_recouvrement.js).
// Données : paiements_carte/{id}, Admin SDK seul, aucune règle navigateur.
//   id = empreinte du prélèvement GoCardless : c'est le SEUL identifiant que
//   l'Academy reçoit.
//
// Team fait foi : chez GoCardless le prélèvement reste « failed ».
// ============================================================================
'use strict';

const crypto = require('crypto');
const { db } = require('./_firebaseAdmin');
const Recouvrement = require('./_recouvrement');

const DEFAUTS = { actif: false, modeTest: true, frais: 40, testEmails: [], depuis: null, echeancesValidees: {}, echeancesFermees: {}, fermeture: false, emailEleve: false, emailDepuis: null };
const JOURS_FERMETURE = 7;
const MOTIFS = ['regle_autrement', 'arrangement', 'litige', 'pas_du', 'autre'];
const FRAIS_MAX = 100;
const REFUSES = ['failed', 'customer_approval_denied'];
const EN_RELANCE = ['pending_submission', 'submitted'];
const EMISES = ['validated', 'sent', 'paid'];

function idDe(gcPaymentId) {
  return crypto.createHash('sha256').update('carte:' + gcPaymentId).digest('hex').slice(0, 32);
}
function jourValide(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null; }
function normaliser(d) {
  const c = Object.assign({}, DEFAUTS, d || {});
  const f = Number(c.frais);
  return {
    actif: c.actif === true,
    fermeture: c.fermeture === true,
    emailEleve: c.emailEleve === true,
    modeTest: c.modeTest !== false,
    frais: isFinite(f) && f >= 0 && f <= FRAIS_MAX ? Math.round(f * 100) / 100 : DEFAUTS.frais,
    testEmails: (Array.isArray(c.testEmails) ? c.testEmails : []).map(function (e) { return String(e || '').trim().toLowerCase(); }).filter(Boolean),
    depuis: jourValide(c.depuis),
    emailDepuis: jourValide(c.emailDepuis),
    echeancesValidees: c.echeancesValidees && typeof c.echeancesValidees === 'object' ? c.echeancesValidees : {},
    echeancesFermees: c.echeancesFermees && typeof c.echeancesFermees === 'object' ? c.echeancesFermees : {},
  };
}
async function config() {
  const s = await db.collection('_config').doc('paiement_carte').get();
  return normaliser(s.exists ? s.data() : null);
}

/* { gcPaymentId: document } pour ces clients GoCardless. */
async function lireCartes(customers) {
  const par = {};
  for (let k = 0; k < customers.length; k += 30) {
    const q = await db.collection('paiements_carte').where('gcCustomerId', 'in', customers.slice(k, k + 30)).get();
    q.docs.forEach(function (d) { const x = d.data() || {}; if (x.gcPaymentId) par[x.gcPaymentId] = Object.assign({}, x, { id: d.id }); });
  }
  return par;
}

/* Le document payments de Team qui porte ce prélèvement. Le mandat en dernier :
   il peut servir à plusieurs paiements, dont un seul est alors sûr. */
function paiementDe(p, paiements) {
  const l = p.links || {};
  function par(f) { return paiements.find(f); }
  const direct = (l.instalment_schedule && par(function (x) { return x.gcInstalmentScheduleId === l.instalment_schedule; }))
    || (l.subscription && par(function (x) { return x.gcSubscriptionId === l.subscription; }))
    || par(function (x) { return x.gcPaymentId === p.id; })
    || par(function (x) { return Array.isArray(x.paymentsHistory) && x.paymentsHistory.some(function (h) { return h && h.gcPaymentId === p.id; }); });
  if (direct) return direct;
  const mandat = l.mandate ? paiements.filter(function (x) { return x.gcMandateId === l.mandate; }) : [];
  return mandat.length === 1 ? mandat[0] : null;
}

/* PURE. Un admin l'a ouverte, ou elle est récente et il ne l'a pas fermée. */
function ouverte(cfg, p) {
  const id = idDe(p.id);
  return !cfg.echeancesFermees[id] && (!!cfg.echeancesValidees[id] || (!!cfg.depuis && (p.charge_date || '') >= cfg.depuis));
}

function ajouterJours(ymd, n) {
  const d = new Date(ymd + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/* PURE. Le délai de 7 jours court-il toujours ? Pas vue payable depuis plus de
   2 jours (nouvel essai, règle éteinte, « à décider ») : il repart de zéro. */
function delaiSuivi(doc, jour) {
  const x = doc && doc.delai;
  return !!(x && x.depuis && x.vuLe && ajouterJours(x.vuLe, 2) >= jour);
}
/* Dernier jour pour régler. */
function limiteDe(delai) { return ajouterJours(delai.depuis, JOURS_FERMETURE); }

function fraisDe(cfg, doc) { return doc && doc.fraisRetires ? 0 : cfg.frais; }
function lienValide(doc, maintenant) {
  return !!(doc && doc.etat === 'lien_ouvert' && doc.lien && doc.lien.url && Number(doc.lien.expireLe) > maintenant);
}

/* PURE. o : { cfg, doc, paiement, facture, emails, recouvrement }. `refus` = le prélèvement
   est refusé, ou l'a été et une nouvelle présentation est programmée. */
function eligibilite(p, o) {
  const cfg = o.cfg, doc = o.doc, f = o.facture;
  function non(r) { return { ok: false, raison: r }; }
  if (p.status === 'charged_back') return non('contestation');
  const refusConnu = !!(o.paiement && o.paiement.lastPaymentFailure && o.paiement.lastPaymentFailure.paymentId === p.id)
    || !!(f && f._rejetGc && f._rejetGc.etat === 'actif');
  const du = REFUSES.indexOf(p.status) >= 0
    || (EN_RELANCE.indexOf(p.status) >= 0 && refusConnu)
    || (p.status === 'cancelled' && !!(doc && doc.essaiAnnule));
  if (!du) return non('pas_refuse');
  if (p.currency && p.currency !== 'EUR') return non('devise');
  if (Number(p.amount_refunded) > 0 || !(Number(p.amount) > 0)) return non('montant');
  if (!o.paiement) return non('sans_paiement_team');
  /* Encaissé, facturé, puis rejeté après coup : avoir ou correction à décider. */
  if (f && EMISES.indexOf(f.status) >= 0 && !f._rejetGc) return non('facture_deja_emise');
  if (f && f.status === 'paid') return non('deja_regle');
  if (!o.sansReglage) {
    if (!cfg.actif) return non('eteint');
    if (cfg.modeTest && !(o.emails || []).some(function (e) { return cfg.testEmails.indexOf(e) >= 0; })) return non('mode_test');
    if (o.recouvrement) return non(o.recouvrement.etat);
    if (cfg.echeancesFermees[idDe(p.id)]) return non('fermee');
    if (!ouverte(cfg, p)) return non('a_valider');
  }
  return { ok: true };
}

/* PURE. Les prélèvements GoCardless tels que l'élève doit les lire :
     réglé par carte              → encaissé, moyen « carte »
     nouvel essai annulé au clic  → toujours dû (GoCardless dit « cancelled »,
                                    état normalement masqué)
     payable par carte            → refusé, avec _carte
   Le reste n'est pas touché : éteint, tout est comme avant. */
function adapter(gc, o) {
  const parGc = {};
  o.factures.forEach(function (i) { if (i.gcPaymentId && i._archived !== true) parGc[i.gcPaymentId] = i; });
  const recouvrement = Recouvrement.etatDe(o.paiements);
  const payments = gc.payments.map(function (p) {
    const doc = o.cartes[p.id] || null;
    if (doc && doc.paye) {
      return Object.assign({}, p, { status: 'confirmed', amount_refunded: 0, _moyen: { moyen: 'carte', regleeLe: doc.paye.jour || '' } });
    }
    const e = eligibilite(p, { cfg: o.cfg, doc: doc, paiement: paiementDe(p, o.paiements), facture: parGc[p.id], emails: o.emails, sansReglage: o.sansReglage, recouvrement: recouvrement });
    if (!e.ok) {
      return p.status === 'cancelled' && doc && doc.essaiAnnule ? Object.assign({}, p, { status: 'failed' }) : p;
    }
    if (p.status === 'submitted') return Object.assign({}, p, { _carte: { etat: 'presentation' } });
    const frais = fraisDe(o.cfg, doc);
    const annonce = o.cfg.fermeture && EN_RELANCE.indexOf(p.status) < 0 && delaiSuivi(doc, new Date(o.maintenant).toISOString().slice(0, 10))
      && !doc.delai.leve && !doc.delai.fermeLe;
    return Object.assign({}, p, {
      status: 'failed', _brut: p,
      _carte: Object.assign({
        etat: doc && doc.traitement ? 'verification' : (lienValide(doc, o.maintenant) ? 'en_cours' : 'a_payer'),
        id: idDe(p.id), frais: frais, total: Math.round(Number(p.amount) + frais * 100) / 100,
      }, annonce ? { limite: limiteDe(doc.delai) } : {}),
    });
  });
  return Object.assign({}, gc, { payments: payments });
}

/* PURE. Une échéance à la fois, la plus ancienne d'abord. Une échéance que la
   banque est en train de représenter ne bloque pas les autres. */
function unSeul(lignes) {
  let prise = false;
  lignes.forEach(function (l) {
    if (!l.carte || l.carte.etat === 'presentation') return;
    if (prise) l.carte = { etat: 'apres' };
    prise = true;
  });
  return lignes;
}

/* PURE. Mandat annulé : ce qui ne sera plus prélevé tout seul. `gcPlan` : les
   prélèvements GoCardless du même plan. Rend null si le plan ne le dit pas de
   façon sûre (un admin tranche). */
function resteAPlanifier(p, paiement, gcPlan, cartes, ajouterMois) {
  const l = p.links || {};
  function regle(x) { return cartes[x.id] && cartes[x.id].paye; }
  if (l.instalment_schedule) {
    return gcPlan.filter(function (x) {
      return x.links && x.links.instalment_schedule === l.instalment_schedule && x.id !== p.id && !regle(x) && x.status === 'cancelled';
    }).map(function (x) { return { date: x.charge_date || '', montant: Number(x.amount) / 100 }; })
      .sort(function (a, b) { return a.date.localeCompare(b.date); });
  }
  if (l.subscription) {
    const plan = gcPlan.filter(function (x) { return x.links && x.links.subscription === l.subscription && (x.status !== 'cancelled' || regle(x) || x.id === p.id); });
    const total = Number(paiement && paiement.installmentsCount) || 0;
    if (!total) return null;
    const dernier = plan.map(function (x) { return x.charge_date || ''; }).sort().pop() || p.charge_date;
    const out = [];
    for (let k = 1; k <= total - plan.length; k++) out.push({ date: ajouterMois(dernier, k), montant: Number(p.amount) / 100 });
    return out;
  }
  return [];
}

module.exports = {
  DEFAUTS, FRAIS_MAX, MOTIFS, REFUSES, JOURS_FERMETURE, ouverte, delaiSuivi, limiteDe, idDe, normaliser, config, lireCartes, paiementDe, fraisDe, lienValide,
  eligibilite, adapter, unSeul, resteAPlanifier,
};
