// ============================================================================
// api/_paiementCarteActions.js — ÉCHÉANCE REFUSÉE RÉGLÉE PAR CARTE : LES ACTES
// (23/12/2026, exclu du routing ; règles : api/_paiementCarte.js)
// ----------------------------------------------------------------------------
//   ouvrir(emails, id)      l'élève clique : on recalcule tout, on crée UN lien,
//                           on annule le nouvel essai programmé chez GoCardless,
//                           PUIS on donne l'adresse du lien.
//   verifier(emails, id)    sa page demande où en est le paiement.
//   confirmer(id)           relit le paiement chez Qonto. Seul chemin vers
//                           « réglé » ; rejouable sans effet.
//   suites(id)              Collecté, facture, Academy, note GoCardless, alerte.
//                           Chaque suite est notée quand elle est faite ; ce qui
//                           échoue est repris par le passage régulier.
//   filtrerEvenements(ev)   webhook GoCardless : un prélèvement réglé par carte
//                           ne repart pas. Rend les événements à traiter
//                           normalement.
//   passage()               toutes les 10 minutes (api/paiement-carte-cron.js).
//
// paiements_carte/{id} : gcPaymentId, gcCustomerId, gcMandateId, paymentId,
//   leadId, emails, nom, date, echeanceCentimes, fraisCentimes, totalCentimes,
//   etat (lien_ouvert | abandonne | paye), lien { id, url, creeLe, expireLe,
//   totalCentimes }, liensPasses, lienIds, traitement, annulationDemandeeLe,
//   essaiAnnule, fraisRetires { par, le }, paye { le, jour, centimes, methode,
//   qontoPaymentId, lienId }, suites { … }, suitesEnCours, alertes { … },
//   reste, historique.
//
// AUCUN remboursement n'est fait ici : un double paiement prévient les admins.
// ============================================================================
'use strict';

const { admin, db } = require('./_firebaseAdmin');
const C = require('./_paiementCarte');
const F = require('./_espaceFinances');
const Q = require('./_qontoLiens');
const Fermeture = require('./_paiementCarteFermeture');
const Email = require('./_paiementCarteEmail');
const Echeancier = require('../echeancier-core.js');

const FV = admin.firestore.FieldValue;
const DUREE_LIEN_MS = 2 * 3600000;
const HEURE = 3600000, JOUR = 86400000;
const GC_BASE = process.env.GOCARDLESS_ENVIRONMENT === 'sandbox' ? 'https://api-sandbox.gocardless.com' : 'https://api.gocardless.com';
const PASSES = ['confirmed', 'paid_out'];
const MANDAT_MORT = ['cancelled', 'failed', 'expired', 'consumed', 'blocked', 'suspended_by_payer'];

function refDe(id) { return db.collection('paiements_carte').doc(id); }
function trace(quoi, plus) { return FV.arrayUnion(Object.assign({ le: new Date().toISOString(), quoi: quoi }, plus || {})); }
function refus(code) { return { ok: false, code: code }; }
function euros(c) { return (c / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\u202f/g, ' ') + ' €'; }
function jourFr(ymd) { const p = String(ymd || '').split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : ''; }

