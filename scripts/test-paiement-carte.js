/* node --test scripts/test-paiement-carte.js — échéance refusée réglée par carte.
   Base en mémoire, faux GoCardless et faux Qonto : aucune connexion, données
   fictives. */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
Object.assign(process.env, {
  GOCARDLESS_ACCESS_TOKEN: 'essai', GOCARDLESS_ENVIRONMENT: 'sandbox', ACADEMY_BRIDGE_KEY: 'cle-de-test', CRON_SECRET: 'cron',
  QONTO_OAUTH_CLIENT_ID: 'a', QONTO_OAUTH_CLIENT_SECRET: 'b', QONTO_STAGING_TOKEN: 'c', PAIEMENT_CARTE_CLE: 'cle-locale',
});

/* ── Base en mémoire ── */
let BASE = {}, n = 0;
const OP = Symbol('op');
const FieldValue = {
  serverTimestamp: function () { return { [OP]: function () { return Date.now(); } }; },
  increment: function (x) { return { [OP]: function (v) { return (Number(v) || 0) + x; } }; },
  arrayUnion: function () { const a = [].slice.call(arguments); return { [OP]: function (v) { return (v || []).concat(a); } }; },
  delete: function () { return { [OP]: function () { return undefined; } }; },
};
const Timestamp = { fromDate: function (d) { return { toDate: function () { return d; } }; } };
function op(v) { return v && typeof v === 'object' && v[OP]; }
function poser(o, chemin, v) {
  const c = chemin.split('.'); let x = o;
  while (c.length > 1) { const k = c.shift(); if (!x[k] || typeof x[k] !== 'object') x[k] = {}; x = x[k]; }
  const f = op(v); x[c[0]] = f ? f(x[c[0]]) : v;
}
function fusion(o, d) {
  Object.keys(d).forEach(function (k) {
    const v = d[k], f = op(v);
    if (f) o[k] = f(o[k]);
    else if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype && !v.toDate) { if (!o[k] || typeof o[k] !== 'object') o[k] = {}; fusion(o[k], v); }
    else { if (v === undefined) throw new Error('undefined interdit : ' + k); o[k] = v; }
  });
}
function lire(o, chemin) { return chemin.split('.').reduce(function (x, k) { return x && x[k]; }, o); }
function snap(c, id) { const d = (BASE[c] || {})[id]; const fige = d && Object.assign({}, d); return { id: id, exists: !!d, ref: doc(c, id), data: function () { return fige; } }; }
function doc(c, id) {
  return {
    id: id,
    get: async function () { return snap(c, id); },
    set: async function (d, o) { BASE[c] = BASE[c] || {}; if (!(o && o.merge) || !BASE[c][id]) BASE[c][id] = {}; fusion(BASE[c][id], d); },
    update: async function (d) { if (!(BASE[c] || {})[id]) throw new Error('absent : ' + c + '/' + id); Object.keys(d).forEach(function (k) { if (d[k] === undefined) throw new Error('undefined interdit : ' + k); poser(BASE[c][id], k, d[k]); }); },
    collection: function (s) { return requete(c + '/' + id + '/' + s, []); },
  };
}
function requete(c, filtres) {
  const q = {
    where: function (f, o, v) { return requete(c, filtres.concat([[f, o, v]])); },
    select: function () { return q; }, limit: function () { return q; }, orderBy: function () { return q; },
    get: async function () {
      const docs = Object.keys(BASE[c] || {}).filter(function (id) {
        return filtres.every(function (x) {
          const v = lire(BASE[c][id], x[0]);
          return x[1] === 'in' ? x[2].indexOf(v) >= 0 : (x[1] === 'array-contains' ? (v || []).indexOf(x[2]) >= 0 : v === x[2]);
        });
      }).map(function (id) { return snap(c, id); });
      return { docs: docs, empty: !docs.length, size: docs.length, forEach: function (g) { docs.forEach(g); } };
    },
  };
  return q;
}
let file = Promise.resolve();
const db = {
  collection: function (c) { return Object.assign(requete(c, []), { doc: function (id) { return doc(c, id || 'auto' + (++n)); }, add: async function (d) { const r = doc(c, 'auto' + (++n)); await r.set(d); return r; } }); },
  batch: function () { const l = []; return { set: function (r, d) { l.push([r, d]); }, commit: async function () { for (const x of l) await x[0].set(x[1]); } }; },
  /* Les transactions passent l'une après l'autre, comme le garantit Firestore. */
  runTransaction: function (f) {
    const p = file.then(async function () {
      const ecrits = [];
      const r = await f({ get: function (x) { return x.get(); }, set: function (x, d, o) { ecrits.push(function () { return x.set(d, o); }); }, update: function (x, d) { ecrits.push(function () { return x.update(d); }); } });
      for (const e of ecrits) await e();
      return r;
    });
    file = p.catch(function () {});
    return p;
  },
};
let academy = [], academyRep = null, qontoFactures = [], role = 'admin';
const charge = Module._load;
Module._load = function (r) {
  if (r === './_firebaseAdmin') return { db: db, admin: { firestore: { FieldValue: FieldValue, Timestamp: Timestamp }, auth: function () { return {}; } } };
  if (r === './_accesPaiement') return Object.assign({}, charge.apply(this, arguments), { ouvrirSiPaye: async function (id) { academy.push(id); return academyRep; } });
  if (r === './_billing-gmail') return { sendGmailWithAttachment: async function (m) { if (gmailKo) throw gmailKo; courrier.push(m); return { messageId: 'm' }; } };
  if (r === './_qonto-invoice-flow') return { markPaidAtQonto: async function (id) { qontoFactures.push(id); return { ok: true }; } };
  if (r === './_verifyFirebaseAuth') return { requireAdmin: async function (req, res) { if (role === 'admin') return { uid: 'u1', email: 'admin@exemple.com' }; res.status(403).json({ error: 'non' }); return null; } };
  return charge.apply(this, arguments);
};

