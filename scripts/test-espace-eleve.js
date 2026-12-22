/* node --test scripts/test-espace-eleve.js — règle de rapprochement de l'espace élève. */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { indexer, rapprocher, croiser } = require('../api/_espaceEleve');

function base(plus) {
  return Object.assign({
    contrats: [{ id: 'k1', status: 'signed', audience: 'equipe', leadId: 'l1', clientEmail: 'lead@exemple.com', signers: [{ email: 'Eleve@exemple.com' }] }],
    leads: [{ id: 'l1', email: 'lead@exemple.com' }],
    paiements: [{ id: 'p1', leadId: 'l1', leadEmail: 'lead@exemple.com', contractRequestId: 'k1', gcCustomerId: 'CU1', paymentsHistory: [{ gcPaymentId: 'PM1' }] }],
    fiches: [{ id: 'f1', gcCustomerId: 'CU1', email: 'compta@exemple.com' }],
    factures: [{ id: 'i1', clientId: 'f1', gcPaymentId: 'PM1', status: 'paid' }],
  }, plus || {});
}
function r(t, e) { return rapprocher([].concat(e), indexer(t)); }

test('contrat → paiement → client → facture', function () {
  const x = r(base(), 'eleve@exemple.com');
  assert.equal(x.etat, 'relie'); assert.deepEqual(x.factures.map(function (i) { return i.id; }), ['i1']);
});
test('ancien paiement sans contrat noté : par la fiche lead', function () {
  const t = base(); delete t.paiements[0].contractRequestId;
  assert.equal(r(t, 'eleve@exemple.com').etat, 'relie');
});
test('adresse changée : reliée par l’ancienne', function () {
  assert.equal(r(base(), 'neuve@exemple.com').etat, 'introuvable');
  assert.equal(r(base(), ['neuve@exemple.com', 'eleve@exemple.com']).etat, 'relie');
});
test('contrat réservé aux admins : ne relie jamais', function () {
  const t = base(); t.contrats[0].audience = 'admin';
  assert.equal(r(t, 'eleve@exemple.com').etat, 'introuvable');
});
test('contrat annulé : ne relie pas', function () {
  const t = base(); t.contrats[0].status = 'cancelled';
  assert.equal(r(t, 'eleve@exemple.com').etat, 'introuvable');
});
test('deux signataires sur la fiche, paiement sans contrat : douteux', function () {
  const t = base(); delete t.paiements[0].contractRequestId;
  t.contrats.push({ id: 'k2', status: 'signed', leadId: 'l1', signers: [{ email: 'associe@exemple.com' }] });
  const x = r(t, 'eleve@exemple.com');
  assert.equal(x.etat, 'douteux'); assert.equal(x.factures.length, 0);
});
test('paiement au contrat d’une autre personne : douteux, rien pris', function () {
  const x = r(base(), 'lead@exemple.com');
  assert.equal(x.etat, 'douteux'); assert.equal(x.paiements.length, 0);
});
test('sans contrat, même adresse : compté à part', function () {
  const t = base({ contrats: [] }); delete t.paiements[0].contractRequestId;
  assert.equal(r(t, 'lead@exemple.com').etat, 'relie_email');
});
test('client GoCardless payant aussi pour un autre : douteux', function () {
  const t = base(); t.paiements.push({ id: 'p2', leadId: 'l9', gcCustomerId: 'CU1' });
  assert.deepEqual(r(t, 'eleve@exemple.com').raisons, ['client_gocardless_partage']);
});
test('facture d’un prélèvement rangée sur une autre fiche : douteux', function () {
  const t = base(); t.factures[0].clientId = 'f9';
  assert.deepEqual(r(t, 'eleve@exemple.com').raisons, ['facture_sur_autre_fiche']);
});
test('client EI sans paiement : ei', function () {
  const t = { fiches: [{ id: 'f1', email: 'ei@exemple.com', billingScope: 'ei' }] };
  assert.equal(r(t, 'ei@exemple.com').etat, 'ei');
});
test('client EI reconnu par la liste de la configuration', function () {
  assert.equal(r(base({ eiCustomerIds: ['CU1'] }), 'eleve@exemple.com').etat, 'ei');
});
test('deux fiches à la même adresse, aucun payeur : douteux', function () {
  const t = { fiches: [{ id: 'a', email: 'x@exemple.com' }, { id: 'b', email: 'x@exemple.com' }] };
  assert.equal(r(t, 'x@exemple.com').etat, 'douteux');
});
test('fiche fusionnée ignorée ; aucune adresse : introuvable', function () {
  assert.equal(r({ leads: [{ id: 'l', email: 'x@exemple.com', _merged: true }] }, 'x@exemple.com').etat, 'introuvable');
  assert.equal(r(base(), ['', null]).etat, 'introuvable');
});
test('fiche portant l’adresse d’un autre élève : seul cet autre est douteux', function () {
  const t = base(); t.fiches[0].email = 'bis@exemple.com';
  const ix = indexer(t);
  const l = croiser([rapprocher(['eleve@exemple.com'], ix), rapprocher(['bis@exemple.com'], ix)]);
  assert.deepEqual(l.map(function (x) { return x.etat; }), ['relie', 'douteux']);
});
test('deux élèves sur la même fiche : douteux pour les deux', function () {
  const t = base();
  t.contrats.push({ id: 'k2', status: 'signed', leadId: 'l2', signers: [{ email: 'bis@exemple.com' }] });
  t.paiements.push({ id: 'p2', leadId: 'l2', contractRequestId: 'k2', gcCustomerId: 'CU2' });
  t.fiches[0].gocardlessCustomerId = 'CU2';
  const ix = indexer(t);
  const l = croiser([rapprocher(['eleve@exemple.com'], ix), rapprocher(['bis@exemple.com'], ix)]);
  assert.deepEqual(l.map(function (x) { return x.etat; }), ['douteux', 'douteux']);
});
test('empreintes : même résultat qu’en clair', function () {
  const h = function (e) { return 'h' + Buffer.from(e).toString('hex'); };
  assert.equal(rapprocher([h('eleve@exemple.com')], indexer(base(), h)).etat, 'relie');
});
