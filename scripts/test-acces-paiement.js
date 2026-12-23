/* node --test scripts/test-acces-paiement.js — l'Academy fermée aux seuls impayés. */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../demarrage-core.js');
const J = '2026-12-23';
const signe = [{ status: 'signed' }];
const ancien = { status: 'cancelled', paidCount: 2, paidAmount: 2400, gcSubscriptionId: 'SB1', createdAt: '2026-10-21' };
const nouveau = { status: 'active', paidCount: 0, startDate: '2027-01-25', gcInstalmentScheduleId: 'IS1', createdAt: '2026-12-21' };

test('échéancier refait après deux encaissements : payé', function () {
  assert.equal(C.clientPaye([ancien, nouveau], J), true);
  assert.equal(C.conditions(signe, [ancien, nouveau], J).ok, true);
  assert.equal(C.premierRejet([ancien, nouveau]), false);
});
test('jamais encaissé, prélèvement dans un mois : pas payé', function () {
  assert.equal(C.clientPaye([nouveau], J), false);
});
test('mandat seul : pas payé', function () {
  assert.equal(C.clientPaye([{ status: 'mandate_active' }], J), false);
});
test('premier prélèvement déclenché : payé', function () {
  assert.equal(C.clientPaye([{ status: 'active', startDate: '2026-12-26' }], J), true);
});
test('premier prélèvement rejeté : signalé comme rejet', function () {
  assert.equal(C.premierRejet([{ status: 'active', gcPaymentId: 'PM1', lastPaymentFailure: { at: 1 }, startDate: '2026-12-20' }]), true);
});
test('aucun paiement : pas payé', function () {
  assert.equal(C.clientPaye([], J), false);
});
