// ============================================================================
// api/paiement-carte-admin.js — RÉGLAGES ET SUIVI DES ÉCHÉANCES RÉGLÉES PAR CARTE
// (23/12/2026, admin) · page : admin-paiement-carte.html
// ----------------------------------------------------------------------------
//   GET                    réglages, connexion Qonto, paiements suivis.
//   GET ?action=refus      les prélèvements refusés, tels que chaque élève les
//        verrait bouton allumé. LECTURE SEULE. Longue (GoCardless, par client).
//   POST { action }
//     reglages  { frais, testEmails }
//     actif     { actif }          allumer exige Qonto prêt (AMBITIO CORP)
//     fermeture { actif }          espace fermé 7 jours après, sauf paiement
//     email     { actif }          e-mail à l'élève, refus à venir seulement
//     mode      { production, confirmation: 'PRODUCTION' }
//     valider   { id, valide }     ouvrir un refus ANCIEN, un par un
//     frais     { gcPaymentId, retirer }   avant paiement, avec trace
// Règles : api/_paiementCarte.js. Aucun paiement, aucun lien n'est créé ici.
// ============================================================================
'use strict';

const { admin, db } = require('./_firebaseAdmin');
const { requireAdmin } = require('./_verifyFirebaseAuth');
const C = require('./_paiementCarte');
const F = require('./_espaceFinances');
const Q = require('./_qontoLiens');
const Fermeture = require('./_paiementCarteFermeture');
const Email = require('./_paiementCarteEmail');

const GC_BASE = process.env.GOCARDLESS_ENVIRONMENT === 'sandbox' ? 'https://api-sandbox.gocardless.com' : 'https://api.gocardless.com';
const REFUSES = ['failed', 'customer_approval_denied', 'charged_back'];
const refConfig = function () { return db.collection('_config').doc('paiement_carte'); };

