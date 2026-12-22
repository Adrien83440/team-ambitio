/* node --test scripts/test-academy-espace.js — séances servies à l'espace élève. */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
process.env.ACADEMY_BRIDGE_KEY = 'cle-de-test';

let CLIENTS = {};
const db = { collection: function (c) { return { where: function (f, o, v) {
  const q = { limit: function () { return q; }, get: async function () {
    const docs = Object.keys(c === 'clients' ? CLIENTS : {}).filter(function (id) { return CLIENTS[id][f] === v; })
      .map(function (id) { return { id: id, data: function () { return CLIENTS[id]; } }; });
    return { docs: docs, empty: !docs.length, forEach: function (g) { docs.forEach(g); } };
  } };
  return q; } }; } };
const charge = Module._load;
Module._load = function (r) { return r === './_firebaseAdmin' ? { db: db } : charge.apply(this, arguments); };
const route = require('../api/academy-espace.js');
const { seancesPourEleve } = route.__test;

async function appel(body, cle) {
  const r = { setHeader: function () {}, status: function (c) { this.code = c; return this; }, json: function (j) { this.corps = j; } };
  await route({ method: 'POST', headers: { 'x-bridge-key': cle === undefined ? 'cle-de-test' : cle }, body: body }, r);
  return r;
}
const S = { numero: 1, date: '2026-09-02', statut: 'fait', coach: 'Coach A', visioUrl: 'https://drive.google.com/v1', notes: 'SECRET', resume: 'pas encore partagé' };

test('champs fermés : ni notes ni synthèse', function () {
  const l = seancesPourEleve({ years: [{ label: 'Année 1', sessions: [S] }] }, '2026-12-22');
  assert.deepEqual(l, [{ id: 'alteor-Année1-1', numero: 1, annee: 'Année 1', date: '2026-09-02', coach: 'Coach A', statut: 'tenue', lienReplay: 'https://drive.google.com/v1' }]);
});
test('planifiée passée écartée, à venir gardée sans vidéo, non honorée gardée', function () {
  const l = seancesPourEleve({ sessions: [
    Object.assign({}, S, { numero: 2, date: '2026-10-01', statut: 'planifie' }),
    Object.assign({}, S, { numero: 3, date: '2027-01-05', statut: 'planifie' }),
    Object.assign({}, S, { numero: 4, date: '2026-11-01', statut: 'consommee' }),
  ] }, '2026-12-22');
  assert.deepEqual(l.map(function (x) { return [x.id, x.statut, x.lienReplay]; }), [['alteor-4', 'non_honoree', ''], ['alteor-3', '', '']]);
});
test('lien dangereux ou date illisible écartés', function () {
  const l = seancesPourEleve({ sessions: [Object.assign({}, S, { visioUrl: 'javascript:alert(1)' }), Object.assign({}, S, { numero: 5, date: '02/09/2026' })] }, '2026-12-22');
  assert.equal(l.length, 1); assert.equal(l[0].lienReplay, '');
});
test('mauvaise clé : 401', async function () { assert.equal((await appel({ action: 'seances', emails: ['a@exemple.com'] }, 'x')).code, 401); });
test('ancienne adresse reconnue', async function () {
  CLIENTS = { c1: { email: 'vieux@exemple.com', sessions: [S] } };
  const r = await appel({ action: 'seances', emails: ['Neuf@exemple.com', 'vieux@exemple.com'] });
  assert.equal(r.corps.found, true); assert.equal(r.corps.seances.length, 1);
});
test('deux fiches : doute, aucune séance', async function () {
  CLIENTS = { c1: { email: 'a@exemple.com', sessions: [S] }, c2: { email: 'a@exemple.com', sessions: [S] } };
  assert.deepEqual((await appel({ action: 'seances', emails: ['a@exemple.com'] })).corps, { ok: true, found: false, doute: true });
});
test('aucune fiche', async function () {
  CLIENTS = {};
  assert.deepEqual((await appel({ action: 'seances', emails: ['a@exemple.com'] })).corps, { ok: true, found: false });
});
