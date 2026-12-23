// ============================================================================
// api/qonto-oauth.js — AUTORISER TEAM À CRÉER DES LIENS DE PAIEMENT QONTO
// (23/12/2026)
// ----------------------------------------------------------------------------
//   POST (admin)            → { url } : la page d'autorisation de Qonto,
//        verrouillée sur l'organisation déjà reliée aux factures.
//   GET  ?code=&state=      retour de Qonto. `state` : à usage unique, 10 min.
// Un compte dont le titulaire n'est pas AMBITIO CORP est refusé et rien n'est
// enregistré. Voir api/_qontoLiens.js.
// ============================================================================
'use strict';

const crypto = require('crypto');
const { db } = require('./_firebaseAdmin');
const { requireAdmin } = require('./_verifyFirebaseAuth');
const Q = require('./_qontoLiens');
const { qontoFetch } = require('./_qonto-client');

const PAGE = '/admin-paiement-carte.html';
function empreinte(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function retour(res, etat) { res.writeHead(302, { Location: PAGE + '?qonto=' + etat }); res.end(); }

module.exports = async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'POST') {
    const auth = await requireAdmin(req, res);
    if (!auth) return;
    try {
      Q.controlerEnvironnement();
      let organisationId = '';
      if (!Q.bacASable()) {
        const o = await qontoFetch('GET', '/v2/organization');
        const org = (o && o.organization) || {};
        if (!Q.estTitulaire(org.legal_name || org.name)) throw Q.erreur('mauvais_titulaire', 'La clé Qonto de Team n\'est pas celle d\'AMBITIO CORP.');
        organisationId = org.id || '';
      }
      const state = crypto.randomBytes(24).toString('hex');
      await Q.ref().set({ demande: { empreinte: empreinte(state), expireLe: Date.now() + 600000, par: auth.email || auth.uid } }, { merge: true });
      res.status(200).json({ ok: true, url: Q.urlAutorisation(state, organisationId) });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
    return;
  }
  if (req.method !== 'GET') { res.status(405).json({ ok: false, error: 'GET ou POST' }); return; }

  const q = req.query || {};
  try {
    const demande = await db.runTransaction(async function (t) {
      const s = await t.get(Q.ref());
      const d = (s.exists && (s.data() || {}).demande) || null;
      if (!d || !q.state || d.empreinte !== empreinte(q.state) || Number(d.expireLe) < Date.now()) return null;
      t.update(Q.ref(), { demande: null });
      return d;
    });
    if (!demande) { retour(res, 'lien_expire'); return; }
    if (!q.code) { retour(res, 'refuse'); return; }
    const j = await Q.demanderJetons({ grant_type: 'authorization_code', code: String(q.code), redirect_uri: Q.urlRetour() });
    let titulaire = '';
    try { titulaire = (await Q.verifierTitulaire(j.access_token)).titulaire; }
    /* Bon titulaire, liens pas encore activés : on garde l'autorisation, aucun
       lien ne peut être créé avant l'activation. */
    catch (e) { if (e.code !== 'liens_inactifs') throw e; titulaire = e.titulaire; }
    await Q.ref().set(Object.assign(Q.champsJetons(j), { titulaire: titulaire, connecteLe: Date.now(), connectePar: demande.par, webhookId: null }), { merge: true });
    try {
      const id = await Q.abonnerWebhook(new URL('/api/qonto-webhook', Q.urlRetour()).toString());
      await Q.ref().update({ webhookId: id });
    } catch (e) { console.warn('[qonto-oauth] webhook', e && e.message); /* le passage régulier confirme quand même */ }
    retour(res, 'ok');
  } catch (e) {
    console.error('[qonto-oauth]', e && e.code, e && e.message);
    retour(res, e && (e.code === 'mauvais_titulaire' || e.code === 'mauvais_compte') ? e.code : 'erreur');
  }
};