async function gcLire(chemin) {
  const r = await fetch(GC_BASE + chemin, {
    headers: { Authorization: 'Bearer ' + process.env.GOCARDLESS_ACCESS_TOKEN, 'GoCardless-Version': '2015-07-06', Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error('GoCardless ' + r.status);
  return r.json();
}
async function tracer(auth, action, plus) {
  await db.collection('audit_log').add(Object.assign({
    type: 'paiement_carte', action: action, actor: auth.uid, actorEmail: auth.email || null,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  }, plus || {}));
}
function erreur(message) { const e = new Error(message); e.public = true; return e; }

async function etat() {
  const lus = await Promise.all([C.config(), Q.ref().get(), db.collection('paiements_carte').orderBy('majLe', 'desc').limit(200).get()]);
  const q = lus[1].exists ? (lus[1].data() || {}) : {};
  const connexion = { bacASable: Q.bacASable(), manquantes: Q.manquantes(), titulaire: q.titulaire || '', connecteLe: q.connecteLe || null, pret: false, probleme: '' };
  if (!connexion.manquantes.length && q.connecteLe) {
    try { const t = await Q.verifierTitulaire(); connexion.pret = true; connexion.iban = t.iban; }
    catch (e) { connexion.probleme = e.code ? e.message : 'Qonto ne répond pas.'; }
  }
  const cfg = lus[0];
  return {
    ok: true, connexion: connexion,
    reglages: { actif: cfg.actif, modeTest: cfg.modeTest, frais: cfg.frais, testEmails: cfg.testEmails, depuis: cfg.depuis, fermeture: cfg.fermeture, emailEleve: cfg.emailEleve, emailDepuis: cfg.emailDepuis },
    apercuEmail: Email.composer({ prenom: 'Camille' }),
    suivis: lus[2].docs.map(function (d) {
      const x = d.data() || {};
      return {
        id: d.id, nom: x.nom || '', date: x.date || '', echeance: (x.echeanceCentimes || 0) / 100, frais: ((x.paye ? x.paye.fraisCentimes : x.fraisCentimes) || 0) / 100,
        limite: cfg.fermeture && x.delai && !x.delai.leve ? C.limiteDe(x.delai) : '', fermeLe: x.delai && x.delai.fermeLe ? F.jourParis(new Date(x.delai.fermeLe)) : '',
        email: x.email ? { etat: x.email.etat, le: F.jourParis(new Date(x.email.le)) } : null,
        etat: x.etat || '', traitement: !!x.traitement, payeLe: x.paye ? x.paye.jour : '', leadId: x.leadId || '',
        suitesEnCours: !!x.suitesEnCours, suites: Object.keys(x.suites || {}), alertes: Object.keys(x.alertes || {}).filter(function (k) { return k !== 'paye' && x.alertes[k]; }),
        reste: x.mandatAnnule ? (x.reste || null) : undefined, mandatAnnule: !!x.mandatAnnule,
      };
    }),
  };
}

/* Tous les refus GoCardless, puis la vue EXACTE de chaque élève (mêmes règles
   de masquage : EI, dossier douteux, rejet rattrapé, repris dans un autre plan). */
async function refus() {
  const cfg = await C.config();
  const bruts = await Fermeture.prelevements(REFUSES);
  const mandats = {};
  const ids = bruts.map(function (p) { return p.links && p.links.mandate; }).filter(function (m, n, l) { return m && l.indexOf(m) === n; });
  for (let k = 0; k < ids.length; k += 5) {
    await Promise.all(ids.slice(k, k + 5).map(async function (m) { mandats[m] = (await gcLire('/mandates/' + encodeURIComponent(m))).mandates; }));
  }
  const paiements = (await db.collection('payments').select('gcCustomerId', 'gcMandateId', 'leadEmail', 'leadName', 'leadId').get()).docs.map(function (d) { return d.data() || {}; });
  const groupes = {};
  bruts.forEach(function (p) {
    const m = mandats[p.links && p.links.mandate] || {};
    const client = (m.links && m.links.customer) || '';
    const de = paiements.filter(function (x) { return x.gcMandateId === m.id && x.leadEmail; });
    const pay = de[0] || paiements.find(function (x) { return client && x.gcCustomerId === client && x.leadEmail; }) || {};
    const cle = String(pay.leadEmail || '').trim().toLowerCase() || 'gc:' + client;
    const g = groupes[cle] || (groupes[cle] = { email: cle.indexOf('gc:') === 0 ? '' : cle, nom: pay.leadName || '', leadId: pay.leadId || '', refus: [] });
    g.refus.push({ p: p, mandat: m.status || '' });
  });
  const cles = Object.keys(groupes), lignes = [];
  cles.forEach(function (c, n) { groupes[c].n = n; });
  async function traiter(g) {
    let vu = null, raison = '';
    if (!g.email) raison = 'inconnu_de_team';
    else {
      try {
        vu = await F.lignesCarte([g.email], true);
        if (!vu.dossier.ouvert) raison = 'dossier_masque';
      } catch (e) { raison = 'illisible'; console.warn('[paiement-carte-admin] refus', e && e.message); }
    }
    const cartes = vu ? await C.lireCartes(vu.dossier.customers) : {};
    g.refus.forEach(function (r) {
      const p = r.p, doc = cartes[p.id] || null;
      const l = vu && vu.lignes.find(function (x) { return x._gc && x._gc.id === p.id; });
      const regle = !!(doc && doc.paye);
      lignes.push({
        id: C.idDe(p.id), gcPaymentId: p.id, nom: g.nom, leadId: g.leadId, date: p.charge_date || '', montant: Number(p.amount) / 100,
        frais: C.fraisDe(cfg, doc), fraisRetires: !!(doc && doc.fraisRetires), mandat: r.mandat,
        client: g.n, payable: !!l && !regle, regle: regle, ouverte: cfg.echeancesValidees[C.idDe(p.id)] || null, fermee: cfg.echeancesFermees[C.idDe(p.id)] || null, recente: !!cfg.depuis && (p.charge_date || '') >= cfg.depuis,
        raison: regle || l ? '' : (p.status === 'charged_back' ? 'contestation' : (raison || 'deja_reglee_autrement')),
      });
    });
  }
  for (let k = 0; k < cles.length; k += 3) await Promise.all(cles.slice(k, k + 3).map(function (c) { return traiter(groupes[c]); }));
  lignes.sort(function (a, b) { return (b.payable - a.payable) || b.date.localeCompare(a.date); });
  return { ok: true, lignes: lignes };
}

async function agir(b, auth) {
  const maintenant = new Date().toISOString();
  const cfg = await C.config();
  if (b.action === 'reglages') {
    const frais = Number(b.frais);
    if (!isFinite(frais) || frais < 0 || frais > C.FRAIS_MAX) throw erreur('Frais : entre 0 et ' + C.FRAIS_MAX + ' €.');
    const emails = (Array.isArray(b.testEmails) ? b.testEmails : []).map(function (e) { return String(e || '').trim().toLowerCase(); }).filter(Boolean);
    if (emails.length > 20 || emails.some(function (e) { return !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); })) throw erreur('Une adresse de test n\'est pas valable.');
    await refConfig().set({ frais: Math.round(frais * 100) / 100, testEmails: emails, majLe: maintenant, majPar: auth.email || auth.uid }, { merge: true });
    await tracer(auth, 'reglages', { avant: { frais: cfg.frais }, apres: { frais: frais } });
  } else if (b.action === 'actif') {
    const actif = b.actif === true;
    if (actif) await pret();
    const maj = { actif: actif, majLe: maintenant, majPar: auth.email || auth.uid };
    if (actif && !cfg.depuis) maj.depuis = F.jourParis(new Date());
    await refConfig().set(maj, { merge: true });
    await tracer(auth, actif ? 'allume' : 'eteint');
  } else if (b.action === 'fermeture') {
    const fermeture = b.actif === true;
    if (fermeture && !cfg.actif) throw erreur('Allume d\'abord le paiement par carte : un élève fermé doit pouvoir régler.');
    await refConfig().set({ fermeture: fermeture, majLe: maintenant, majPar: auth.email || auth.uid }, { merge: true });
    await tracer(auth, fermeture ? 'fermeture_allumee' : 'fermeture_eteinte');
  } else if (b.action === 'email') {
    const emailEleve = b.actif === true;
    if (emailEleve && !cfg.actif) throw erreur('Allume d\'abord le paiement par carte : l\'e-mail y renvoie.');
    const maj = { emailEleve: emailEleve, majLe: maintenant, majPar: auth.email || auth.uid };
    /* Jamais d'e-mail pour un refus d'avant l'allumage. */
    if (emailEleve && !cfg.emailEleve) maj.emailDepuis = F.jourParis(new Date());
    await refConfig().set(maj, { merge: true });
    await tracer(auth, emailEleve ? 'email_allume' : 'email_eteint');
  } else if (b.action === 'mode') {
    const production = b.production === true;
    if (production) {
      if (b.confirmation !== 'PRODUCTION') throw erreur('Tape PRODUCTION pour confirmer.');
      if (Q.bacASable()) throw erreur('Qonto est encore en bac à sable.');
      await pret();
    }
    const maj = { modeTest: !production, majLe: maintenant, majPar: auth.email || auth.uid };
    /* Les refus d'avant l'ouverture passent par la validation un par un. */
    if (production && cfg.modeTest) { maj.depuis = F.jourParis(new Date()); if (cfg.emailEleve) maj.emailDepuis = maj.depuis; }
    await refConfig().set(maj, { merge: true });
    await tracer(auth, production ? 'production' : 'mode_test');
  } else if (b.action === 'decider') {
    /* La réponse de l'admin pour une ou plusieurs échéances du même client :
       ouvrir, fermer (avec un motif) ou à décider. L'une efface l'autre. */
    const ids = Array.isArray(b.ids) ? b.ids.filter(function (x, n, l) { return l.indexOf(x) === n; }) : [];
    if (!ids.length || ids.length > 100 || ids.some(function (x) { return !/^[0-9a-f]{32}$/.test(String(x)); })) throw erreur('Échéance inconnue.');
    if (['ouvrir', 'fermer', 'attente'].indexOf(b.choix) < 0) throw erreur('Réponse inconnue.');
    const note = String(b.note || '').trim().slice(0, 300);
    if (b.choix === 'fermer' && C.MOTIFS.indexOf(b.motif) < 0) throw erreur('Choisis un motif.');
    if (b.choix === 'fermer' && b.motif === 'autre' && !note) throw erreur('Précise le motif en quelques mots.');
    if (b.choix !== 'ouvrir') {
      const docs = await Promise.all(ids.map(function (x) { return db.collection('paiements_carte').doc(x).get(); }));
      docs.forEach(function (s) {
        const d = s.exists ? (s.data() || {}) : {};
        if (!d.paye && (d.traitement || Number(d.verrou) > Date.now() || C.lienValide(d, Date.now()))) throw erreur('Un paiement est ouvert chez l\'élève. Réessaie quand il sera terminé ou expiré (2 h au plus).');
      });
    }
    const signe = { par: auth.email || auth.uid, le: maintenant }, ouvertes = {}, fermees = {};
    ids.forEach(function (x) {
      ouvertes[x] = b.choix === 'ouvrir' ? signe : null;
      fermees[x] = b.choix === 'fermer' ? Object.assign({ motif: b.motif, note: note }, signe) : null;
    });
    await refConfig().set({ echeancesValidees: ouvertes, echeancesFermees: fermees }, { merge: true });
    await tracer(auth, 'decision_' + b.choix, { echeances: ids, motif: b.choix === 'fermer' ? b.motif : null, note: b.choix === 'fermer' ? note : null });
  } else if (b.action === 'frais') {
    const pid = String(b.gcPaymentId || '');
    if (!/^PM[0-9A-Z]{1,40}$/i.test(pid)) throw erreur('Prélèvement inconnu.');
    const p = (await gcLire('/payments/' + encodeURIComponent(pid))).payments;
    const m = (await gcLire('/mandates/' + encodeURIComponent(p.links.mandate))).mandates;
    const ref = db.collection('paiements_carte').doc(C.idDe(pid));
    await db.runTransaction(async function (t) {
      const s = await t.get(ref), d = s.exists ? (s.data() || {}) : {};
      if (d.paye) throw erreur('Cette échéance est déjà payée.');
      if (Number(d.verrou) > Date.now()) throw erreur('L\'élève est en train d\'ouvrir le paiement. Réessaie dans une minute.');
      if (C.lienValide(d, Date.now())) throw erreur('Un paiement est ouvert chez l\'élève. Réessaie quand il sera terminé ou expiré (2 h au plus).');
      t.set(ref, {
        gcPaymentId: pid, gcCustomerId: d.gcCustomerId || m.links.customer, date: p.charge_date || '', echeanceCentimes: p.amount, majLe: Date.now(),
        fraisRetires: b.retirer === true ? { par: auth.email || auth.uid, le: maintenant } : null,
        historique: admin.firestore.FieldValue.arrayUnion({ le: maintenant, quoi: b.retirer === true ? 'frais_retires' : 'frais_remis', par: auth.email || auth.uid }),
      }, { merge: true });
    });
    await tracer(auth, b.retirer === true ? 'frais_retires' : 'frais_remis', { echeance: ref.id });
  } else throw erreur('Action inconnue.');
}
async function pret() {
  if (Q.manquantes().length) throw erreur('Il manque des réglages Qonto dans Vercel.');
  try { await Q.verifierTitulaire(); } catch (e) { throw erreur(e.code ? e.message : 'Qonto ne répond pas.'); }
}

module.exports = async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const auth = await requireAdmin(req, res);
  if (!auth) return;
  try {
    if (req.method === 'POST') {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      await agir(b, auth);
      res.status(200).json(b.action === 'decider' || b.action === 'frais' ? { ok: true } : await etat());
      return;
    }
    if (req.method !== 'GET') { res.status(405).json({ ok: false, error: 'GET ou POST' }); return; }
    res.status(200).json((req.query || {}).action === 'refus' ? await refus() : await etat());
  } catch (e) {
    if (!e.public) console.error('[paiement-carte-admin]', e && e.message);
    res.status(e.public ? 400 : 500).json({ ok: false, error: e.public ? e.message : 'Une erreur est survenue. Rien n\'a été changé.' });
  }
};
