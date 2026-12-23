// ============================================================================
// api/_qontoLiens.js — LIENS DE PAIEMENT QONTO (23/12/2026, exclu du routing)
// ----------------------------------------------------------------------------
// Le seul fichier qui connaît le prestataire de carte : en changer = refaire
// les fonctions exportées ici, rien d'autre.
//
// La clé API des factures (api/_qonto-client.js) n'ouvre PAS les liens de
// paiement : il faut une autorisation OAuth donnée une fois par Adrien dans
// Qonto (admin-paiement-carte.html → api/qonto-oauth.js). Accès 1 h, renouvelé
// tout seul ; le jeton de renouvellement change à chaque usage (90 jours).
//
// TITULAIRE : tout doit arriver sur le Qonto de la SAS AMBITIO CORP, jamais sur
// celui de l'EI (consigne d'Adrien, 23/12/2026). Contrôlé à la connexion ET
// avant chaque lien : raison sociale + IBAN de _config/qonto.
//
// Variables Vercel : QONTO_OAUTH_CLIENT_ID, QONTO_OAUTH_CLIENT_SECRET,
//   QONTO_OAUTH_ENV ('production' ; sinon bac à sable), PAIEMENT_CARTE_CLE
//   (chiffre les jetons et sert à signer les confirmations),
//   QONTO_STAGING_TOKEN (bac à sable).
// Jetons chiffrés dans paiement_carte_secrets/qonto (Admin SDK seul ; jamais
// dans _config, dont certaines pages lisent des documents).
// ============================================================================
'use strict';

const crypto = require('crypto');
const { db } = require('./_firebaseAdmin');
const { describeQontoError } = require('./_qonto-client');

const TITULAIRE = 'AMBITIO CORP';
const SCOPES = 'offline_access organization.read payment_link.read payment_link.write webhook';
const DELAI_MS = 12000;

function env(n) { return String(process.env[n] || '').trim(); }
function bacASable() { return env('QONTO_OAUTH_ENV').toLowerCase() !== 'production'; }
function hoteApi() { return bacASable() ? 'https://thirdparty-sandbox.staging.qonto.co' : 'https://thirdparty.qonto.com'; }
function hoteOauth() { return bacASable() ? 'https://oauth-sandbox.staging.qonto.co' : 'https://oauth.qonto.com'; }
function manquantes() {
  const l = ['QONTO_OAUTH_CLIENT_ID', 'QONTO_OAUTH_CLIENT_SECRET', 'PAIEMENT_CARTE_CLE'];
  if (bacASable()) l.push('QONTO_STAGING_TOKEN');
  return l.filter(function (n) { return !env(n); });
}
function erreur(code, message) { const e = new Error(message || code); e.code = code; return e; }
/* Un faux paiement du bac à sable ne doit jamais solder une vraie échéance. */
function controlerEnvironnement() {
  if (manquantes().length) throw erreur('qonto_non_configure', 'Variables manquantes : ' + manquantes().join(', '));
  if (bacASable() !== (process.env.GOCARDLESS_ENVIRONMENT === 'sandbox')) {
    throw erreur('environnements_differents', 'Qonto et GoCardless ne sont pas dans le même environnement (essai / réel).');
  }
}

/* ── Chiffrement ── */
function cle(usage) { return crypto.createHmac('sha256', env('PAIEMENT_CARTE_CLE')).update(usage).digest(); }
function chiffrer(t) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', cle('jetons'), iv);
  const x = Buffer.concat([c.update(String(t), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), x].map(function (b) { return b.toString('base64'); }).join('.');
}
function dechiffrer(t) {
  const p = String(t || '').split('.').map(function (b) { return Buffer.from(b, 'base64'); });
  if (p.length !== 3) throw erreur('jeton_illisible');
  const d = crypto.createDecipheriv('aes-256-gcm', cle('jetons'), p[0]);
  d.setAuthTag(p[1]);
  return Buffer.concat([d.update(p[2]), d.final()]).toString('utf8');
}
function secretWebhook() { return cle('webhook').toString('hex'); }

