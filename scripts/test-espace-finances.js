/* node --test scripts/test-espace-finances.js — finances servies à l'espace élève.
   Données fictives, aucune connexion. */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
process.env.ACADEMY_BRIDGE_KEY = 'cle-de-test';
process.env.GOCARDLESS_ACCESS_TOKEN = 'jeton-de-test';

let BASE = {}, GC = {}, gcPanne = false, appelsGc = [];
let ecritures = 0;
function val(d, f) { return d[f]; }
function requete(c, filtres) {
  const q = {
    where: function (f, o, v) { return requete(c, filtres.concat([[f, o, v]])); },
    select: function () { return q; }, limit: function () { return q; }, orderBy: function () { return q; },
    get: async function () {
      const t = BASE[c] || {};
      const docs = Object.keys(t).filter(function (id) {
        return filtres.every(function (x) { return x[1] === 'in' ? x[2].indexOf(val(t[id], x[0])) >= 0 : val(t[id], x[0]) === x[2]; });
      }).map(function (id) { return { id: id, data: function () { return t[id]; } }; });
      return { docs: docs, empty: !docs.length, size: docs.length, forEach: function (g) { docs.forEach(g); } };
    },
  };
  return q;
}
const interdit = function () { ecritures++; throw new Error('écriture interdite'); };
const db = { collection: function (c) {
  return Object.assign(requete(c, []), { add: interdit, doc: function (id) { return {
    get: async function () { const d = (BASE[c] || {})[id]; return { id: id, exists: !!d, data: function () { return d; } }; },
    collection: function (s) { return requete(c + '/' + id + '/' + s, []); },
    set: interdit, update: interdit, delete: interdit,
  }; } });
} };
const charge = Module._load;
Module._load = function (r) {
  return r === './_firebaseAdmin' ? { db: db, admin: { auth: function () { return {}; } } } : charge.apply(this, arguments);
};
global.fetch = async function (url) {
  appelsGc.push(url);
  if (gcPanne) throw new Error('panne');
  const u = new URL(url); const res = u.pathname.slice(1);
  const liste = (GC[res] || []).filter(function (x) { return x._cu === u.searchParams.get('customer'); });
  return { ok: true, status: 200, json: async function () { const o = { meta: { cursors: { after: null } } }; o[res] = liste; return o; } };
};
const route = require('../api/academy-espace.js');
const { prelevementsPourEleve, facturesPourEleve } = require('../api/_espaceFinances.js');