/* ── GoCardless ── */
async function gc(methode, chemin, corps, idem) {
  const h = { Authorization: 'Bearer ' + process.env.GOCARDLESS_ACCESS_TOKEN, 'GoCardless-Version': '2015-07-06', Accept: 'application/json' };
  if (corps) h['Content-Type'] = 'application/json';
  if (idem) h['Idempotency-Key'] = idem;
  const r = await fetch(GC_BASE + chemin, { method: methode, headers: h, body: corps ? JSON.stringify(corps) : undefined, signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(function () { return {}; });
  if (!r.ok) { const e = new Error('GoCardless ' + r.status); e.status = r.status; throw e; }
  return j;
}
async function lirePrelevement(id) { return (await gc('GET', '/payments/' + encodeURIComponent(id))).payments; }

/* Rend 'ok' quand ce prélèvement ne peut plus partir ; sinon pourquoi. */
async function bloquerPrelevement(ref, doc) {
  const p = await lirePrelevement(doc.gcPaymentId);
  if (p.status === 'failed' || p.status === 'customer_approval_denied') return 'ok';
  if (p.status === 'cancelled') return doc.essaiAnnule || doc.annulationDemandeeLe ? 'ok' : 'annule';
  if (PASSES.indexOf(p.status) >= 0) return 'deja_paye';
  if (p.status !== 'pending_submission') return p.status === 'submitted' ? 'presentation' : 'indisponible';
  /* Noté AVANT : l'événement « cancelled » de GoCardless peut arriver aussitôt
     et ne doit pas être pris pour un nouvel échec. */
  await ref.update({ annulationDemandeeLe: Date.now() });
  try {
    await gc('POST', '/payments/' + encodeURIComponent(p.id) + '/actions/cancel', {});
  } catch (e) {
    const relu = await lirePrelevement(p.id);
    if (relu.status !== 'cancelled') {
      await ref.update({ annulationDemandeeLe: null, historique: trace('annulation_refusee', { statut: relu.status }) });
      return relu.status === 'submitted' ? 'presentation' : 'indisponible';
    }
  }
  await ref.update({ essaiAnnule: true, historique: trace('nouvel_essai_annule') });
  return 'ok';
}

/* ── Alertes aux admins (cloche de Team), une seule fois par sujet ── */
async function admins() {
  const s = await db.collection('users').where('role', '==', 'admin').get();
  return s.docs.filter(function (d) { return ['disabled', 'archived'].indexOf((d.data() || {}).status) < 0; }).map(function (d) { return d.id; });
}
async function alerter(id, sujet, texte) {
  const doc = await db.runTransaction(async function (t) {
    const s = await t.get(refDe(id));
    const d = s.data() || {};
    if (d.alertes && d.alertes[sujet]) return null;
    const maj = {}; maj['alertes.' + sujet] = Date.now(); maj.historique = trace('alerte', { sujet: sujet });
    t.update(refDe(id), maj);
    return d;
  });
  if (!doc) return;
  const lot = db.batch();
  (await admins()).forEach(function (uid) {
    lot.set(db.collection('inbox_notifications').doc(), {
      ownerUid: uid, type: 'paiement_carte_' + sujet, authorUid: null, authorName: 'Paiements par carte',
      leadId: doc.leadId || null, leadName: doc.nom || '', preview: ((doc.nom ? doc.nom + ' : ' : '') + texte).slice(0, 300),
      deepLinkUrl: '/admin-paiement-carte.html', createdAt: FV.serverTimestamp(), readBy: {},
    });
  });
  try { await lot.commit(); } catch (e) {
    const maj = {}; maj['alertes.' + sujet] = null;
    await refDe(id).update(maj);
    throw e;
  }
}

/* ── L'élève clique ── */
async function ouvrir(emails, id) {
  const cfg = await C.config();
  if (!cfg.actif) return refus('indisponible');
  const vu = await F.lignesCarte(emails);
  const ligne = vu.lignes.find(function (l) { return l.carte.id === id; });
  if (!ligne) return refus(vu.lignes.some(function (l) { return l.carte.etat === 'presentation'; }) ? 'presentation' : 'indisponible');
  if (ligne.carte.etat === 'verification') return refus('verification');

  const p = ligne._gc, ref = refDe(id);
  const paiement = C.paiementDe(p, vu.dossier.paiements);
  const totalCentimes = Math.round(ligne.carte.total * 100), fraisCentimes = Math.round(ligne.carte.frais * 100);

  /* Un seul lien actif : deux clics simultanés passent ici l'un après l'autre. */
  const etape = await db.runTransaction(async function (t) {
    const s = await t.get(ref);
    const d = s.exists ? (s.data() || {}) : {};
    if (d.paye) return { code: 'deja_paye' };
    if (Number(d.verrou) > Date.now()) return { code: 'patientez' };
    const reprise = C.lienValide(d, Date.now()) && d.lien.totalCentimes === totalCentimes;
    t.set(ref, {
      gcPaymentId: p.id, gcCustomerId: paiement.gcCustomerId || vu.dossier.customers[0], gcMandateId: (p.links && p.links.mandate) || null,
      paymentId: paiement.id, leadId: paiement.leadId || null, emails: emails, nom: paiement.leadName || '',
      date: p.charge_date || '', echeanceCentimes: p.amount, verrou: Date.now() + 45000, creeLe: d.creeLe || Date.now(), majLe: Date.now(),
    }, { merge: true });
    return { reprise: reprise, doc: d };
  });
  if (etape.code) return refus(etape.code);

  let lien = etape.reprise ? etape.doc.lien : null;
  try {
    if (!lien) {
      await Q.verifierTitulaire();
      if (etape.doc.etat === 'lien_ouvert' && etape.doc.lien) {
        const f = await fermerLien(id);
        if (f !== 'ferme') return refus(f === 'paye' ? 'deja_paye' : 'verification');
      }
      const lignes = [{ titre: 'Échéance du ' + jourFr(p.charge_date), description: 'Montant TTC. La facture est envoyée séparément.', centimes: p.amount }];
      if (fraisCentimes) lignes.push({ titre: 'Frais de rejet', description: 'Indemnité forfaitaire pour prélèvement non abouti.', centimes: fraisCentimes });
      const cree = await Q.creer({ lignes: lignes });
      lien = { id: cree.id, url: cree.url, creeLe: Date.now(), expireLe: Date.now() + DUREE_LIEN_MS, totalCentimes: totalCentimes, fraisCentimes: fraisCentimes };
      try {
        await ref.update({ etat: 'lien_ouvert', lien: lien, lienIds: FV.arrayUnion(lien.id), fraisCentimes: fraisCentimes, totalCentimes: totalCentimes, traitement: false, historique: trace('lien_cree', { lien: lien.id, total: totalCentimes }) });
      } catch (e) { await Q.desactiver(lien.id).catch(function () {}); throw e; }
    }
    const frais = (await ref.get()).data() || {};
    let blocage;
    try { blocage = await bloquerPrelevement(ref, frais); }
    catch (e) { blocage = 'indisponible'; console.warn('[paiement-carte] GoCardless', e && e.message); }
    if (blocage !== 'ok') {
      await fermerLien(id);
      return refus(blocage);
    }
    return { ok: true, etat: 'en_cours', url: lien.url };
  } catch (e) {
    console.error('[paiement-carte] ouverture', e && e.code, e && e.message);
    return refus('indisponible');
  } finally {
    await ref.update({ verrou: 0 }).catch(function () {});
  }
}

/* Ferme le lien en cours, puis relit ses paiements : l'élève a pu payer juste
   avant. Rend 'ferme' | 'paye' | 'traitement'. */
async function fermerLien(id) {
  const ref = refDe(id);
  const lien = ((await ref.get()).data() || {}).lien;
  if (!lien) return 'ferme';
  const ferme = await Q.desactiver(lien.id);
  const c = await confirmer(id);
  if (c.etat === 'paye') return 'paye';
  if (c.etat === 'verification' || ferme !== 'ferme') return 'traitement';
  await ref.update({ etat: 'abandonne', lien: null, liensPasses: FV.arrayUnion(lien), abandonneLe: Date.now(), majLe: Date.now(), historique: trace('lien_ferme', { lien: lien.id }) });
  return 'ferme';
}

async function verifier(emails, id) {
  const s = await refDe(id).get();
  const d = s.exists ? (s.data() || {}) : null;
  if (!d || !(d.emails || []).some(function (e) { return emails.indexOf(e) >= 0; })) return refus('introuvable');
  if (d.paye) return { ok: true, etat: 'paye' };
  if (d.etat !== 'lien_ouvert') return { ok: true, etat: 'a_payer' };
  return Object.assign({ ok: true }, await confirmer(id));
}

/* ── Confirmation ── */
async function confirmer(id) {
  const ref = refDe(id);
  const s = await ref.get();
  if (!s.exists) return { etat: 'inconnu' };
  const d = s.data() || {};
  const liens = (d.lien ? [d.lien] : []).concat(d.liensPasses || []);
  let enTraitement = false;
  const recus = [];
  for (const lien of liens) {
    if (Date.now() - Number(lien.creeLe) > 10 * JOUR) continue;
    for (const p of await Q.paiements(lien.id)) {
      if (p.statut === 'pending' || p.statut === 'authorized') enTraitement = true;
      if (p.statut !== 'paid') continue;
      if (p.devise !== 'EUR' || p.centimes !== lien.totalCentimes) {
        await alerter(id, 'montant', 'paiement par carte reçu pour un montant inattendu (' + euros(p.centimes) + '). À contrôler dans Qonto.');
        continue;
      }
      recus.push({ p: p, lien: lien });
    }
  }
  if (!recus.length) {
    if (!d.paye && d.traitement !== enTraitement) await ref.update({ traitement: enTraitement });
    return { etat: d.paye ? 'paye' : (enTraitement ? 'verification' : (d.etat === 'lien_ouvert' ? 'en_cours' : 'a_payer')) };
  }
  recus.sort(function (a, b) { return String(a.p.payeLe || '').localeCompare(String(b.p.payeLe || '')); });
  const retenu = await db.runTransaction(async function (t) {
    const x = (await t.get(ref)).data() || {};
    if (x.paye) return x.paye;
    const r = recus[0], le = Date.parse(r.p.payeLe) || Date.now();
    const paye = { le: le, jour: F.jourParis(new Date(le)), centimes: r.p.centimes, fraisCentimes: r.lien.fraisCentimes || 0, methode: r.p.methode, qontoPaymentId: r.p.id, lienId: r.lien.id };
    t.update(ref, { etat: 'paye', paye: paye, traitement: false, suitesEnCours: true, majLe: Date.now(), historique: trace('paye', { lien: r.lien.id }) });
    return paye;
  });
  /* Payé par un lien précédent : celui qui est encore ouvert ne doit plus servir. */
  if (d.etat === 'lien_ouvert' && d.lien && d.lien.id !== retenu.lienId) await Q.desactiver(d.lien.id).catch(function (e) { console.warn('[paiement-carte] lien restant', e && e.message); });
  if (recus.some(function (r) { return r.p.id !== retenu.qontoPaymentId; })) {
    await alerter(id, 'double_carte', 'l\'échéance du ' + jourFr(d.date) + ' a été payée deux fois par carte. Rembourser l\'un des deux paiements depuis Qonto.');
  }
  await suites(id);
  return { etat: 'paye' };
}
async function confirmerParLien(lienId) {
  const q = await db.collection('paiements_carte').where('lienIds', 'array-contains', lienId).limit(1).get();
  return q.empty ? null : confirmer(q.docs[0].id);
}

/* ── Ce qui suit un paiement ── */
/* L'échéance entre dans l'encaissé, SANS les frais, une seule fois. */
async function compter(d) {
  const ref = db.collection('payments').doc(d.paymentId);
  const montant = d.echeanceCentimes / 100;
  await db.runTransaction(async function (t) {
    const s = await t.get(ref);
    if (!s.exists) return;
    const x = s.data() || {};
    const h = Array.isArray(x.paymentsHistory) ? x.paymentsHistory.slice() : [];
    const deja = h.findIndex(function (e) { return e && e.gcPaymentId === d.gcPaymentId; });
    if (deja >= 0 && h[deja].moyen === 'carte') return;
    const ligne = { amount: montant, date: d.paye.jour, gcPaymentId: d.gcPaymentId, status: 'paid', moyen: 'carte', eventAt: new Date(d.paye.le).toISOString(), source: 'paiement-carte' };
    const maj = { updatedAt: FV.serverTimestamp() };
    /* Encaissé puis rejeté après coup : déjà compté, on change le moyen. */
    if (deja >= 0) h[deja] = ligne;
    else { h.push(ligne); maj.paidCount = FV.increment(1); maj.paidAmount = FV.increment(montant); }
    maj.paymentsHistory = h;
    t.update(ref, maj);
  });
  return true;
}
async function compterAbonnement(d, p) {
  const sid = p.links && p.links.subscription;
  if (!sid) return true;
  const q = await db.collection('subscriptions').where('gcSubscriptionId', '==', sid).limit(1).get();
  if (q.empty) return true;
  await db.runTransaction(async function (t) {
    const s = await t.get(q.docs[0].ref);
    const x = s.data() || {};
    if (x.lastPaidGcPaymentId === d.gcPaymentId || (x.reglesParCarte || []).indexOf(d.gcPaymentId) >= 0) return;
    t.update(q.docs[0].ref, { installmentsPaidOnGC: FV.increment(1), reglesParCarte: FV.arrayUnion(d.gcPaymentId), updatedAt: FV.serverTimestamp() });
  });
  return true;
}
async function noterGoCardless(d, p) {
  const m = Object.assign({}, p.metadata || {});
  if (!m.reglement && Object.keys(m).length >= 3) return 'impossible';
  m.reglement = 'Réglé par carte le ' + jourFr(d.paye.jour) + ', ne pas représenter';
  await gc('PUT', '/payments/' + encodeURIComponent(p.id), { payments: { metadata: m } });
  return true;
}
/* Rend true quand il n'y a plus rien à faire. Un brouillon attend qu'un admin
   le numérote : jamais numéroté d'ici. */
async function solderFacture(id, d, p) {
  const q = await db.collection('invoices').where('gcPaymentId', '==', d.gcPaymentId).get();
  const doc = q.docs.find(function (x) { return (x.data() || {})._archived !== true; });
  if (!doc) {
    if (Date.now() - d.paye.le > 36 * HEURE) await alerter(id, 'sans_facture', 'l\'échéance du ' + jourFr(d.date) + ' est réglée par carte mais aucune facture n\'existe. Lancer « Prélèvements rejetés » dans Facturation → Synchro.');
    return false;
  }
  const inv = doc.data() || {}, r = inv._rejetGc || {};
  if (inv.status === 'paid') return true;
  if (inv.status === 'cancelled') { await alerter(id, 'facture_annulee', 'échéance réglée par carte, mais sa facture ' + (inv.number || '') + ' est annulée. À vérifier.'); return true; }
  const etat = { '_rejetGc.etat': 'regle_carte', '_rejetGc.resoluLe': new Date().toISOString(), '_rejetGc.regleCarteLe': d.paye.jour };
  if (inv.status === 'draft') {
    if (r.etat === 'regle_carte') return false;
    await doc.ref.update(Object.assign(etat, {
      '_rejetGc.gcStatus': r.gcStatus || p.status, '_rejetGc.chargeDate': r.chargeDate || d.date, '_rejetGc.motif': r.motif || '',
      '_rejetGc.historique': FV.arrayUnion({ at: new Date().toISOString(), etat: 'regle_carte', par: 'paiement-carte' }),
      _notesPublicAvantCarte: inv.notesPublic || '',
      notesPublic: 'Échéance du ' + jourFr(d.date) + ' réglée par carte le ' + jourFr(d.paye.jour) + '.',
      _pendingValidation: true, updatedAt: FV.serverTimestamp(),
    }));
    return false;
  }
  if (!inv._rejetGc) { await alerter(id, 'facture_a_verifier', 'échéance réglée par carte ; la facture ' + (inv.number || '') + ' n\'est pas une facture de rejet. À vérifier.'); return true; }
  const { marquerPayee } = require('./_factureReglee');
  await marquerPayee(doc.ref, inv, {
    montant: Number(inv.totalTtc) || d.echeanceCentimes / 100, le: new Date(d.paye.le), via: 'card', ref: d.paye.qontoPaymentId, par: 'paiement-carte', plus: etat,
  });
  return true;
}
/* Autorisation annulée : rien ne partira plus tout seul. */
async function controlerMandat(id, d, p) {
  const mid = p.links && p.links.mandate;
  if (!mid) return true;
  const m = (await gc('GET', '/mandates/' + encodeURIComponent(mid))).mandates;
  if (MANDAT_MORT.indexOf(m.status) < 0) return true;
  const paiement = Object.assign({ id: d.paymentId }, (await db.collection('payments').doc(d.paymentId).get()).data() || {});
  const tout = await F.lireGoCardless([d.gcCustomerId]);
  const reste = C.resteAPlanifier(p, paiement, tout.payments, await C.lireCartes([d.gcCustomerId]), Echeancier.ajouterMois);
  await refDe(id).update({ mandatAnnule: true, reste: reste });
  if (reste && !reste.length) return true;
  const total = (reste || []).reduce(function (s, x) { return s + Math.round(x.montant * 100); }, 0);
  await alerter(id, 'mandat', 'échéance réglée par carte, mais l\'autorisation de prélèvement est annulée. '
    + (reste ? 'Il reste ' + reste.length + ' échéance' + (reste.length > 1 ? 's' : '') + ' (' + euros(total) + ') à remettre en place avec une nouvelle autorisation.' : 'Les échéances restantes sont à remettre en place à la main.'));
  return true;
}

const SUITES = [
  ['compte', function (id, d) { return compter(d); }],
  ['abonnement', function (id, d, p) { return compterAbonnement(d, p); }],
  ['facture', solderFacture],
  ['academy', function (id, d) { return Fermeture.apresPaiement(d.leadId); }],
  ['gocardless', function (id, d, p) { return noterGoCardless(d, p); }],
  ['mandat', controlerMandat],
  ['annonce', function (id, d) { return alerter(id, 'paye', 'l\'échéance du ' + jourFr(d.date) + ' (' + euros(d.echeanceCentimes) + (d.paye.fraisCentimes ? ' + ' + euros(d.paye.fraisCentimes) + ' de frais' : '') + ') est réglée par carte.').then(function () { return true; }); }],
];
async function suites(id) {
  const ref = refDe(id);
  let d = (await ref.get()).data() || {};
  if (!d.paye || !d.suitesEnCours) return;
  let p;
  try { p = await lirePrelevement(d.gcPaymentId); } catch (e) { console.warn('[paiement-carte] suites', e && e.message); p = null; }
  let reste = false;
  for (const s of SUITES) {
    if (d.suites && d.suites[s[0]]) continue;
    if (!p && s[0] !== 'compte' && s[0] !== 'academy' && s[0] !== 'annonce') { reste = true; continue; }
    try {
      const r = await s[1](id, d, p);
      if (!r) { reste = true; continue; }
      const maj = {}; maj['suites.' + s[0]] = r === true ? Date.now() : r;
      await ref.update(maj);
    } catch (e) {
      reste = true;
      console.warn('[paiement-carte] suite', s[0], id, e && e.message);
    }
  }
  if (!reste) await ref.update({ suitesEnCours: false, historique: trace('termine') });
}

/* ── Webhook GoCardless ── */
async function surEvenement(ev) {
  const pid = ev.links.payment, id = C.idDe(pid), ref = refDe(id);
  const s = await ref.get();
  if (!s.exists) return true;
  const d = s.data() || {}, a = ev.action;
  const quand = jourFr(d.date);

  if (d.paye) {
    if (a === 'paid_out' || a === 'confirmed') {
      await alerter(id, 'double_prelevement', 'l\'échéance du ' + quand + ' a été prélevée alors qu\'elle est déjà réglée par carte. Rembourser le prélèvement dans GoCardless.');
      return false;
    }
    if (a === 'resubmission_requested' || a === 'submitted') {
      const r = await bloquerPrelevement(ref, d);
      if (r === 'ok') await alerter(id, 'relance_annulee', 'un nouvel essai a été lancé sur l\'échéance du ' + quand + ', déjà réglée par carte. Team l\'a annulé.');
      else await alerter(id, 'relance_partie', 'un nouvel essai est parti à la banque sur l\'échéance du ' + quand + ', déjà réglée par carte. Il est trop tard pour l\'annuler : prévoir un remboursement.');
      return false;
    }
    return ['failed', 'cancelled'].indexOf(a) < 0;
  }

  if (a === 'cancelled' && d.annulationDemandeeLe) return false;
  if (a === 'resubmission_requested') {
    if (d.etat === 'lien_ouvert') {
      const r = await bloquerPrelevement(ref, d);
      if (r !== 'ok') await fermerLien(id);
    } else await ref.update({ essaiAnnule: false, annulationDemandeeLe: null, historique: trace('relance_equipe') });
  }
  if ((a === 'confirmed' || a === 'paid_out') && d.etat === 'lien_ouvert') await fermerLien(id);
  return true;
}
/* Ne lève jamais : en cas de panne, l'événement suit son chemin habituel. */
async function filtrerEvenements(events) {
  const out = [];
  for (const ev of events || []) {
    let garder = true;
    if (ev && ev.resource_type === 'payments' && ev.links && ev.links.payment) {
      try { garder = await surEvenement(ev); } catch (e) { console.warn('[paiement-carte] événement', ev.action, e && e.message); }
    }
    if (garder) out.push(ev);
  }
  return out;
}

/* ── Passage régulier ── */
async function chacun(q, f, bilan) {
  for (const d of q.docs) {
    try { await f(d.id, d.data() || {}); } catch (e) { bilan.erreurs++; console.warn('[paiement-carte] passage', d.id, e && e.message); }
  }
}
async function passage() {
  const col = db.collection('paiements_carte');
  const bilan = { ouverts: 0, abandons: 0, suites: 0, erreurs: 0 };
  await chacun(await col.where('etat', '==', 'lien_ouvert').get(), async function (id, d) {
    bilan.ouverts++;
    const c = await confirmer(id);
    if (c.etat === 'en_cours' && Number(d.lien && d.lien.expireLe) < Date.now() && await fermerLien(id) === 'ferme') bilan.abandons++;
  }, bilan);
  await chacun(await col.where('etat', '==', 'abandonne').get(), async function (id, d) {
    const age = Date.now() - Number(d.abandonneLe || 0);
    /* Un lien fermé ne se paie plus ; on relit deux fois par prudence. */
    if (age < 3 * JOUR && Date.now() - Number(d.reluLe || 0) > 12 * HEURE) {
      await refDe(id).update({ reluLe: Date.now() });
      if ((await confirmer(id)).etat === 'paye') return;
    }
    if (d.essaiAnnule && age > 24 * HEURE) {
      await alerter(id, 'abandon', 'le nouvel essai du prélèvement du ' + jourFr(d.date) + ' a été annulé pour payer par carte, mais le paiement n\'a pas été fait. L\'échéance reste due.');
    }
  }, bilan);
  await chacun(await col.where('suitesEnCours', '==', true).get(), async function (id) { bilan.suites++; await suites(id); }, bilan);
  await controleQuotidien(bilan);
  try { bilan.espaces = await Fermeture.passage({ alerter: alerter }); }
  catch (e) { bilan.erreurs++; console.warn('[paiement-carte] espaces', e && e.message); }
  try { bilan.emails = await Email.passage({ alerter: alerter }); }
  catch (e) { bilan.erreurs++; console.warn('[paiement-carte] e-mails', e && e.message); }
  return bilan;
}

/* Une fois par jour : Qonto, GoCardless et Team racontent-ils la même chose ? */
async function controleQuotidien(bilan) {
  const jour = F.jourParis(new Date());
  const ref = db.collection('paiements_carte_controles').doc(jour);
  if ((await ref.get()).exists) return;
  const payes = await db.collection('paiements_carte').where('etat', '==', 'paye').get();
  const recents = { docs: payes.docs.filter(function (d) { return Date.now() - d.data().paye.le < 60 * JOUR; }) };
  if (!recents.docs.length) return;
  const ecarts = [];
  await chacun(recents, async function (id, d) {
    const p = await lirePrelevement(d.gcPaymentId);
    if (PASSES.indexOf(p.status) >= 0) { ecarts.push({ id: id, quoi: 'preleve_aussi' }); await alerter(id, 'double_prelevement', 'l\'échéance du ' + jourFr(d.date) + ' est réglée par carte ET prélevée. Rembourser le prélèvement dans GoCardless.'); }
    if (p.status === 'pending_submission') { const r = await bloquerPrelevement(refDe(id), d); ecarts.push({ id: id, quoi: 'relance_' + r }); await alerter(id, 'relance_annulee', 'un nouvel essai était programmé sur l\'échéance du ' + jourFr(d.date) + ', déjà réglée par carte (' + (r === 'ok' ? 'annulé' : 'non annulé, à vérifier') + ').'); }
    const pay = (await db.collection('payments').doc(d.paymentId).get()).data() || {};
    if (!(pay.paymentsHistory || []).some(function (h) { return h && h.gcPaymentId === d.gcPaymentId && h.moyen === 'carte'; })) {
      ecarts.push({ id: id, quoi: 'absent_de_team' });
      await compter(d);
    }
    if (!(await Q.paiements(d.paye.lienId)).some(function (x) { return x.id === d.paye.qontoPaymentId && x.statut === 'paid'; })) {
      ecarts.push({ id: id, quoi: 'absent_de_qonto' });
      await alerter(id, 'absent_de_qonto', 'le paiement par carte de l\'échéance du ' + jourFr(d.date) + ' n\'est plus « payé » chez Qonto. À vérifier.');
    }
  }, bilan);
  await ref.set({ le: Date.now(), controles: recents.docs.length, ecarts: ecarts });
  bilan.controles = recents.docs.length;
}

module.exports = { ouvrir, verifier, confirmer, confirmerParLien, suites, filtrerEvenements, passage };