/* ── Autorisation ── */
function ref() { return db.collection('paiement_carte_secrets').doc('qonto'); }
function urlRetour() { return env('QONTO_OAUTH_REDIRECT') || 'https://team.alteore.com/api/qonto-oauth'; }
function urlAutorisation(state, organisationId) {
  const q = new URLSearchParams({ client_id: env('QONTO_OAUTH_CLIENT_ID'), redirect_uri: urlRetour(), scope: SCOPES, response_type: 'code', state: state });
  if (organisationId) q.set('organization_id', organisationId);
  return hoteOauth() + '/oauth2/auth?' + q.toString();
}
async function demanderJetons(champs) {
  const h = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  if (bacASable()) h['X-Qonto-Staging-Token'] = env('QONTO_STAGING_TOKEN');
  const r = await fetch(hoteOauth() + '/oauth2/token', {
    method: 'POST', headers: h, signal: AbortSignal.timeout(DELAI_MS),
    body: new URLSearchParams(Object.assign({ client_id: env('QONTO_OAUTH_CLIENT_ID'), client_secret: env('QONTO_OAUTH_CLIENT_SECRET') }, champs)).toString(),
  });
  const j = await r.json().catch(function () { return {}; });
  if (!r.ok || !j.access_token) throw erreur('autorisation_refusee', 'Qonto a refusé l\'autorisation (' + r.status + (j.error ? ', ' + String(j.error).slice(0, 60) : '') + ')');
  return j;
}
function champsJetons(j) {
  const o = { acces: chiffrer(j.access_token), expireLe: Date.now() + (Number(j.expires_in) || 3600) * 1000, renouveleLe: Date.now(), verrou: 0, erreur: null };
  if (j.refresh_token) o.renouvellement = chiffrer(j.refresh_token);
  return o;
}

/* Le jeton de renouvellement ne sert qu'une fois : un seul appel le consomme,
   les autres attendent le résultat. */
async function jeton() {
  for (let essai = 0; essai < 12; essai++) {
    const pris = await db.runTransaction(async function (t) {
      const s = await t.get(ref());
      const d = s.exists ? (s.data() || {}) : {};
      if (!d.renouvellement && !d.acces) throw erreur('qonto_non_connecte', 'Qonto n\'est pas encore autorisé.');
      if (d.acces && Number(d.expireLe) - 120000 > Date.now()) return { acces: d.acces };
      if (Number(d.verrou) > Date.now()) return { attendre: true };
      if (!d.renouvellement) throw erreur('qonto_non_connecte', 'L\'autorisation Qonto a expiré.');
      t.update(ref(), { verrou: Date.now() + 20000 });
      return { renouvellement: d.renouvellement };
    });
    if (pris.acces) return dechiffrer(pris.acces);
    if (pris.renouvellement) {
      try {
        const j = await demanderJetons({ grant_type: 'refresh_token', refresh_token: dechiffrer(pris.renouvellement) });
        await ref().update(champsJetons(j));
        return j.access_token;
      } catch (e) {
        await ref().update({ verrou: 0, erreur: { le: Date.now(), message: String(e.message).slice(0, 200) } }).catch(function () {});
        throw e;
      }
    }
    await new Promise(function (ok) { setTimeout(ok, 500); });
  }
  throw erreur('qonto_occupe', 'Renouvellement de l\'autorisation Qonto en cours.');
}

async function appel(methode, chemin, corps, acces) {
  const h = { Authorization: 'Bearer ' + (acces || await jeton()), Accept: 'application/json' };
  if (bacASable()) h['X-Qonto-Staging-Token'] = env('QONTO_STAGING_TOKEN');
  if (corps) h['Content-Type'] = 'application/json';
  const r = await fetch(hoteApi() + chemin, { method: methode, headers: h, body: corps ? JSON.stringify(corps) : undefined, signal: AbortSignal.timeout(DELAI_MS) });
  const j = await r.json().catch(function () { return {}; });
  if (!r.ok) {
    const e = erreur('qonto_' + r.status, describeQontoError(j, r.status));
    e.status = r.status;
    throw e;
  }
  return j;
}

