// ============================================================================
// api/_espaceFinances.js — ESPACE ÉLÈVE : PRÉLÈVEMENTS, FACTURES, CONTRAT
// (22/12/2026, exclu du routing)
// ----------------------------------------------------------------------------
// Servi à l'Academy par api/academy-espace.js. Qui possède quoi : règle UNIQUE
// api/_espaceEleve.js (auditée sur la base réelle). Les prélèvements sont lus en
// direct chez GoCardless, seule source juste des statuts et des dates.
//
// Montants TTC : ce qui est réellement prélevé (décision d'Adrien).
// Client EI ou cas contradictoire : ni prélèvement ni facture. Son contrat
// signé reste visible, puisqu'il est trouvé par l'adresse du signataire.
//
// Échéance refusée payable par carte (23/12/2026) : règles dans
// api/_paiementCarte.js ; la ligne porte alors `carte`, et `moyen: 'carte'` une
// fois réglée. Éteint, rien de tout cela n'apparaît.
//
// N'ÉCRIT RIEN (api/gocardless-status.js, lui, écrit : ne pas s'en servir ici).
// ============================================================================
'use strict';

const { db } = require('./_firebaseAdmin');
const { indexer, rapprocher, norm } = require('./_espaceEleve');
const Echeancier = require('../echeancier-core.js');
const Carte = require('./_paiementCarte');

const EMISES = ['validated', 'sent', 'paid'];
const JOURS_PREPARATION = 45;
const DELAI_GC_MS = 4000; /* pour TOUTES les lectures GoCardless d'une réponse */
const GC_BASE = process.env.GOCARDLESS_ENVIRONMENT === 'sandbox'
  ? 'https://api-sandbox.gocardless.com' : 'https://api.gocardless.com';

/* « cancelled » n'y est pas : un prélèvement annulé n'est plus dû. */
const STATUTS = {
  pending_customer_approval: 'prevu', pending_submission: 'prevu', submitted: 'en_cours',
  confirmed: 'paye', paid_out: 'paye',
  failed: 'non_abouti', charged_back: 'non_abouti', customer_approval_denied: 'non_abouti',
};