async function appel(body, cle) {
  const r = { h: {}, setHeader: function (k, v) { this.h[k] = v; }, status: function (c) { this.code = c; return this; },
    json: function (j) { this.corps = j; }, send: function (b) { this.corps = b; } };
  await route({ method: 'POST', headers: { 'x-bridge-key': cle === undefined ? 'cle-de-test' : cle }, body: body }, r);
  return r;
}
const AUJ = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
function jour(n) { const d = new Date(AUJ + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function pm(id, date, status, plus) { return Object.assign({ id: id, _cu: 'CU1', charge_date: date, status: status, amount: 120000, amount_refunded: 0, links: { mandate: 'MD1' } }, plus || {}); }

function depart() {
  gcPanne = false; appelsGc = []; ecritures = 0;
  BASE = {
    signature_requests: {
      k1: { status: 'signed', audience: 'equipe', leadId: 'l1', clientEmail: 'eleve@exemple.com', signers: [{ email: 'eleve@exemple.com' }], templateName: 'Business', signedAt: new Date('2026-10-01T10:00:00Z'), signedPdfBase64: Buffer.from('%PDF-contrat').toString('base64') },
      k2: { status: 'signed', audience: 'equipe', leadId: 'l2', clientEmail: 'autre@exemple.com', signers: [{ email: 'autre@exemple.com' }], signedPdfBase64: 'JVBERg==' },
      k3: { status: 'signed', audience: 'admin', clientEmail: 'eleve@exemple.com', signers: [{ email: 'eleve@exemple.com' }] },
    },
    leads: { l1: { email: 'eleve@exemple.com' }, l2: { email: 'autre@exemple.com' } },
    payments: {
      p1: { leadId: 'l1', leadEmail: 'eleve@exemple.com', contractRequestId: 'k1', gcCustomerId: 'CU1', gcMandateId: 'MD1' },
      p2: { leadId: 'l2', leadEmail: 'autre@exemple.com', contractRequestId: 'k2', gcCustomerId: 'CU2' },
    },
    invoice_clients: { f1: { gcCustomerId: 'CU1', email: 'compta@exemple.com' }, f2: { gcCustomerId: 'CU2', email: 'autre@exemple.com' } },
    invoices: {
      i1: { clientId: 'f1', gcPaymentId: 'PM1', status: 'paid', number: 'F2026-00001', issueDate: new Date('2026-10-05T10:00:00Z'), totalTtc: 1200, totalHt: 1000, pdfHash: 'x', notesInternal: 'SECRET' },
      i2: { clientId: 'f1', status: 'draft', totalTtc: 1200 },
      i9: { clientId: 'f2', status: 'paid', number: 'F2026-00009', issueDate: new Date('2026-10-05T10:00:00Z'), totalTtc: 900, pdfHash: 'y' },
    },
    'invoices/i1/pdf': { a: { index: 1, data: Buffer.from('%PDF-1').toString('base64') } },
    'invoices/i9/pdf': { a: { index: 1, data: Buffer.from('%PDF-9').toString('base64') } },
    _config: { billing: { eiCustomerIds: [] } },
  };
  GC = { payments: [pm('PM1', '2026-10-05', 'paid_out')], subscriptions: [], instalment_schedules: [] };
}
const EL = { action: 'finances', emails: ['eleve@exemple.com'] };

test('nominal : TTC, facture reliée, champs fermés, rien écrit', async function () {
  depart();
  const r = await appel(EL);
  assert.equal(r.code, 200);
  assert.deepEqual(r.corps.prelevements, [{ id: 'e1', date: '2026-10-05', montant: 1200, statut: 'paye', facture: 'F2026-00001', factureEnPreparation: false }]);
  assert.deepEqual(r.corps.factures, [{ id: 'i1', numero: 'F2026-00001', date: '2026-10-05', montant: 1200, pdf: true }]);
  assert.deepEqual(r.corps.contrats, [{ id: 'k1', nom: 'Business', date: '2026-10-01' }]);
  assert.deepEqual(r.corps.autresAdresses, ['compta@exemple.com']);
  assert.ok(!/SECRET|MD1|CU1|PM1/.test(JSON.stringify(r.corps)));
  assert.equal(ecritures, 0);
});
test('mauvaise clé, action inconnue', async function () {
  depart();
  assert.equal((await appel(EL, 'x')).code, 401);
  assert.equal((await appel({ action: 'x', emails: ['a@exemple.com'] })).code, 400);
});
test('inconnu, EI ou contradictoire : aucune finance', async function () {
  depart();
  const vide = await appel({ action: 'finances', emails: ['personne@exemple.com'] });
  assert.deepEqual([vide.corps.prelevements, vide.corps.factures, vide.corps.contrats], [[], [], []]);
  BASE.invoice_clients.f1.billingScope = 'ei';
  let r = await appel(EL);
  assert.equal(r.corps.etat, 'ei'); assert.equal(r.corps.factures.length + r.corps.prelevements.length, 0); assert.equal(r.corps.contrats.length, 1);
  depart(); BASE._config.billing.eiCustomerIds = ['CU1'];
  assert.equal((await appel(EL)).corps.etat, 'ei');
  depart(); BASE.payments.p2.gcCustomerId = 'CU1'; appelsGc = [];
  r = await appel(EL);
  assert.equal(r.corps.etat, 'douteux'); assert.equal(r.corps.factures.length + r.corps.prelevements.length, 0);
  assert.equal(appelsGc.length, 0);
  assert.equal((await appel({ action: 'facture_pdf', emails: EL.emails, id: 'i1' })).code, 404);
});
test('même client GoCardless sur deux fiches, sans paiement : douteux', async function () {
  depart(); BASE.payments = {}; BASE.signature_requests = {};
  BASE.invoice_clients = { f1: { gcCustomerId: 'CU1', email: 'eleve@exemple.com' }, f2: { gocardlessCustomerId: 'CU1', email: 'autre@exemple.com' } };
  assert.equal((await appel(EL)).corps.etat, 'douteux'); assert.equal(appelsGc.length, 0);
  delete BASE.invoice_clients.f2;
  assert.equal((await appel(EL)).corps.etat, 'relie_email');
});
test('prélèvement dont la facture est sur une autre fiche : douteux', async function () {
  depart(); BASE.payments.p1.paymentsHistory = [{ gcPaymentId: 'PMX' }];
  BASE.invoices.ix = { clientId: 'f2', gcPaymentId: 'PMX', status: 'paid', number: 'F2026-00050' };
  assert.equal((await appel(EL)).corps.etat, 'douteux');
});
test('GoCardless muet : les factures restent, l’échéancier le dit', async function () {
  depart(); gcPanne = true;
  const r = await appel(EL);
  assert.equal(r.code, 200); assert.equal(r.corps.echeancierIndisponible, true);
  assert.equal(r.corps.prelevements.length, 0); assert.equal(r.corps.factures.length, 1);
});
test('PDF : le sien oui ; celui d’un autre, un brouillon, un contrat interne non', async function () {
  depart();
  const f = await appel({ action: 'facture_pdf', emails: EL.emails, id: 'i1' });
  assert.equal(f.code, 200); assert.equal(f.h['Content-Type'], 'application/pdf'); assert.equal(String(f.corps), '%PDF-1');
  for (const id of ['i9', 'i2', 'absent', '', '../i1']) assert.equal((await appel({ action: 'facture_pdf', emails: EL.emails, id: id })).code, 404, id);
  const c = await appel({ action: 'contrat_pdf', emails: EL.emails, id: 'k1' });
  assert.equal(String(c.corps), '%PDF-contrat');
  for (const id of ['k2', 'k3', 'absent']) assert.equal((await appel({ action: 'contrat_pdf', emails: EL.emails, id: id })).code, 404, id);
});

function gc(p, s, e) { return { payments: p || [], subscriptions: s || [], instalment_schedules: e || [] }; }
function vue(l) { return l.map(function (x) { return [x.date, x.montant, x.statut]; }); }

test('statuts GoCardless', function () {
  const l = prelevementsPourEleve(gc([
    pm('a', '2026-01-01', 'confirmed'), pm('b', '2026-02-01', 'submitted'), pm('c', '2026-03-01', 'pending_submission'),
    pm('d', '2026-04-01', 'failed', { amount: 50000 }), pm('e', '2026-05-01', 'charged_back', { amount: 60000 }), pm('f', '2026-06-01', 'cancelled'),
    pm('g', '2026-07-01', 'paid_out', { amount_refunded: 120000 }), pm('h', '2026-08-01', 'paid_out', { amount_refunded: 20000 }),
  ]), [], [], '2026-12-22');
  assert.deepEqual(vue(l), [['2026-01-01', 1200, 'paye'], ['2026-02-01', 1200, 'en_cours'], ['2026-03-01', 1200, 'prevu'],
    ['2026-04-01', 500, 'non_abouti'], ['2026-05-01', 600, 'non_abouti'], ['2026-08-01', 1000, 'paye']]);
});
test('rejet rattrapé par un ponctuel : disparaît ; par la mensualité suivante : reste', function () {
  assert.deepEqual(vue(prelevementsPourEleve(gc([pm('a', '2026-01-01', 'failed'), pm('b', '2026-01-20', 'paid_out')]), [], [], '2026-12-22')), [['2026-01-20', 1200, 'paye']]);
  assert.equal(prelevementsPourEleve(gc([pm('a', '2026-01-01', 'failed'), pm('b', '2026-02-01', 'paid_out', { links: { subscription: 'SB1' } })]), [], [], '2026-12-22').length, 2);
  assert.equal(prelevementsPourEleve(gc([pm('a', '2026-01-01', 'failed'), pm('b', '2026-01-20', 'paid_out', { amount_refunded: 120000 })]), [], [], '2026-12-22')[0].statut, 'non_abouti');
  /* Un seul rattrapage ne couvre qu'une seule mensualité. */
  const sb = { links: { subscription: 'SB1' } };
  assert.equal(prelevementsPourEleve(gc([pm('a', '2026-01-01', 'failed', sb), pm('a2', '2026-02-01', 'failed', sb), pm('b', '2026-02-20', 'paid_out')]), [], [], '2026-12-22').length, 2);
  /* Relance elle-même rejetée : due une fois, pas deux. */
  assert.deepEqual(vue(prelevementsPourEleve(gc([pm('a', '2026-01-01', 'failed', sb), pm('r1', '2026-01-10', 'failed'), pm('r2', '2026-01-20', 'paid_out')]), [], [], '2026-12-22')), [['2026-01-20', 1200, 'paye']]);
  assert.deepEqual(vue(prelevementsPourEleve(gc([pm('a', '2026-01-01', 'failed', sb), pm('r1', '2026-01-10', 'failed')]), [], [], '2026-12-22')), [['2026-01-10', 1200, 'non_abouti']]);
  assert.equal(prelevementsPourEleve(gc([pm('a', '2026-01-01', 'failed'), pm('b', '2026-01-01', 'failed')]), [], [], '2026-12-22').length, 1);
});
test('rejet régularisé à quelques euros près : disparaît ; à un autre montant : reste', function () {
  const is = { amount: 47340, links: { instalment_schedule: 'IS1' } };
  const rejet = pm('a', '2025-10-22', 'failed', is);
  assert.deepEqual(vue(prelevementsPourEleve(gc([rejet, pm('b', '2026-01-15', 'paid_out', { amount: 47040 })]), [], [], '2026-12-22')), [['2026-01-15', 470.4, 'paye']]);
  assert.equal(prelevementsPourEleve(gc([rejet, pm('b', '2026-01-15', 'paid_out', { amount: 46000 })]), [], [], '2026-12-22').length, 2);
  /* À choisir, la relance exacte règle le rejet ; la voisine reste pour l'autre. */
  const l = prelevementsPourEleve(gc([pm('a1', '2025-10-22', 'failed', is), pm('a2', '2025-10-23', 'failed', Object.assign({}, is, { amount: 47040 })),
    pm('b1', '2026-01-10', 'paid_out', { amount: 47040 }), pm('b2', '2026-01-11', 'paid_out', { amount: 47340 })]), [], [], '2026-12-22');
  assert.deepEqual(vue(l).map(function (x) { return x[2]; }), ['paye', 'paye']);
});
/* Prélèvement d'un plan : créé le `cree`, rattaché à l'abonnement SB… ou à l'échéancier IS… */
function dePlan(id, plan, cree, date, status, plus) {
  const links = plan.indexOf('SB') === 0 ? { subscription: plan } : { instalment_schedule: plan };
  return pm(id, date, status, Object.assign({ created_at: cree + 'T07:00:00.000Z', links: links }, plus || {}));
}
function rejets(g, f) { return prelevementsPourEleve(g, f || [], [], '2026-12-22').filter(function (x) { return x.statut === 'non_abouti'; }).map(function (x) { return x.date; }); }
const arrete = [{ id: 'SB1', status: 'cancelled', created_at: '2026-06-29T15:00:00.000Z' }];
test('rejet repris dans un nouveau plan : disparaît', function () {
  const vieux = [dePlan('a', 'SB1', '2026-10-29', '2026-11-02', 'paid_out'), dePlan('b', 'SB1', '2026-11-27', '2026-12-01', 'charged_back')];
  const neuf = [dePlan('c', 'IS2', '2026-12-10', '2027-01-04', 'pending_submission')];
  assert.deepEqual(vue(prelevementsPourEleve(gc(vieux.concat(neuf), arrete), [], [], '2026-12-22')), [['2026-11-02', 1200, 'paye'], ['2027-01-04', 1200, 'prevu']]);
  /* Nouveau plan dont le premier prélèvement échoue aussi : une seule somme due. */
  assert.deepEqual(rejets(gc(vieux.concat([dePlan('c', 'IS2', '2026-12-10', '2026-12-14', 'failed'), dePlan('d', 'IS2', '2026-12-10', '2027-01-14', 'cancelled')]), arrete)), ['2026-12-14']);
  /* Échéancier que GoCardless n'a pas encore détaillé. */
  assert.deepEqual(rejets(gc(vieux, arrete, [{ id: 'IS2', status: 'pending', created_at: '2026-12-10T07:00:00.000Z' }])), []);
});
test('deux replanifications de suite, dont une abandonnée', function () {
  const l = [
    dePlan('a', 'IS1', '2026-01-21', '2026-07-21', 'paid_out'), dePlan('b', 'IS1', '2026-01-21', '2026-08-27', 'failed'), dePlan('c', 'IS1', '2026-01-21', '2026-09-21', 'cancelled'),
    dePlan('d', 'IS2', '2026-09-01', '2026-10-20', 'cancelled'),
    dePlan('e', 'IS3', '2026-09-01', '2026-09-25', 'failed'), dePlan('f', 'IS3', '2026-09-01', '2026-10-20', 'cancelled'),
  ];
  assert.deepEqual(rejets(gc(l.slice(0, 4))), ['2026-08-27'], 'plan abandonné : rien n’est repris');
  assert.deepEqual(rejets(gc(l.concat([dePlan('g', 'IS4', '2026-10-08', '2026-11-20', 'paid_out')]))), []);
});
test('rejet qui reste dû : ancien plan toujours en cours, ou aucun nouveau plan', function () {
  const b = dePlan('b', 'SB1', '2026-11-27', '2026-12-01', 'failed');
  const neuf = dePlan('c', 'IS2', '2026-12-10', '2027-01-04', 'pending_submission');
  assert.deepEqual(rejets(gc([b], arrete)), ['2026-12-01']);
  ['active', 'finished', 'paused'].forEach(function (s) { assert.deepEqual(rejets(gc([b, neuf], [{ id: 'SB1', status: s }])), ['2026-12-01'], s); });
  /* Échéancier mené à son terme, puis nouvel achat. */
  assert.deepEqual(rejets(gc([dePlan('b', 'IS1', '2026-01-01', '2026-03-01', 'failed'), dePlan('b2', 'IS1', '2026-01-01', '2026-04-01', 'paid_out'), neuf])), ['2026-03-01']);
  /* Plan créé AVANT l'échéance rejetée : il ne la reprend pas. */
  assert.deepEqual(rejets(gc([b, dePlan('c', 'IS2', '2026-11-28', '2027-01-04', 'pending_submission')], arrete)), ['2026-12-01']);
});
test('nouveau plan créé quand le dernier prélèvement de l’ancien était déjà parti : le total convenu tranche', function () {
  const p = [{ gcSubscriptionId: 'SB1', totalAmount: 7200 }];
  function cas(mois, statut, docs) {
    const l = [dePlan('a', 'SB1', '2026-10-21', '2026-10-23', 'paid_out'), dePlan('b', 'SB1', '2026-11-19', '2026-11-23', 'paid_out'),
      dePlan('c', 'SB1', '2026-12-20', '2026-12-23', statut)];
    for (let k = 1; k <= mois; k++) l.push(dePlan('n' + k, 'IS2', '2026-12-21', '2027-0' + k + '-25', 'pending_submission'));
    return prelevementsPourEleve(gc(l, arrete), [], docs, '2026-12-28');
  }
  function somme(l) { return l.reduce(function (t, x) { return t + x.montant; }, 0); }
  ['failed', 'charged_back'].forEach(function (s) {
    assert.equal(somme(cas(4, s, p)), 7200, 'le nouveau plan porte déjà cette mensualité');
    assert.equal(cas(3, s, p).filter(function (x) { return x.statut === 'non_abouti'; }).length, 1, 'elle manque au total : elle reste due');
    assert.equal(cas(4, s, []).filter(function (x) { return x.statut === 'non_abouti'; }).length, 1, 'total inconnu : rien n’est caché');
  });
  assert.equal(cas(4, 'submitted', p)[2].statut, 'en_cours', 'parti à la banque : toujours affiché');
});
test('rejet d’un plan arrêté mais réglé par virement : reste affiché payé', function () {
  const f = [{ id: 'i', gcPaymentId: 'b', status: 'paid', number: 'F1', _rejetGc: { etat: 'actif' } }];
  const l = prelevementsPourEleve(gc([dePlan('b', 'SB1', '2026-11-27', '2026-12-01', 'failed'), dePlan('c', 'IS2', '2026-12-10', '2027-01-04', 'pending_submission')], arrete), f, [], '2026-12-22');
  assert.deepEqual(vue(l), [['2026-12-01', 1200, 'paye'], ['2027-01-04', 1200, 'prevu']]);
});
test('rejet réglé autrement : la facture impayée marquée payée fait foi', function () {
  const f = [{ id: 'i', gcPaymentId: 'a', status: 'paid', number: 'F1', _rejetGc: { etat: 'actif' } }];
  assert.equal(prelevementsPourEleve(gc([pm('a', '2026-01-01', 'failed')]), f, [], '2026-12-22')[0].statut, 'paye');
  delete f[0]._rejetGc;
  assert.equal(prelevementsPourEleve(gc([pm('a', '2026-01-01', 'charged_back')]), f, [], '2026-12-22')[0].statut, 'non_abouti');
});
test('« Facture en préparation » : 45 jours, puis rien', function () {
  function prep(n, inv) { return prelevementsPourEleve(gc([pm('a', jour(-n), 'paid_out')]), inv || [], [], AUJ)[0]; }
  assert.equal(prep(45).factureEnPreparation, true); assert.equal(prep(46).factureEnPreparation, false);
  assert.equal(prep(3, [{ gcPaymentId: 'a', status: 'draft' }]).facture, '');
  assert.equal(prelevementsPourEleve(gc([pm('a', jour(3), 'pending_submission')]), [], [], AUJ)[0].factureEnPreparation, false);
});
test('ancien abonnement : à venir ajouté sans doublon, complété au-delà de 10', function () {
  const up = []; for (let k = 1; k <= 10; k++) up.push({ charge_date: '2027-' + String(k).padStart(2, '0') + '-10', amount: 120000 });
  const sb = { id: 'SB1', status: 'active', interval_unit: 'monthly', interval: 1, upcoming_payments: up };
  const deja = [pm('a', '2026-12-10', 'paid_out', { links: { subscription: 'SB1' } }), pm('b', '2027-01-10', 'pending_submission', { links: { subscription: 'SB1' } })];
  const l = prelevementsPourEleve(gc(deja, [sb]), [], [{ gcSubscriptionId: 'SB1', installmentsCount: 12 }], '2026-12-22');
  assert.equal(l.length, 12); assert.equal(l[11].date, '2027-11-10');
  sb.status = 'cancelled';
  assert.equal(prelevementsPourEleve(gc(deja, [sb]), [], [], '2026-12-22').length, 2);
});
test('échéancier à peine créé : les échéances de Team, puis celles de GoCardless', function () {
  const p = [{ gcInstalmentScheduleId: 'IS1', gcScheduleStatus: 'pending', echeances: [{ n: 1, date: '2027-01-10', amount: 600 }, { n: 2, date: '2027-02-10', amount: 1320 }] }];
  assert.deepEqual(vue(prelevementsPourEleve(gc([], [], [{ id: 'IS1', status: 'pending' }]), [], p, '2026-12-22')), [['2027-01-10', 600, 'prevu'], ['2027-02-10', 1320, 'prevu']]);
  const crees = [pm('a', '2027-01-11', 'pending_submission', { amount: 60000, links: { instalment_schedule: 'IS1' } }), pm('b', '2027-02-10', 'pending_submission', { amount: 132000, links: { instalment_schedule: 'IS1' } })];
  assert.equal(prelevementsPourEleve(gc(crees, [], [{ id: 'IS1', status: 'active' }]), [], p, '2026-12-22').length, 2);
  assert.equal(prelevementsPourEleve(gc([], [], [{ id: 'IS1', status: 'cancelled' }]), [], p, '2026-12-22').length, 0);
});
test('factures : seulement émises, la plus récente d’abord', function () {
  const d = function (s) { return new Date(s); };
  const l = facturesPourEleve([
    { id: 'a', status: 'validated', number: 'F1', issueDate: d('2026-01-31T23:30:00Z'), totalTtc: 10 },
    { id: 'b', status: 'sent', number: 'F2', issueDate: d('2026-03-01T10:00:00Z'), totalTtc: 20, pdfHash: 'x' },
    { id: 'c', status: 'draft' }, { id: 'e', status: 'cancelled', number: 'F3' }, { id: 'f', status: 'paid', number: 'F4', _archived: true },
  ]);
  assert.deepEqual(l.map(function (x) { return [x.id, x.date, x.pdf]; }), [['b', '2026-03-01', true], ['a', '2026-02-01', false]]);
});