/* ── Faux GoCardless et faux Qonto ── */
let GC, QT, appels, pont = [], pontKo = false, courrier = [], gmailKo = null, espace = null;
function rep(code, j) { return { ok: code < 400, status: code, json: async function () { return j; }, text: async function () { return JSON.stringify(j); } }; }
global.fetch = async function (url, o) {
  const u = new URL(url), m = (o && o.method) || 'GET', c = u.pathname, corps = o && o.body && o.body[0] === '{' ? JSON.parse(o.body) : null;
  appels.push(m + ' ' + c);
  if (/academy/.test(u.host)) { if (pontKo) return rep(503, {}); if (/page-paiements/.test(c)) return rep(200, Object.assign({ ok: true }, espace(corps))); pont.push(corps.email + ' ' + corps.attendu); return rep(200, { ok: true, found: true }); }
  if (/gocardless/.test(u.host)) {
    const p = c.match(/^\/payments\/([^/]+)(\/actions\/cancel)?$/);
    if (p) {
      const x = GC.payments.find(function (y) { return y.id === p[1]; });
      if (p[2]) {
        if (GC.cancelKo) { x.status = GC.cancelKo; return rep(422, {}); }
        if (x.status !== 'pending_submission') return rep(422, {});
        x.status = 'cancelled';
      }
      if (m === 'PUT') x.metadata = corps.payments.metadata;
      return rep(200, { payments: Object.assign({}, x) });
    }
    if (/^\/mandates\//.test(c)) return rep(200, { mandates: { id: 'MD1', status: GC.mandat, links: { customer: 'CU1' } } });
    const res = c.slice(1), st = u.searchParams.get('status'), j = { meta: { cursors: { after: null } } };
    j[res] = (GC[res] || []).filter(function (x) { return !st || x.status === st; }).map(function (x) { return Object.assign({}, x); });
    return rep(200, j);
  }
  if (QT.panne) return rep(503, {});
  if (c === '/v2/organization') return rep(200, { organization: { legal_name: 'AMBITIO CORP', bank_accounts: [{ id: 'B1', iban: 'FR76' }] } });
  if (c === '/v2/payment_links/connections') return rep(200, { status: QT.connexion, bank_account_id: 'B1' });
  if (c === '/v2/payment_links' && m === 'POST') {
    const total = corps.payment_link.items.reduce(function (s, i) { return s + Number(i.unit_price.value); }, 0);
    const l = { id: 'L' + (Object.keys(QT.liens).length + 1), status: 'open', corps: corps, amount: { value: total.toFixed(2), currency: 'EUR' }, paiements: [] };
    l.url = 'https://payer.exemple/' + l.id; QT.liens[l.id] = l;
    return rep(200, { payment_link: l });
  }
  const k = c.match(/^\/v2\/payment_links\/([^/]+)(?:\/(payments|deactivate))?$/);
  if (!k) throw new Error('appel inattendu ' + m + ' ' + url);
  const l = QT.liens[k[1]];
  if (k[2] === 'payments') return rep(200, { payments: l.paiements });
  if (k[2] === 'deactivate') { if (l.status !== 'open') return rep(422, {}); l.status = 'canceled'; return rep(200, l); }
  return rep(200, { payment_link: l });
};
function payer(lien, montant, statut, id) {
  const l = QT.liens[lien]; l.status = statut === 'pending' ? 'processing' : 'paid';
  l.paiements = l.paiements.filter(function (p) { return p.id !== (id || 'QP1'); }).concat([{ id: id || 'QP1', status: statut || 'paid', amount: { value: String(montant), currency: 'EUR' }, paid_at: new Date().toISOString(), payment_method: 'credit_card' }]);
}

const Q = require('../api/_qontoLiens');
const C = require('../api/_paiementCarte');
const A = require('../api/_paiementCarteActions');
const F = require('../api/_espaceFinances');
const EMAILS = ['eleve@exemple.com'];
const AUJ = F.jourParis(new Date());
function jour(d) { const x = new Date(AUJ + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); }
const ID = C.idDe('PM2');
function pm(id, d, status, plus) { return Object.assign({ id: id, charge_date: jour(d), status: status, amount: 120000, amount_refunded: 0, currency: 'EUR', created_at: jour(-60) + 'T10:00:00Z', metadata: {}, links: { mandate: 'MD1', instalment_schedule: 'IS1' } }, plus || {}); }
function depart(o) {
  o = o || {};
  appels = []; academy = []; academyRep = { ok: false, raison: 'pas_verrouille' }; qontoFactures = []; role = 'admin';
  GC = { mandat: 'active', payments: [pm('PM1', -35, 'paid_out'), pm('PM2', -5, 'failed'), pm('PM3', 25, 'pending_submission')], subscriptions: [], instalment_schedules: [{ id: 'IS1', status: 'active', created_at: jour(-60) + 'T10:00:00Z' }] };
  QT = { liens: {}, connexion: 'enabled' };
  BASE = {
    _config: { paiement_carte: { actif: true, modeTest: false, frais: 40, depuis: jour(-10) }, billing: {} },
    paiement_carte_secrets: { qonto: Q.champsJetons({ access_token: 'x', expires_in: 3600 }) },
    leads: { l1: { email: EMAILS[0] } },
    users: { a1: { role: 'admin' }, a2: { role: 'admin', status: 'disabled' }, c1: { role: 'coach' } },
    signature_requests: { s1: { status: 'signed', leadId: 'l1', clientEmail: EMAILS[0], signers: [{ email: EMAILS[0] }] } },
    payments: { p1: { leadId: 'l1', leadEmail: EMAILS[0], leadName: 'Client Essai', contractRequestId: 's1', gcCustomerId: 'CU1', gcMandateId: 'MD1', gcInstalmentScheduleId: 'IS1', installmentsCount: 3, paidCount: 1, paidAmount: 1200, paymentsHistory: [{ gcPaymentId: 'PM1', amount: 1200 }], lastPaymentFailure: { paymentId: 'PM2', at: 1 } } },
    invoice_clients: { f1: { email: EMAILS[0], gcCustomerId: 'CU1' } },
    invoices: o.sansFacture ? {} : { i2: { clientId: 'f1', gcPaymentId: 'PM2', status: 'draft', totalTtc: 1200, notesPublic: 'Rejet', _rejetGc: { etat: 'actif', gcStatus: 'failed' }, _pendingValidation: true } },
  };
}
const carte = function () { return BASE.paiements_carte[ID]; };
const cloches = function () { return Object.keys(BASE.inbox_notifications || {}).map(function (k) { return BASE.inbox_notifications[k].type.replace('paiement_carte_', ''); }); };
async function vue() { return (await F.finances(EMAILS)).prelevements; }
const ev = function (action, id) { return { resource_type: 'payments', action: action, links: { payment: id || 'PM2' } }; };

/* ── Règles ── */
test('éteint : rien ne change et rien ne s\'ouvre', async function () {
  depart(); BASE._config.paiement_carte.actif = false;
  assert.ok((await vue()).every(function (l) { return !l.carte; }));
  assert.equal((await A.ouvrir(EMAILS, ID)).code, 'indisponible');
  assert.deepEqual(appels.filter(function (a) { return /^(POST|PUT|PATCH)/.test(a); }), []);
});
test('l\'élève voit l\'échéance, les frais et le total, sans donnée interne', async function () {
  depart();
  const l = (await vue())[1];
  assert.deepEqual(l, { id: 'e2', date: jour(-5), montant: 1200, statut: 'non_abouti', facture: '', factureEnPreparation: false, carte: { etat: 'a_payer', id: ID, frais: 40, total: 1240 } });
});
test('mode test, refus ancien, contestation, facture déjà émise, EI', async function () {
  depart(); BASE._config.paiement_carte.modeTest = true;
  assert.equal((await vue())[1].carte, undefined);
  BASE._config.paiement_carte.testEmails = EMAILS;
  assert.equal((await vue())[1].carte.etat, 'a_payer');
  BASE._config.paiement_carte.depuis = AUJ;
  assert.equal((await vue())[1].carte, undefined);
  BASE._config.paiement_carte.echeancesValidees = { [ID]: { par: 'x' } };
  assert.equal((await vue())[1].carte.etat, 'a_payer');
  GC.payments[1].status = 'charged_back';
  assert.equal((await vue())[1].carte, undefined);
  depart(); BASE.invoices.i2 = { clientId: 'f1', gcPaymentId: 'PM2', status: 'sent', number: 'F1', totalTtc: 1200 };
  assert.equal((await vue())[1].carte, undefined);
  depart(); BASE.invoice_clients.f1.billingScope = 'ei';
  assert.equal((await A.ouvrir(EMAILS, ID)).code, 'indisponible');
});
test('deux refus : le plus ancien d\'abord', async function () {
  depart(); GC.payments[2] = pm('PM3', -1, 'failed');
  const l = await vue();
  assert.equal(l[1].carte.etat, 'a_payer'); assert.deepEqual(l[2].carte, { etat: 'apres' });
  assert.equal((await A.ouvrir(EMAILS, C.idDe('PM3'))).code, 'indisponible');
});
test('un autre élève ne peut ni payer ni suivre', async function () {
  depart(); await A.ouvrir(EMAILS, ID);
  assert.equal((await A.ouvrir(['autre@exemple.com'], ID)).ok, false);
  assert.equal((await A.verifier(['autre@exemple.com'], ID)).code, 'introuvable');
});

/* ── Ouverture ── */
test('un clic : un lien de 1 240 € en deux lignes, à usage unique', async function () {
  depart();
  const r = await A.ouvrir(EMAILS, ID);
  assert.deepEqual(r, { ok: true, etat: 'en_cours', url: 'https://payer.exemple/L1' });
  const l = QT.liens.L1.corps.payment_link;
  assert.equal(l.reusable, false);
  assert.deepEqual(l.items.map(function (i) { return i.unit_price.value; }), ['1200.00', '40.00']);
});
test('deux clics en même temps puis un troisième : un seul lien', async function () {
  depart();
  const r = await Promise.all([A.ouvrir(EMAILS, ID), A.ouvrir(EMAILS, ID)]);
  assert.equal(r.filter(function (x) { return x.ok; }).length, 1);
  assert.equal(r.find(function (x) { return !x.ok; }).code, 'patientez');
  assert.equal((await A.ouvrir(EMAILS, ID)).url, 'https://payer.exemple/L1');
  assert.equal(Object.keys(QT.liens).length, 1);
});
test('frais retirés par un admin : 1 200 €', async function () {
  depart(); BASE.paiements_carte = { [ID]: { gcPaymentId: 'PM2', gcCustomerId: 'CU1', fraisRetires: { par: 'x' } } };
  assert.equal((await vue())[1].carte.total, 1200);
  await A.ouvrir(EMAILS, ID);
  assert.equal(QT.liens.L1.amount.value, '1200.00');
});
test('nouvel essai programmé : annulé avant de donner le lien, échéance toujours due', async function () {
  depart(); GC.payments[1].status = 'pending_submission';
  assert.equal((await A.ouvrir(EMAILS, ID)).ok, true);
  assert.equal(GC.payments[1].status, 'cancelled');
  assert.equal(carte().essaiAnnule, true);
  const l = (await vue())[1];
  assert.equal(l.statut, 'non_abouti'); assert.equal(l.carte.etat, 'en_cours');
  assert.deepEqual(await A.filtrerEvenements([ev('cancelled')]), []);
});
test('nouvel essai déjà à la banque : pas de bouton, pas de lien', async function () {
  depart(); GC.payments[1].status = 'submitted';
  assert.deepEqual((await vue())[1].carte, { etat: 'presentation' });
  assert.equal((await A.ouvrir(EMAILS, ID)).code, 'presentation');
  assert.equal(Object.keys(QT.liens).length, 0);
});
test('l\'annulation échoue au dernier moment : le lien est refermé', async function () {
  depart(); GC.payments[1].status = 'pending_submission'; GC.cancelKo = 'submitted';
  assert.equal((await A.ouvrir(EMAILS, ID)).code, 'presentation');
  assert.equal(QT.liens.L1.status, 'canceled');
  assert.equal(carte().etat, 'abandonne');
});
test('Qonto en panne ou liens inactifs : aucun prélèvement n\'est annulé', async function () {
  depart(); GC.payments[1].status = 'pending_submission'; QT.connexion = 'pending';
  assert.equal((await A.ouvrir(EMAILS, ID)).code, 'indisponible');
  assert.equal(GC.payments[1].status, 'pending_submission');
  assert.equal(carte().verrou, 0);
});

/* ── Paiement ── */
test('payée : encaissé sans les frais, facture prête à valider, note chez GoCardless', async function () {
  depart(); await A.ouvrir(EMAILS, ID); payer('L1', 1240);
  assert.equal((await A.verifier(EMAILS, ID)).etat, 'paye');
  const p = BASE.payments.p1;
  assert.equal(p.paidCount, 2); assert.equal(p.paidAmount, 2400);
  assert.equal(p.paymentsHistory[1].moyen, 'carte'); assert.equal(p.paymentsHistory[1].amount, 1200);
  assert.match(GC.payments[1].metadata.reglement, /^Réglé par carte le .*ne pas représenter$/);
  const i = BASE.invoices.i2;
  assert.equal(i.status, 'draft'); assert.equal(i._rejetGc.etat, 'regle_carte'); assert.equal(i._notesPublicAvantCarte, 'Rejet');
  const l = await vue();
  assert.equal(l[1].statut, 'paye'); assert.equal(l[1].moyen, 'carte'); assert.equal(l[1].regleeLe, AUJ); assert.equal(l[1].montant, 1200);
  assert.equal(l[2].statut, 'prevu');
  assert.equal(GC.payments[2].status, 'pending_submission');
  assert.deepEqual(cloches(), ['paye']);
});
test('confirmée trois fois à la fois : comptée une seule fois', async function () {
  depart(); await A.ouvrir(EMAILS, ID); payer('L1', 1240);
  await Promise.all([A.confirmer(ID), A.confirmerParLien('L1'), A.verifier(EMAILS, ID)]);
  await A.passage();
  assert.equal(BASE.payments.p1.paidAmount, 2400);
  assert.equal(BASE.payments.p1.paymentsHistory.length, 2);
  assert.deepEqual(cloches(), ['paye']);
});
test('en attente puis payée ; montant inattendu jamais accepté', async function () {
  depart(); await A.ouvrir(EMAILS, ID); payer('L1', 1240, 'pending');
  assert.equal((await A.verifier(EMAILS, ID)).etat, 'verification');
  assert.equal((await vue())[1].carte.etat, 'verification');
  assert.equal((await A.ouvrir(EMAILS, ID)).code, 'verification');
  payer('L1', 12.4);
  await A.verifier(EMAILS, ID);
  assert.equal(carte().paye, undefined); assert.deepEqual(cloches(), ['montant']);
  payer('L1', 1240);
  assert.equal((await A.verifier(EMAILS, ID)).etat, 'paye');
});
test('facture déjà numérotée : marquée payée par carte, dans Team et chez Qonto', async function () {
  depart(); Object.assign(BASE.invoices.i2, { status: 'sent', number: 'F2', qonto: { invoiceId: 'QF2' } });
  await A.ouvrir(EMAILS, ID); payer('L1', 1240); await A.confirmer(ID);
  const i = BASE.invoices.i2;
  assert.equal(i.status, 'paid'); assert.equal(i.paidVia, 'card'); assert.equal(i.paidAmount, 1200); assert.equal(i.number, 'F2');
  assert.deepEqual(qontoFactures, ['QF2']);
  assert.equal(carte().suitesEnCours, false);
});
test('brouillon numéroté plus tard : le passage le solde', async function () {
  depart(); await A.ouvrir(EMAILS, ID); payer('L1', 1240); await A.confirmer(ID);
  assert.equal(carte().suitesEnCours, true);
  Object.assign(BASE.invoices.i2, { status: 'validated', number: 'F3' });
  await A.passage();
  assert.equal(BASE.invoices.i2.status, 'paid'); assert.equal(carte().suitesEnCours, false);
});
test('l\'Academy ne répond pas : repris au passage suivant, rien n\'est compté deux fois', async function () {
  depart(); academyRep = { ok: false, raison: 'erreur' };
  await A.ouvrir(EMAILS, ID); payer('L1', 1240); await A.confirmer(ID);
  assert.equal(carte().suites.academy, undefined);
  academyRep = { ok: true }; await A.passage();
  assert.ok(carte().suites.academy); assert.equal(academy.length, 2);
  assert.equal(BASE.payments.p1.paidAmount, 2400);
});
test('autorisation annulée : les seules échéances restantes sont proposées aux admins', async function () {
  depart(); GC.mandat = 'cancelled'; GC.payments[2].status = 'cancelled';
  await A.ouvrir(EMAILS, ID); payer('L1', 1240); await A.confirmer(ID);
  assert.deepEqual(carte().reste, [{ date: jour(25), montant: 1200 }]);
  assert.ok(cloches().indexOf('mandat') >= 0);
});

/* ── Jamais deux fois ── */
test('« Réessayer » après le paiement : annulé, les admins sont prévenus', async function () {
  depart(); await A.ouvrir(EMAILS, ID); payer('L1', 1240); await A.confirmer(ID);
  GC.payments[1].status = 'pending_submission';
  assert.deepEqual(await A.filtrerEvenements([ev('resubmission_requested'), ev('paid_out', 'PM1')]), [ev('paid_out', 'PM1')]);
  assert.equal(GC.payments[1].status, 'cancelled');
  assert.ok(cloches().indexOf('relance_annulee') >= 0);
});
test('nouvel essai déjà parti ou encaissé : alerte, aucun remboursement automatique', async function () {
  depart(); await A.ouvrir(EMAILS, ID); payer('L1', 1240); await A.confirmer(ID);
  GC.payments[1].status = 'submitted';
  assert.deepEqual(await A.filtrerEvenements([ev('submitted')]), []);
  GC.payments[1].status = 'paid_out';
  assert.deepEqual(await A.filtrerEvenements([ev('confirmed'), ev('paid_out')]), []);
  assert.deepEqual(cloches().sort(), ['double_prelevement', 'paye', 'relance_partie']);
  assert.ok(!appels.some(function (a) { return /refund/.test(a); }));
  assert.equal(BASE.payments.p1.paidAmount, 2400);
});
test('« Réessayer » pendant que le lien est ouvert : annulé', async function () {
  depart(); await A.ouvrir(EMAILS, ID);
  GC.payments[1].status = 'pending_submission';
  assert.equal((await A.filtrerEvenements([ev('resubmission_requested')])).length, 1);
  assert.equal(GC.payments[1].status, 'cancelled'); assert.equal(QT.liens.L1.status, 'open');
});
test('base en panne : les événements suivent leur chemin habituel', async function () {
  depart(); const garde = db.collection; db.collection = function () { throw new Error('panne'); };
  try { assert.equal((await A.filtrerEvenements([ev('failed'), { resource_type: 'mandates' }])).length, 2); } finally { db.collection = garde; }
});
test('payé par deux liens : une seule échéance comptée, admins prévenus', async function () {
  depart(); await A.ouvrir(EMAILS, ID); payer('L1', 1240); payer('L1', 1240, 'paid', 'QP2'); await A.confirmer(ID);
  assert.equal(BASE.payments.p1.paidAmount, 2400);
  assert.deepEqual(cloches().sort(), ['double_carte', 'paye']);
});

/* ── Abandon et contrôle ── */
test('lien de plus de 2 h : fermé ; toujours due ; admins prévenus après 24 h', async function () {
  depart(); GC.payments[1].status = 'pending_submission';
  await A.ouvrir(EMAILS, ID); carte().lien.expireLe = 1;
  assert.equal((await A.passage()).abandons, 1);
  assert.equal(QT.liens.L1.status, 'canceled');
  assert.equal((await vue())[1].carte.etat, 'a_payer');
  assert.deepEqual(cloches(), []);
  carte().abandonneLe = Date.now() - 25 * 3600000;
  await A.passage(); await A.passage();
  assert.deepEqual(cloches(), ['abandon']);
  assert.equal((await A.ouvrir(EMAILS, ID)).url, 'https://payer.exemple/L2');
});
test('payé à la dernière seconde avant la fermeture : compté', async function () {
  depart(); await A.ouvrir(EMAILS, ID); payer('L1', 1240); carte().lien.expireLe = 1;
  await A.passage();
  assert.equal(carte().etat, 'paye'); assert.equal(BASE.payments.p1.paidAmount, 2400);
});
test('contrôle du jour : une fois, et répare un encaissement effacé', async function () {
  depart(); await A.ouvrir(EMAILS, ID); payer('L1', 1240); await A.confirmer(ID);
  BASE.payments.p1.paymentsHistory.pop(); BASE.payments.p1.paidCount = 1; BASE.payments.p1.paidAmount = 1200;
  await A.passage();
  assert.equal(BASE.payments.p1.paidAmount, 2400);
  assert.deepEqual(BASE.paiements_carte_controles[AUJ].ecarts, [{ id: ID, quoi: 'absent_de_team' }]);
  assert.equal((await A.passage()).controles, undefined);
});

/* ── Qonto et routes ── */
test('titulaire : AMBITIO CORP seulement ; jetons chiffrés ; signature', function () {
  assert.ok(Q.estTitulaire('SAS Ambitio Corp')); assert.ok(!Q.estTitulaire('Adrien François')); assert.ok(!Q.estTitulaire('AMBITIO CORP EI'));
  const c = Q.__test.chiffrer('secret'); assert.ok(c.indexOf('secret') < 0); assert.equal(Q.__test.dechiffrer(c), 'secret');
  const h = 't=1704110400,v1=56aff06dc227db80d6568a5070f912c601c31f20451745d257cbc0b5dfa93805';
  assert.equal(Q.signatureValide(h, '{"test":"data"}', 'test-secret'), true);
  assert.equal(Q.signatureValide(h, '{"test":"autre"}', 'test-secret'), false);
  assert.equal(Q.signatureValide('', '{}', 'test-secret'), false);
});
test('essai et réel mélangés : refusé', async function () {
  depart(); process.env.QONTO_OAUTH_ENV = 'production';
  try { await assert.rejects(Q.verifierTitulaire(), { code: 'environnements_differents' }); } finally { delete process.env.QONTO_OAUTH_ENV; }
});
async function route(f, req) {
  const r = { setHeader: function () {}, status: function (c) { this.code = c; return this; }, json: function (j) { this.corps = j; } };
  await f(Object.assign({ headers: {}, query: {} }, req), r); return r;
}
test('route Academy : un identifiant opaque, jamais un montant', async function () {
  depart(); const f = require('../api/academy-espace.js');
  const h = { 'x-bridge-key': 'cle-de-test' };
  assert.equal((await route(f, { method: 'POST', headers: h, body: { action: 'carte_ouvrir', emails: EMAILS, id: 'PM2' } })).code, 400);
  const r = await route(f, { method: 'POST', headers: h, body: { action: 'carte_ouvrir', emails: EMAILS, id: ID, montant: 1 } });
  assert.equal(r.corps.ok, true); assert.equal(QT.liens.L1.amount.value, '1240.00');
});
test('admin : liste, ouverture un par un, frais, production', async function () {
  depart(); const f = require('../api/paiement-carte-admin.js');
  BASE._config.paiement_carte = {};
  const l = (await route(f, { method: 'GET', query: { action: 'refus' } })).corps.lignes;
  assert.equal(l.length, 1); assert.equal(l[0].payable, true); assert.equal(l[0].montant, 1200); assert.equal(l[0].frais, 40); assert.equal(l[0].mandat, 'active');
  const post = function (b) { return route(f, { method: 'POST', body: b }); };
  await post({ action: 'decider', ids: [ID], choix: 'ouvrir' });
  assert.ok(BASE._config.paiement_carte.echeancesValidees[ID].par);
  await post({ action: 'frais', gcPaymentId: 'PM2', retirer: true });
  assert.ok(carte().fraisRetires);
  assert.equal((await post({ action: 'mode', production: true, confirmation: 'oui' })).code, 400);
  assert.equal((await post({ action: 'mode', production: true, confirmation: 'PRODUCTION' })).code, 400, 'bac à sable');
  assert.equal((await post({ action: 'reglages', frais: 500, testEmails: [] })).code, 400);
  assert.equal((await post({ action: 'actif', actif: true })).corps.reglages.depuis, AUJ);
  role = 'coach'; assert.equal((await post({ action: 'actif', actif: true })).code, 403);
});
test('admin : ne pas ouvrir l\'emporte sur tout, et se reprend', async function () {
  depart(); GC.payments[2] = pm('PM3', -1, 'failed');
  const f = require('../api/paiement-carte-admin.js'), ID3 = C.idDe('PM3');
  const post = function (b) { return route(f, { method: 'POST', body: b }); };
  const ligne = async function () { return (await route(f, { method: 'GET', query: { action: 'refus' } })).corps.lignes.find(function (x) { return x.id === ID; }); };
  assert.equal((await post({ action: 'decider', ids: [ID], choix: 'fermer' })).code, 400, 'motif exigé');
  assert.equal((await post({ action: 'decider', ids: [ID], choix: 'fermer', motif: 'autre' })).code, 400, 'note exigée');
  assert.equal((await post({ action: 'decider', ids: ['PM2'], choix: 'ouvrir' })).code, 400);
  assert.equal((await post({ action: 'decider', ids: [], choix: 'ouvrir' })).code, 400);
  /* Récent, donc ouvert d'office : la fermeture le cache, le suivant devient payable. */
  assert.equal((await post({ action: 'decider', ids: [ID], choix: 'fermer', motif: 'pas_du', note: 'erreur' })).code, 200);
  let v = await vue();
  assert.equal(v[1].carte, undefined); assert.equal(v[2].carte.etat, 'a_payer');
  assert.equal((await A.ouvrir(EMAILS, ID)).code, 'indisponible');
  let l = await ligne();
  assert.equal(l.payable, true); assert.equal(l.fermee.motif, 'pas_du'); assert.equal(l.fermee.note, 'erreur');
  assert.ok(Object.values(BASE.audit_log).some(function (x) { return x.action === 'decision_fermer' && x.motif === 'pas_du'; }));
  await post({ action: 'decider', ids: [ID, ID3], choix: 'ouvrir' });
  l = await ligne(); assert.equal(l.fermee, null); assert.ok(l.ouverte.par);
  assert.equal((await vue())[1].carte.etat, 'a_payer');
  await A.ouvrir(EMAILS, ID);
  assert.equal((await post({ action: 'decider', ids: [ID], choix: 'fermer', motif: 'litige' })).code, 400, 'paiement ouvert chez l\'élève');
  assert.equal(BASE._config.paiement_carte.echeancesFermees[ID], null);
  depart(); BASE._config.paiement_carte.depuis = AUJ;
  await post({ action: 'decider', ids: [ID], choix: 'ouvrir' }); assert.equal((await vue())[1].carte.etat, 'a_payer');
  await post({ action: 'decider', ids: [ID], choix: 'attente' }); assert.equal((await vue())[1].carte, undefined);
});
test('admin : en recouvrement ou client perdu, plus rien à payer par carte', async function () {
  const f = require('../api/paiement-carte-admin.js'), post = function (b) { return route(f, { method: 'POST', body: b }); };
  const ligne = async function () { return (await route(f, { method: 'GET', query: { action: 'refus' } })).corps.lignes.find(function (x) { return x.id === ID; }); };
  depart(); GC.payments[2] = pm('PM3', -1, 'failed');
  BASE.payments.autre = { leadEmail: 'autre@exemple.com', gcCustomerId: 'CU9' };
  BASE.invoice_clients.f1.clientStatus = 'procedure';
  await post({ action: 'decider', ids: [ID], choix: 'ouvrir' });
  let l = await ligne(); assert.deepEqual([l.recouvrement, l.paiements, l.procedure], [null, ['p1'], true]);
  assert.equal((await post({ action: 'recouvrement', paiements: [], statut: 'transmis' })).code, 400);
  assert.equal((await post({ action: 'recouvrement', paiements: ['inconnu'], statut: 'transmis' })).code, 400);
  assert.equal((await post({ action: 'recouvrement', paiements: ['p1'], statut: 'regle' })).code, 400);
  for (const cas of [['transmis', 'recouvrement', 'recouvrement'], ['abandonne', 'perdu', 'client_perdu']]) {
    assert.equal((await post({ action: 'recouvrement', paiements: ['p1'], statut: cas[0], note: 'dossier 12' })).code, 200);
    assert.ok((await vue()).every(function (x) { return !x.carte; }), 'toutes les échéances, même ouvertes');
    assert.equal((await A.ouvrir(EMAILS, ID)).code, 'indisponible');
    l = await ligne(); assert.equal(l.recouvrement.etat, cas[1]); assert.equal(l.recouvrement.note, 'dossier 12');
    assert.ok(Object.values(BASE.audit_log).some(function (x) { return x.action === cas[2]; }));
  }
  assert.equal(BASE.payments.p1.recouvrement.history.length, 2); assert.equal(BASE.payments.autre.recouvrement, undefined);
  await post({ action: 'recouvrement', paiements: ['p1'], statut: '' });
  assert.equal((await ligne()).recouvrement, null); assert.equal((await vue())[1].carte.etat, 'a_payer', 'la réponse d\'avant revient');
  assert.equal(BASE.payments.p1.recouvrement.history.length, 3);
  /* Marqué depuis l'onglet Impayés : même effet ; « à transmettre » ne bloque pas. */
  BASE.payments.p1.recouvrement = { status: 'en_cours' }; assert.equal((await vue())[1].carte, undefined);
  BASE.payments.p1.recouvrement = { status: 'a_transmettre' }; assert.equal((await vue())[1].carte.etat, 'a_payer');
  await A.ouvrir(EMAILS, ID);
  assert.equal((await post({ action: 'recouvrement', paiements: ['p1'], statut: 'transmis' })).code, 400, 'paiement ouvert chez l\'élève');
  assert.equal(BASE.payments.p1.recouvrement.status, 'a_transmettre');
  role = 'coach'; assert.equal((await post({ action: 'recouvrement', paiements: ['p1'], statut: 'transmis' })).code, 403);
});
test('onglet Impayés : client perdu archivé, hors des totaux', async function () {
  depart(); const f = require('../api/payments-unpaid.js');
  Object.assign(BASE.payments.p1, { status: 'mandate_failed', totalAmount: 3600, paidAmount: 1200 });
  const lire2 = async function () { return (await route(f, { method: 'GET' })).corps; };
  let r = await lire2(); assert.deepEqual([r.kpis.dossiers, r.kpis.montantRestant, r.items[0].archive], [1, 2400, false]);
  BASE.payments.p1.recouvrement = { status: 'transmis' }; assert.equal((await lire2()).kpis.chezCabinet, 1);
  BASE.payments.p1.recouvrement = { status: 'abandonne' }; r = await lire2();
  assert.deepEqual([r.kpis.dossiers, r.kpis.montantRestant, r.items.length, r.items[0].archive], [0, 0, 1, true]);
});

/* ── Espace fermé après 7 jours ── */
const P = require('../api/_paiementCarteFermeture');
const vrai = require.cache[require.resolve('../api/_accesPaiement.js')].exports;
function a(j, h) { return Date.parse(jour(j) + 'T' + (h || '10:05') + ':00Z'); }
function delai() {
  depart(); pont = []; pontKo = false; BASE._config.paiement_carte.fermeture = true;
  BASE.leads.l1.nom = 'Client Essai'; BASE.leads.l1.accesPaiement = { statut: 'ouvert', ouvertLe: a(-60), manuel: false };
}
const jours = async function (de, au) { let b; for (let j = de; j <= au; j++) b = await P.passage({ maintenant: a(j), alerter: async function (id, s) { cloche.push(s); } }); return b; };
let cloche = [];
const acces = function () { return BASE.leads.l1.accesPaiement; };
test('7 jours : annoncés, puis l\'espace se ferme, et se rouvre au paiement', async function () {
  delai(); cloche = [];
  assert.equal((await vue())[1].carte.limite, undefined);
  await jours(0, 0);
  assert.equal(carte().delai.depuis, AUJ); assert.equal((await vue())[1].carte.limite, jour(7));
  await jours(1, 7);
  assert.equal(acces().statut, 'ouvert'); assert.deepEqual(pont, []);
  await jours(8, 8);
  assert.equal(acces().statut, 'verrouille'); assert.equal(acces().motif, 'echeance'); assert.equal(acces().echeance, ID);
  assert.deepEqual(pont, ['eleve@exemple.com true']); assert.deepEqual(cloche, ['espace_ferme']);
  /* Le passage habituel ne le rouvre pas au vu des anciens encaissements. */
  assert.equal((await vrai.ouvrirSiPaye('l1', 'cron')).raison, 'echeance');
  await vrai.passageAcces(async function () { throw new Error('aucun rappel attendu'); });
  await jours(9, 9);
  assert.equal(acces().statut, 'verrouille'); assert.equal(cloche.length, 1);
  assert.equal((await vue())[1].carte.etat, 'a_payer'); assert.equal((await vue())[1].carte.limite, undefined);
  await A.ouvrir(EMAILS, ID); payer('L1', 1240); await A.verifier(EMAILS, ID);
  assert.equal(acces().statut, 'ouvert'); assert.equal(acces().motif, undefined); assert.ok(carte().suites.academy);
  assert.deepEqual(academy, []); assert.deepEqual(pont.slice(-1), ['eleve@exemple.com false']);
});
test('jamais fermé : règle éteinte, « Ne pas ouvrir », à décider, contestée, EI, mode test', async function () {
  const cas = [
    function () { BASE._config.paiement_carte.fermeture = false; },
    function () { BASE._config.paiement_carte.actif = false; },
    function () { BASE._config.paiement_carte.echeancesFermees = { [ID]: { motif: 'pas_du' } }; },
    function () { BASE._config.paiement_carte.depuis = AUJ; },
    function () { GC.payments[1].status = 'charged_back'; },
    function () { BASE.invoice_clients.f1.billingScope = 'ei'; },
    function () { BASE._config.paiement_carte.modeTest = true; },
  ];
  for (const c of cas) { delai(); c(); await jours(0, 9); assert.equal(acces().statut, 'ouvert'); assert.equal(BASE.paiements_carte, undefined); }
});
test('nouvel essai : on attend ; refusé à nouveau : 7 nouveaux jours', async function () {
  delai(); await jours(0, 6);
  GC.payments[1].status = 'submitted'; await jours(7, 11); assert.equal(acces().statut, 'ouvert');
  GC.payments[1].status = 'failed'; await jours(12, 19); assert.equal(acces().statut, 'ouvert'); assert.equal(carte().delai.depuis, jour(12));
  await jours(20, 20); assert.equal(acces().statut, 'verrouille');
});
test('fermé puis réglé autrement, ou règle éteinte : rouvert', async function () {
  delai(); await jours(0, 8); assert.equal(acces().statut, 'verrouille');
  GC.payments[1].status = 'submitted'; await jours(9, 9); assert.equal(acces().statut, 'verrouille');
  GC.payments[1].status = 'paid_out'; await jours(10, 10); assert.equal(acces().statut, 'ouvert');
  delai(); await jours(0, 8);
  BASE._config.paiement_carte.echeancesFermees = { [ID]: { motif: 'arrangement' } }; await jours(9, 9); assert.equal(acces().statut, 'ouvert');
  delai(); await jours(0, 8); BASE._config.paiement_carte.fermeture = false; await jours(8, 8); assert.equal(acces().statut, 'ouvert');
  BASE._config.paiement_carte.fermeture = true; await jours(9, 9); assert.equal(acces().statut, 'ouvert', '7 nouveaux jours');
});
test('en recouvrement ou perdu : l\'espace fermé reste fermé, un espace ouvert ne se ferme pas seul', async function () {
  for (const st of ['transmis', 'abandonne']) {
    delai(); await jours(0, 8); BASE.payments.p1.recouvrement = { status: st };
    await jours(9, 12); assert.equal(acces().statut, 'verrouille', st);
    BASE.payments.p1.recouvrement = { status: 'regle' }; GC.payments[1].status = 'paid_out';
    await jours(13, 13); assert.equal(acces().statut, 'ouvert', st);
    delai(); BASE.payments.p1.recouvrement = { status: st }; await jours(0, 9); assert.equal(acces().statut, 'ouvert', st);
  }
});
test('rouvert par un admin : sa décision tient ; ancien accès forcé : la règle s\'applique', async function () {
  delai(); await jours(0, 8);
  await vrai.ouvrir({ id: 'l1', data: BASE.leads.l1 }, 'admin@exemple.com', true);
  acces().ouvertLe = a(8, '15:00'); await jours(9, 20);
  assert.equal(acces().statut, 'ouvert'); assert.equal((await vue())[1].carte.limite, undefined);
  delai(); acces().manuel = true; await jours(0, 8); assert.equal(acces().statut, 'verrouille');
  GC.payments[1].status = 'paid_out'; await jours(9, 9); assert.equal(acces().statut, 'ouvert'); assert.equal(acces().manuel, true);
});
test('deux échéances : la plus ancienne ferme ; réglée, la suivante a ses 7 jours', async function () {
  delai(); GC.payments[2] = pm('PM3', -1, 'failed'); await jours(0, 8);
  assert.equal(acces().echeance, ID); assert.equal(BASE.paiements_carte[C.idDe('PM3')], undefined);
  GC.payments[1].status = 'paid_out'; await jours(9, 16); assert.equal(acces().statut, 'ouvert');
  await jours(17, 17); assert.equal(acces().echeance, C.idDe('PM3'));
});
test('paiement abandonné après l\'annulation du nouvel essai : toujours suivi', async function () {
  delai(); GC.payments[1].status = 'pending_submission'; await A.ouvrir(EMAILS, ID);
  assert.equal(GC.payments[1].status, 'cancelled');
  carte().lien.expireLe = 1; await A.passage(); assert.equal(carte().etat, 'abandonne');
  await jours(1, 9); assert.equal(acces().statut, 'verrouille');
});
test('Academy ou GoCardless muet : rien ne change, puis repris le lendemain', async function () {
  delai(); await jours(0, 7); pontKo = true; const b = await jours(8, 8);
  assert.equal(b.erreurs, 1); assert.equal(acces().statut, 'ouvert');
  pontKo = false; await jours(9, 9); assert.equal(acces().statut, 'verrouille');
  pontKo = true; GC.payments[1].status = 'paid_out'; await jours(10, 10); assert.equal(acces().statut, 'verrouille');
  pontKo = false; await jours(10, 10); assert.equal(acces().statut, 'ouvert');
});
test('déjà fermé pour le premier prélèvement, avant 9 h, ou deux passages le même jour', async function () {
  delai(); BASE.leads.l1.accesPaiement = { statut: 'verrouille', depuis: 1 }; await jours(0, 9);
  assert.equal(acces().motif, undefined); assert.deepEqual(pont, []);
  delai(); await P.passage({ maintenant: a(0, '05:05'), alerter: null }); assert.equal(BASE.paiements_carte, undefined);
  await jours(0, 0); assert.equal((await P.passage({ maintenant: a(0, '12:15'), alerter: null })).suivis, 0);
});
test('admin : la règle exige le paiement par carte allumé', async function () {
  depart(); const f = require('../api/paiement-carte-admin.js'), post = function (b) { return route(f, { method: 'POST', body: b }); };
  BASE._config.paiement_carte.actif = false;
  assert.equal((await post({ action: 'fermeture', actif: true })).code, 400);
  BASE._config.paiement_carte.actif = true;
  assert.equal((await post({ action: 'fermeture', actif: true })).corps.reglages.fermeture, true);
  assert.equal((await post({ action: 'fermeture', actif: false })).corps.reglages.fermeture, false);
  assert.ok(Object.values(BASE.audit_log).some(function (x) { return x.action === 'fermeture_allumee'; }));
});
/* ── E-mail à l'élève ── */
const E = require('../api/_paiementCarteEmail');
const { jourOuvre } = require('../relances-core.js');
let J = 0; while (!jourOuvre(jour(J))) J++;
let cloches2 = [];
function prevenir() {
  depart(); courrier = []; gmailKo = null; pontKo = false; cloches2 = [];
  espace = function (b) { return b.email === EMAILS[0] ? { page: '/parcours#paiements', adresses: EMAILS } : { page: '', adresses: [] }; };
  BASE._config.paiement_carte.emailEleve = true; BASE._config.paiement_carte.emailDepuis = jour(-6);
  BASE.leads.l1.nom = 'Camille Essai';
}
const midi = function (j, h) { return E.passage({ maintenant: a(j == null ? J : j, h || '10:05'), alerter: async function (id, s, t) { cloches2.push(t); } }); };
test('e-mail : un seul par échéance, à l\'adresse du compte, sans montant', async function () {
  prevenir(); await midi(); await midi(); await midi(J, '11:05');
  assert.equal(courrier.length, 1);
  const m = courrier[0];
  assert.deepEqual([m.to, m.tokenAccount, m.fromName, m.subject], [EMAILS, 'contact', 'Adrien & Emily', 'Votre dernier prélèvement n’est pas passé']);
  assert.match(m.bodyText, /^Bonjour Camille,/); assert.match(m.bodyHtml, /https:\/\/academy\.adrienemily\.com\/parcours#paiements/);
  assert.doesNotMatch(m.bodyText + m.bodyHtml.replace(/<[^>]*>/g, ''), /€|\d/);
  assert.equal(carte().email.etat, 'envoye'); assert.equal(carte().leadId, 'l1'); assert.equal(carte().historique[0].quoi, 'email_envoye');
});
test('e-mail : deux passages en même temps, un seul envoi', async function () {
  prevenir(); await Promise.all([midi(), midi()]); assert.equal(courrier.length, 1);
});
test('e-mail : rien dans tous ces cas', async function () {
  const K = function () { return BASE._config.paiement_carte; };
  const cas = {
    'éteint': function () { K().emailEleve = false; }, 'module éteint': function () { K().actif = false; },
    'refus d\'avant l\'allumage': function () { K().emailDepuis = jour(-4); },
    'ancien refus ouvert par un admin': function () { K().emailDepuis = AUJ; K().depuis = AUJ; K().echeancesValidees = { [ID]: { par: 'x' } }; },
    'ne pas ouvrir': function () { K().echeancesFermees = { [ID]: { motif: 'pas_du' } }; }, 'à décider': function () { K().depuis = AUJ; },
    'mode test, autre élève': function () { K().modeTest = true; }, 'client de l\'EI': function () { BASE.invoice_clients.f1.billingScope = 'ei'; },
    'en recouvrement': function () { BASE.payments.p1.recouvrement = { status: 'transmis' }; }, 'perdu': function () { BASE.payments.p1.recouvrement = { status: 'abandonne' }; },
    'contesté': function () { GC.payments[1].status = 'charged_back'; }, 'nouvel essai programmé': function () { GC.payments[1].status = 'pending_submission'; },
    'pas de bouton dans son espace': function () { espace = function () { return { page: '', adresses: [] }; }; },
    'finances partagées avec un autre compte': function () { BASE.payments.p1.leadEmail = 'autre@exemple.com'; const e = espace; espace = function (b) { return (b.autres || []).length ? { page: '', adresses: [] } : e(b); }; },
    'Academy muette': function () { pontKo = true; },
  };
  for (const c of Object.keys(cas)) { prevenir(); cas[c](); await midi(); assert.equal(courrier.length, 0, c); assert.equal(BASE.paiements_carte, undefined, c); }
  prevenir(); await A.ouvrir(EMAILS, ID); await midi(); assert.equal(courrier.length, 0, 'il est déjà en train de payer');
});
test('e-mail : seulement en journée, une fois par heure, jamais dimanche ni férié', async function () {
  prevenir();
  for (const h of ['06:05', '19:05', '10:25']) await midi(J, h);
  let f = 0; while (jourOuvre(jour(f))) f++;
  await midi(f); assert.equal(courrier.length, 0); await midi(); assert.equal(courrier.length, 1);
});
test('e-mail : deux refus en attente, un seul message ; un refus suivant en a un autre', async function () {
  prevenir(); GC.payments[2] = pm('PM3', -1, 'failed'); await midi(); await midi(J, '11:05');
  assert.equal(courrier.length, 1); assert.equal(BASE.paiements_carte[C.idDe('PM3')].email.etat, 'envoye');
  prevenir(); await midi(); GC.payments[1].status = 'paid_out'; GC.payments[2] = pm('PM3', -1, 'failed'); await midi(J, '11:05');
  assert.equal(courrier.length, 2);
});
test('e-mail : refusé par Gmail, retenté 3 fois ; incertain, jamais renvoyé', async function () {
  prevenir(); gmailKo = Object.assign(new Error('Token refresh failed'), { status: 502 });
  for (const h of ['09:05', '10:05', '11:05', '12:05', '13:05']) await midi(J, h);
  assert.deepEqual([carte().email.etat, carte().email.essais, cloches2.length], ['echec', 3, 1]);
  prevenir(); gmailKo = Object.assign(new Error('x'), { status: 502 }); await midi(); gmailKo = null; await midi(J, '11:05');
  assert.equal(courrier.length, 1); assert.equal(carte().email.etat, 'envoye');
  for (const e of [new Error('réseau'), Object.assign(new Error('Gmail send failed (500): x'), { status: 502 })]) {
    prevenir(); gmailKo = e; await midi(); gmailKo = null; await midi(J, '11:05');
    assert.equal(courrier.length, 0); assert.equal(carte().email.etat, 'envoi'); assert.match(cloches2[0], /peut-être parti/);
  }
});
test('admin : e-mail allumé pour les refus à venir seulement, aperçu sans envoi', async function () {
  prevenir(); const f = require('../api/paiement-carte-admin.js'), post = function (b) { return route(f, { method: 'POST', body: b }); };
  const K = function () { return BASE._config.paiement_carte; };
  K().emailEleve = false; K().actif = false; assert.equal((await post({ action: 'email', actif: true })).code, 400);
  K().actif = true; let r = (await post({ action: 'email', actif: true })).corps;
  assert.deepEqual([r.reglages.emailEleve, r.reglages.emailDepuis], [true, AUJ]); assert.match(r.apercuEmail.texte, /^Bonjour Camille,/);
  K().emailDepuis = jour(-6); await post({ action: 'email', actif: true }); assert.equal(K().emailDepuis, jour(-6), 'déjà allumé : la date ne bouge pas');
  await midi(); r = (await post({ action: 'email', actif: false })).corps;
  assert.equal(r.reglages.emailEleve, false); assert.equal(r.suivis[0].email.etat, 'envoye'); assert.equal(courrier.length, 1);
  assert.equal((await route(f, { method: 'GET' })).corps.reglages.emailEleve, false);
});
test('cron : clé exigée', async function () {
  depart(); const f = require('../api/paiement-carte-cron.js');
  assert.equal((await route(f, {})).code, 401);
  assert.equal((await route(f, { headers: { authorization: 'Bearer cron' } })).corps.ok, true);
});