function uniq(l) { return Array.from(new Set(l.filter(Boolean))); }
function euros(centimes) { return Math.round(Number(centimes) || 0) / 100; }
function jourParis(v) {
  const d = v && typeof v.toDate === 'function' ? v.toDate() : (v ? new Date(v) : null);
  if (!d || isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(d);
}
function ajouterJours(ymd, n) {
  const d = new Date(ymd + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function emise(i) { return i._archived !== true && EMISES.indexOf(i.status) >= 0 && !!i.number; }

/* ── Pures ─────────────────────────────────────────────────────────────── */

/* Un rejet relancé par un prélèvement PONCTUEL du même montant (à 1 % près : une
   régularisation est parfois saisie à la main) n'est plus dû : le garder
   compterait la somme deux fois. Même idée que findRattrapage de
   api/invoice-rejets.js, étendue aux relances en cours ou rejetées à leur tour
   (la dette est alors portée par la dernière). `paiements` : triés par date. */
function sansRattrapes(paiements) {
  const pris = {};
  return paiements.filter(function (p, rang) {
    if (STATUTS[p.status] !== 'non_abouti') return true;
    const relances = paiements.filter(function (o, n) {
      const l = o.links || {};
      return n > rang && STATUTS[o.status] && !(o.amount_refunded >= o.amount)
        && !l.subscription && !l.instalment_schedule && !pris[o.id]
        && Math.abs(o.amount - p.amount) <= p.amount * 0.01;
    });
    const relance = relances.find(function (o) { return o.amount === p.amount; }) || relances[0];
    if (relance) pris[relance.id] = true;
    return !relance;
  });
}

function planDe(p) { const l = p.links || {}; return l.subscription || l.instalment_schedule || ''; }

/* Rejets REPRIS dans un nouveau plan : l'ancien a été arrêté en cours de route,
   puis un autre abonnement ou échéancier a été créé après l'échéance rejetée :
   c'est lui qui porte la somme. Un plan mené à son terme puis suivi d'un autre
   est un nouvel achat : le rejet reste dû. Limite : le prélèvement ne porte pas
   la date du rejet, donc une contestation tardive, postérieure au nouveau plan,
   est masquée elle aussi.
   Nouveau plan créé alors que le dernier prélèvement de l'ancien était déjà parti
   (cas réel du 23/12/2026) : les dates ne disent pas s'il le compte. Le montant,
   si : sans ce rejet, l'ancien et le nouveau plan font déjà le total convenu. */
function reprisParNouveauPlan(gc, paiements) {
  const arretes = {}, crees = {};
  function vivant(id, le) { if (id && le && (!crees[id] || le < crees[id])) crees[id] = le; }
  gc.subscriptions.forEach(function (s) {
    if (s.status === 'cancelled') arretes[s.id] = true;
    if (s.status === 'active') vivant(s.id, s.created_at);
  });
  gc.instalment_schedules.forEach(function (e) {
    if (e.status === 'cancelled') arretes[e.id] = true;
    if (e.status === 'active' || e.status === 'pending') vivant(e.id, e.created_at);
  });
  gc.payments.forEach(function (p) {
    if (p.status === 'cancelled' && p.links && p.links.instalment_schedule) arretes[p.links.instalment_schedule] = true;
    if (STATUTS[p.status]) vivant(planDe(p), p.created_at);
  });
  function sommeDuPlan(id) {
    return gc.payments.reduce(function (t, p) {
      const bon = planDe(p) === id && STATUTS[p.status] && STATUTS[p.status] !== 'non_abouti';
      return bon ? t + (p.amount || 0) - (p.amount_refunded || 0) : t;
    }, 0);
  }
  function totalConvenu(plan) {
    const doc = paiements.find(function (x) { return x.gcSubscriptionId === plan || x.gcInstalmentScheduleId === plan; });
    return Math.round((Number(doc && doc.totalAmount) || 0) * 100);
  }
  return function (p) {
    const plan = planDe(p);
    return !!arretes[plan] && Object.keys(crees).some(function (id) {
      if (id === plan) return false;
      if (jourParis(crees[id]) >= (p.charge_date || '9999')) return true;
      const total = totalConvenu(plan);
      return total > 0 && !!p.created_at && crees[id] > p.created_at && sommeDuPlan(plan) + sommeDuPlan(id) >= total;
    });
  };
}

/* gc : { payments, subscriptions, instalment_schedules } de GoCardless.
   factures, paiements : documents Team de cet élève. */
function prelevementsPourEleve(gc, factures, paiements, aujourdhui) {
  const parGc = {};
  factures.forEach(function (i) { if (i.gcPaymentId && i._archived !== true) parGc[i.gcPaymentId] = i; });
  const limite = ajouterJours(aujourdhui, -JOURS_PREPARATION);
  const lignes = [];

  const tries = gc.payments.slice().sort(function (a, b) { return String(a.charge_date || '').localeCompare(String(b.charge_date || '')); });
  const repris = reprisParNouveauPlan(gc, paiements);
  sansRattrapes(tries).forEach(function (p) {
    let statut = STATUTS[p.status];
    const montant = euros((p.amount || 0) - (p.amount_refunded || 0));
    if (!statut || !(montant > 0)) return;
    const f = parGc[p.id];
    /* Rejet réglé autrement (virement) : sa facture impayée a été marquée payée. */
    if (statut === 'non_abouti' && f && f._rejetGc && f.status === 'paid') statut = 'paye';
    if (statut === 'non_abouti' && repris(p)) return;
    const numero = f && emise(f) ? f.number : '';
    const ligne = {
      date: p.charge_date || '', montant: montant, statut: statut, facture: numero,
      factureEnPreparation: statut === 'paye' && !numero && (p.charge_date || '') >= limite,
    };
    if (statut === 'paye' && p._moyen) Object.assign(ligne, p._moyen);
    if (statut !== 'paye' && p._carte) { ligne.carte = p._carte; ligne._gc = p._brut || p; }
    lignes.push(ligne);
  });
  function aVenir(date, montant) {
    lignes.push({ date: date, montant: montant, statut: 'prevu', facture: '', factureEnPreparation: false });
  }

  /* Anciens fractionnés en abonnement : GoCardless ne crée le prélèvement que
     quelques jours avant, et n'annonce que les 10 suivants. */
  gc.subscriptions.forEach(function (s) {
    if (s.status !== 'active') return;
    const crees = gc.payments.filter(function (p) { return p.links && p.links.subscription === s.id; });
    const annonces = (s.upcoming_payments || []).filter(function (u) {
      return !crees.some(function (p) { return p.charge_date === u.charge_date; });
    });
    annonces.forEach(function (u) { aVenir(u.charge_date, euros(u.amount)); });
    const doc = paiements.find(function (p) { return p.gcSubscriptionId === s.id; });
    const manque = (Number(doc && doc.installmentsCount) || 0) - crees.length - annonces.length;
    const dernier = annonces[annonces.length - 1];
    if ((s.upcoming_payments || []).length < 10 || !dernier || s.interval_unit !== 'monthly' || Number(s.interval || 1) !== 1) return;
    for (let k = 1; k <= manque; k++) aVenir(Echeancier.ajouterMois(dernier.charge_date, k), euros(dernier.amount));
  });

  /* Échéancier dont GoCardless n'a pas encore créé les prélèvements. */
  gc.instalment_schedules.forEach(function (e) {
    if (e.status !== 'pending' && e.status !== 'active') return;
    if (gc.payments.some(function (p) { return p.links && p.links.instalment_schedule === e.id; })) return;
    const doc = paiements.find(function (p) { return p.gcInstalmentScheduleId === e.id; });
    ((doc && doc.echeances) || []).forEach(function (x) { aVenir(x.date, Number(x.amount) || 0); });
  });

  return Carte.unSeul(lignes.sort(function (a, b) { return a.date.localeCompare(b.date); }))
    .map(function (x, n) { return Object.assign({ id: 'e' + (n + 1) }, x); });
}

function facturesPourEleve(factures) {
  return factures.filter(emise).map(function (i) {
    return { id: i.id, numero: String(i.number), date: jourParis(i.issueDate), montant: Number(i.totalTtc) || 0, pdf: !!i.pdfHash };
  }).sort(function (a, b) { return b.date.localeCompare(a.date) || b.numero.localeCompare(a.numero); });
}

function contratsPourEleve(contrats) {
  return contrats.map(function (c) { return { id: c.id, nom: String(c.templateName || 'Contrat').slice(0, 160), date: jourParis(c.signedAt) }; })
    .sort(function (a, b) { return b.date.localeCompare(a.date); });
}

function customersFiche(f) { return uniq([f.gcCustomerId, f.gocardlessCustomerId]); }

/* ── Lectures ──────────────────────────────────────────────────────────── */

function docs(q) { return q.docs.map(function (d) { return Object.assign({}, d.data(), { id: d.id }); }); }
async function parLots(col, champ, valeurs, champs) {
  const lots = [];
  for (let k = 0; k < valeurs.length; k += 30) lots.push(valeurs.slice(k, k + 30));
  const lus = await Promise.all(lots.map(function (l) {
    const q = db.collection(col).where(champ, 'in', l);
    return q.select.apply(q, champs).get();
  }));
  return [].concat.apply([], lus.map(docs));
}
function champs(col, liste) { const c = db.collection(col); return c.select.apply(c, liste).get().then(docs); }

const CH_FACTURE = ['clientId', 'gcPaymentId', 'status', 'number', 'issueDate', 'totalTtc', 'pdfHash', '_archived', '_rejetGc'];

/* Contrats signés, paiements et fiches de facturation sont lus en entier
   (quelques centaines de petites lignes, champs choisis) : c'est ce qui permet
   à la règle de voir une CONTRADICTION. Une lecture ciblée ne montrerait que ce
   qui confirme. */
async function dossierDe(emails) {
  const signes = db.collection('signature_requests').where('status', '==', 'signed');
  const lus = await Promise.all([
    signes.select('status', 'audience', 'leadId', 'clientEmail', 'signers', 'templateName', 'signedAt').get().then(docs),
    parLots('leads', 'email', emails, ['email', '_merged']),
    champs('payments', ['contractRequestId', 'leadId', 'leadEmail', 'gcCustomerId', 'gcPaymentId', 'paymentsHistory',
      'gcSubscriptionId', 'gcInstalmentScheduleId', 'installmentsCount', 'totalAmount', 'echeances', 'gcMandateId', 'lastPaymentFailure', 'leadName', 'recouvrement']),
    champs('invoice_clients', ['email', 'gcCustomerId', 'gocardlessCustomerId', 'billingScope']),
    db.collection('_config').doc('billing').get(),
  ]);
  const billing = lus[4].exists ? (lus[4].data() || {}) : {};
  const tables = {
    contrats: lus[0], leads: lus[1], paiements: lus[2], fiches: lus[3], factures: [],
    eiCustomerIds: Array.isArray(billing.eiCustomerIds) ? billing.eiCustomerIds : [],
  };
  /* Premier passage : quelles fiches, quels prélèvements. Second : avec leurs factures. */
  const r = rapprocher(emails, indexer(tables));
  const gcIds = uniq([].concat.apply([], r.paiements.map(function (p) {
    return (Array.isArray(p.paymentsHistory) ? p.paymentsHistory : []).map(function (h) { return h && h.gcPaymentId; }).concat([p.gcPaymentId]);
  })));
  const f = await Promise.all([
    parLots('invoices', 'clientId', r.fiches.map(function (x) { return x.id; }), CH_FACTURE),
    parLots('invoices', 'gcPaymentId', gcIds, CH_FACTURE),
  ]);
  const vues = {};
  f[0].concat(f[1]).forEach(function (i) { vues[i.id] = i; });
  tables.factures = Object.keys(vues).map(function (id) { return vues[id]; });
  const fin = rapprocher(emails, indexer(tables));
  /* La règle contrôle les clients GoCardless venus des PAIEMENTS ; ici, ceux que
     seule la fiche de facturation porte (saisie libre dans la facturation). */
  fin.customers = uniq(fin.customers.concat([].concat.apply([], fin.fiches.map(customersFiche))));
  const etranger = tables.fiches.some(function (f) { return fin.fiches.indexOf(f) < 0 && customersFiche(f).some(du); })
    || tables.paiements.some(function (p) { return fin.paiements.indexOf(p) < 0 && du(p.gcCustomerId); });
  function du(c) { return !!c && fin.customers.indexOf(c) >= 0; }
  if (etranger && fin.etat !== 'ei') { fin.etat = 'douteux'; fin.raisons.push('client_gocardless_partage'); }
  fin.ouvert = fin.etat === 'relie' || fin.etat === 'relie_email';
  return fin;
}

async function gcListe(ressource, customer, signal) {
  const jeton = process.env.GOCARDLESS_ACCESS_TOKEN;
  if (!jeton) throw new Error('GOCARDLESS_ACCESS_TOKEN absent');
  const out = [];
  let apres = null;
  do {
    const r = await fetch(GC_BASE + '/' + ressource + '?limit=500&customer=' + encodeURIComponent(customer) + (apres ? '&after=' + encodeURIComponent(apres) : ''), {
      headers: { Authorization: 'Bearer ' + jeton, 'GoCardless-Version': '2015-07-06', Accept: 'application/json' },
      signal: signal,
    });
    if (!r.ok) throw new Error('GoCardless ' + r.status);
    const j = await r.json();
    out.push.apply(out, j[ressource] || []);
    apres = j.meta && j.meta.cursors && j.meta.cursors.after;
  } while (apres);
  return out;
}

async function lireGoCardless(customers) {
  const gc = { payments: [], subscriptions: [], instalment_schedules: [] };
  const signal = AbortSignal.timeout(DELAI_GC_MS);
  await Promise.all([].concat.apply([], customers.map(function (c) {
    return Object.keys(gc).map(async function (res) { gc[res].push.apply(gc[res], await gcListe(res, c, signal)); });
  })));
  return gc;
}

/* Les lignes AVEC leur prélèvement GoCardless (`_gc`), pour le serveur seul. */
async function lignesDe(r, emails, sansReglage) {
  const lus = await Promise.all([lireGoCardless(r.customers), Carte.lireCartes(r.customers), Carte.config()]);
  const gc = Carte.adapter(lus[0], {
    cartes: lus[1], cfg: lus[2], paiements: r.paiements, factures: r.factures, emails: emails, maintenant: Date.now(), sansReglage: sansReglage,
  });
  return prelevementsPourEleve(gc, r.factures, r.paiements, jourParis(new Date()));
}
/* sansReglage : liste des admins, bouton éteint compris. */
async function lignesCarte(emails, sansReglage) {
  const r = await dossierDe(emails);
  return { dossier: r, lignes: r.ouvert ? (await lignesDe(r, emails, sansReglage)).filter(function (l) { return l.carte; }) : [] };
}

/* ── Réponses ──────────────────────────────────────────────────────────── */

function autresAdresses(r, emails) {
  return uniq(r.fiches.map(function (f) { return norm(f.email); }).concat(r.paiements.map(function (p) { return norm(p.leadEmail); })))
    .filter(function (e) { return emails.indexOf(e) < 0; });
}
async function finances(emails) {
  const r = await dossierDe(emails);
  const out = { ok: true, etat: r.etat, prelevements: [], echeancierIndisponible: false, factures: [], contrats: contratsPourEleve(r.contrats), autresAdresses: [] };
  if (!r.ouvert) {
    if (r.etat === 'douteux') console.warn('[academy-espace] finances masquées :', r.raisons.join(', '));
    return out;
  }
  out.factures = facturesPourEleve(r.factures);
  /* Serveur à serveur : l'Academy masque tout si l'une d'elles est un AUTRE
     compte élève (la règle « croiser » du contrôle à blanc). */
  out.autresAdresses = autresAdresses(r, emails);
  try {
    out.prelevements = (await lignesDe(r, emails)).map(function (l) { delete l._gc; return l; });
  } catch (e) {
    console.warn('[academy-espace] GoCardless illisible :', e && e.message);
    out.echeancierIndisponible = true;
  }
  return out;
}

/* Le PDF, ou null : appartenance revérifiée à chaque téléchargement. */
async function facturePdf(emails, id) {
  const r = await dossierDe(emails);
  const f = r.ouvert && facturesPourEleve(r.factures).find(function (x) { return x.id === id; });
  if (!f || !f.pdf) return null;
  const { reassembleBase64Chunks } = require('./_billing-helpers'); /* ici : inutile aux séances */
  const q = await db.collection('invoices').doc(id).collection('pdf').orderBy('index').get();
  return q.empty ? null : { nom: f.numero, contenu: reassembleBase64Chunks(q.docs.map(function (d) { return d.data(); })) };
}

async function contratPdf(emails, id) {
  const r = await dossierDe(emails);
  if (!r.contrats.some(function (c) { return c.id === id; })) return null;
  const ref = db.collection('signature_requests').doc(id);
  const s = await ref.get();
  let b64 = String((s.data() || {}).signedPdfBase64 || '');
  if (!b64) {
    const q = await ref.collection('signed_pdf').orderBy('chunk').get();
    b64 = q.docs.map(function (d) { return (d.data() || {}).data || ''; }).join('');
  }
  b64 = b64.replace(/^data:application\/pdf;base64,/, '');
  return b64 ? { nom: 'contrat-signe', contenu: Buffer.from(b64, 'base64') } : null;
}

module.exports = { lignesCarte, autresAdresses, lireGoCardless, jourParis, finances, facturePdf, contratPdf, prelevementsPourEleve, facturesPourEleve };