/* ── Titulaire ── */
function normIban(v) { return String(v || '').replace(/\s+/g, '').toUpperCase(); }
function estTitulaire(nom) {
  const n = String(nom || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()
    .replace(/^(SAS|SARL) /, '').replace(/ (SAS|SARL)$/, '');
  return n === TITULAIRE;
}
/* Lève si l'argent n'arriverait pas sur le compte attendu de la SAS. */
async function verifierTitulaire(acces) {
  controlerEnvironnement();
  const o = await appel('GET', '/v2/organization', null, acces);
  const org = o.organization || {};
  const nom = org.legal_name || org.name || '';
  if (!bacASable() && !estTitulaire(nom)) throw erreur('mauvais_titulaire', 'Ce compte Qonto n\'est pas celui d\'AMBITIO CORP.');
  let c = null;
  try { c = await appel('GET', '/v2/payment_links/connections', null, acces); }
  catch (e) { if (e.status !== 404) throw e; }
  c = c && (c.connection || c);
  if (!c || c.status !== 'enabled') throw Object.assign(erreur('liens_inactifs', 'Les liens de paiement ne sont pas encore activés chez Qonto (' + ((c && c.status) || 'jamais demandés') + ').'), { titulaire: nom });
  const comptes = (org.bank_accounts || []).filter(function (b) { return b && (!b.status || b.status === 'active'); });
  const compte = comptes.find(function (b) { return b.id && b.id === c.bank_account_id; }) || (comptes.length === 1 && !comptes[0].id ? comptes[0] : null);
  if (!bacASable()) {
    const s = await db.collection('_config').doc('qonto').get();
    const attendu = normIban(s.exists && (s.data() || {}).iban);
    if (!attendu || !compte || normIban(compte.iban) !== attendu) throw erreur('mauvais_compte', 'Les paiements par carte n\'arriveraient pas sur le compte de règlement d\'AMBITIO CORP.');
  }
  return { titulaire: nom, iban: compte ? '…' + normIban(compte.iban).slice(-4) : '' };
}

/* ── Liens ── */
function centimes(v) { return Math.round(Number(v) * 100); }
/* o : { lignes: [{ titre, description, centimes }] } → { id, url }. TVA à 0 sur
   le lien : les montants sont TTC et c'est la facture qui porte la TVA. */
async function creer(o) {
  const total = o.lignes.reduce(function (s, l) { return s + l.centimes; }, 0);
  const j = await appel('POST', '/v2/payment_links', { payment_link: {
    potential_payment_methods: ['credit_card', 'apple_pay'], reusable: false,
    items: o.lignes.map(function (l) {
      return { title: l.titre.slice(0, 120), type: 'service', description: l.description.slice(0, 250), quantity: 1, measure_unit: 'unit', unit_price: { value: (l.centimes / 100).toFixed(2), currency: 'EUR' }, vat_rate: '0' };
    }),
  } });
  const l = j.payment_link || j;
  const ok = l.id && /^https:\/\//.test(String(l.url || '')) && l.amount && centimes(l.amount.value) === total && l.amount.currency === 'EUR';
  if (!ok) {
    if (l.id) await desactiver(l.id).catch(function () {});
    throw erreur('lien_inattendu', 'Qonto a rendu un lien dont le montant ne correspond pas.');
  }
  return { id: l.id, url: l.url };
}
/* → [{ id, statut, centimes, devise, payeLe, methode }] */
async function paiements(id) {
  const j = await appel('GET', '/v2/payment_links/' + encodeURIComponent(id) + '/payments');
  return (j.payments || []).map(function (p) {
    return { id: p.id, statut: p.status, centimes: centimes(p.amount && p.amount.value), devise: (p.amount && p.amount.currency) || '', payeLe: p.paid_at || p.created_at || null, methode: p.payment_method || '' };
  });
}
/* Rend l'état du lien après coup : fermé, ou déjà payé / en traitement. */
async function desactiver(id) {
  try { await appel('PATCH', '/v2/payment_links/' + encodeURIComponent(id) + '/deactivate'); return 'ferme'; }
  catch (e) {
    const j = await appel('GET', '/v2/payment_links/' + encodeURIComponent(id));
    const s = (j.payment_link || j).status;
    if (s === 'canceled' || s === 'expired') return 'ferme';
    if (s === 'paid' || s === 'processing') return s;
    throw e;
  }
}

/* ── Confirmations (webhook) ── */
function signatureValide(entete, brut, secret) {
  const p = {};
  String(entete || '').split(',').forEach(function (x) { const i = x.indexOf('='); if (i > 0) p[x.slice(0, i).trim()] = x.slice(i + 1).trim(); });
  if (!p.t || !/^[0-9a-f]{64}$/i.test(p.v1 || '')) return false;
  const attendu = crypto.createHmac('sha256', secret || secretWebhook()).update(p.t + '.' + brut).digest();
  return crypto.timingSafeEqual(attendu, Buffer.from(p.v1, 'hex'));
}
async function abonnerWebhook(url) {
  const j = await appel('POST', '/v2/webhook_subscriptions', { callback_url: url, types: ['v1/payment-links'], secret: secretWebhook(), description: 'Team : échéances réglées par carte' });
  return (j.webhook_subscription || j).id || '';
}

module.exports = {
  urlRetour, bacASable, manquantes, controlerEnvironnement, erreur, ref, urlAutorisation, demanderJetons, champsJetons, jeton,
  estTitulaire, verifierTitulaire, creer, paiements, desactiver, signatureValide, abonnerWebhook,
  __test: { chiffrer, dechiffrer },
};
