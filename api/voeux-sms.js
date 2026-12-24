// ============================================================================
// api/voeux-sms.js — SMS DE NOËL AUX CLIENTS (24/12/2026, demande d'Adrien)
// ----------------------------------------------------------------------------
// Envoi unique, aux clients coaching ACTIFS de Team (collection `clients`,
// même règle que le feu client : ni inactif, ni ancien client). Jamais aux
// prospects.
//
//   GET  ?key=…             → À BLANC : qui recevrait, rien n'est envoyé ni écrit
//   GET  ?key=…&statut=1    → ce que sont devenus les SMS partis
//   POST ?key=…&apply=1     → envoi réel
//
// JAMAIS DEUX FOIS LE MÊME NUMÉRO : `voeux_sms/{campagne}_{empreinte du
// téléphone}` est CRÉÉ avant l'envoi (create() échoue s'il existe). Relancer
// l'envoi ne reprend donc que ceux qui n'ont pas encore été tentés.
//
// Garde-fous : STOP SMS lu sur les fiches du même numéro, contact bloqué,
// plage 9 h – 19 h (Paris) et date limite. Le nom affiché est « adrienemily »
// (`envoyerSms` du parcours RDV ; hors de France, le SMS part du 09). Pas de
// prénom : beaucoup de fiches commencent par le nom de famille.
//
// Accès : variable Vercel VOEUX_KEY, à retirer après usage (sans elle : 404).
// La sortie ne contient que des initiales et la fin des numéros.
// ============================================================================
'use strict';

const crypto = require('crypto');
const { db, admin } = require('./_firebaseAdmin');
const PR = require('./_parcoursRdv');

const CAMPAGNE = 'noel2026';
const DERNIER_JOUR = '2026-12-26';
const TEXTE = 'Joyeux Noël 🎄 Nous vous souhaitons, à vous et à vos proches, de très belles fêtes, du repos et beaucoup de joie. '
  + 'Merci pour votre confiance, et à très vite en 2027 ! Adrien & Emily';

function cleOk(req) {
  const attendu = String(process.env.VOEUX_KEY || '');
  const recu = String((req.query && req.query.key) || '');
  if (attendu.length < 24 || recu.length !== attendu.length) return false;
  return crypto.timingSafeEqual(Buffer.from(recu), Buffer.from(attendu));
}

function paris() {
  const p = {};
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).forEach(function (x) { p[x.type] = x.value; });
  return { jour: p.year + '-' + p.month + '-' + p.day, heure: parseInt(p.hour, 10) };
}

function initiales(nom) {
  return String(nom || '?').trim().split(/\s+/).map(function (m) { return m.charAt(0).toUpperCase(); }).join('.');
}
function refDe(tel) {
  return db.collection('voeux_sms').doc(CAMPAGNE + '_' + crypto.createHash('sha256').update(tel).digest('hex').slice(0, 24));
}

/* Numéros qui ont demandé l'arrêt des SMS, ou bloqués par l'équipe. */
async function numerosRefuses(tels) {
  const refuses = {};
  for (let i = 0; i < tels.length; i += 30) {
    const s = await db.collection('leads').where('telephone', 'in', tels.slice(i, i + 30)).get();
    s.forEach(function (d) {
      const l = d.data() || {};
      if (l.smsOptedOut === true || l.smsOptOut === true || l.contactBlocked === true) refuses[PR.telE164(l.telephone)] = true;
    });
  }
  return refuses;
}

async function preparer() {
  const snap = await db.collection('clients').get();
  const parTel = {}, ecartes = [];
  let actifs = 0;
  snap.forEach(function (d) {
    const c = d.data() || {};
    if (c.statut === 'inactif' || c.ancienClient === true || c._merged === true || c._archived === true) return;
    actifs++;
    const qui = initiales(c.nom);
    const tel = PR.telE164(c.telephone || c.tel);
    if (!tel) { ecartes.push({ qui: qui, motif: 'telephone_absent' }); return; }
    if (/^\+33/.test(tel) && !/^\+33[67]\d{8}$/.test(tel)) { ecartes.push({ qui: qui, motif: 'pas_un_mobile' }); return; }
    if (parTel[tel]) { ecartes.push({ qui: qui, motif: 'meme_numero' }); return; }
    parTel[tel] = { clientId: d.id, qui: qui, tel: tel };
  });
  const refuses = await numerosRefuses(Object.keys(parTel));
  const liste = [];
  Object.keys(parTel).forEach(function (t) {
    if (refuses[t]) ecartes.push({ qui: parTel[t].qui, motif: 'stop_sms' });
    else liste.push(parTel[t]);
  });
  return { actifs: actifs, liste: liste, ecartes: ecartes };
}

async function envoyer(liste) {
  const bilan = { envoyes: 0, dejaTentes: 0, echecs: [] };
  const debut = Date.now();
  for (let i = 0; i < liste.length; i++) {
    if (Date.now() - debut > 45000) { bilan.reste = liste.length - i; break; }
    const x = liste[i], ref = refDe(x.tel);
    try {
      await ref.create({ campagne: CAMPAGNE, clientId: x.clientId, etat: 'en_cours', at: admin.firestore.FieldValue.serverTimestamp() });
    } catch (e) {
      if (e && (e.code === 6 || /already exists/i.test(e.message || ''))) { bilan.dejaTentes++; continue; }
      throw e;
    }
    const r = await PR.envoyerSms(x.tel, TEXTE, 'adrienemily');
    await ref.set(r.ok ? { etat: 'envoye', sid: r.id, expediteur: r.expediteur } : { etat: 'echec', erreur: r.erreur || '' }, { merge: true });
    if (r.ok) bilan.envoyes++; else bilan.echecs.push({ qui: x.qui, erreur: r.erreur });
  }
  return bilan;
}

async function statuts() {
  const s = await db.collection('voeux_sms').where('campagne', '==', CAMPAGNE).get();
  const out = {};
  const docs = s.docs.map(function (d) { return d.data() || {}; });
  await Promise.all(docs.map(async function (v) {
    let etat = v.etat;
    if (v.sid) {
      const d = await db.collection('sms_delivery').doc(v.sid).get();
      etat = d.exists ? String((d.data() || {}).statut || 'envoye') : 'envoye';
    }
    out[etat] = (out[etat] || 0) + 1;
  }));
  return out;
}

module.exports = async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!cleOk(req)) { res.status(404).json({ error: 'Not found' }); return; }
  try {
    const q = req.query || {};
    if (q.statut === '1') { res.status(200).json({ ok: true, statuts: await statuts() }); return; }
    const p = await preparer();
    const reel = req.method === 'POST' && q.apply === '1';
    const out = { ok: true, aBlanc: !reel, texte: TEXTE, actifs: p.actifs, destinataires: p.liste.length, ecartes: p.ecartes };
    if (!reel) {
      out.liste = p.liste.map(function (x) { return x.qui + ' …' + x.tel.slice(-2) + (x.tel.indexOf('+33') === 0 ? '' : ' (étranger)'); });
      res.status(200).json(out); return;
    }
    const t = paris();
    if (t.jour > DERNIER_JOUR || t.heure < 9 || t.heure >= 19) { res.status(409).json({ ok: false, error: 'hors_plage', paris: t }); return; }
    out.bilan = await envoyer(p.liste);
    res.status(200).json(out);
  } catch (e) {
    console.error('[voeux-sms]', e && e.message);
    res.status(500).json({ ok: false, error: (e && e.message) || 'erreur' });
  }
};
module.exports.TEXTE = TEXTE;
