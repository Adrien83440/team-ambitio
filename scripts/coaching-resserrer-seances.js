// ============================================================================
// scripts/coaching-resserrer-seances.js — PLUS DE TROUS DANS LES SÉANCES
// ----------------------------------------------------------------------------
// Suite de scripts/coaching-doublons-synchro.js (30/11/2026) : remettre les
// séances en double en « planifiée » a laissé des trous (n° 13 planifiée,
// n° 14 faite…). Ce script RESSERRE : dans chaque année d'une fiche, les
// séances remplies gardent leur ordre et remontent dans les numéros libres,
// les séances vides passent à la fin. Aucune séance n'est perdue ni modifiée,
// seul son numéro change.
//
// Périmètre : UNIQUEMENT les clients touchés par la correction des doublons
// (coaching_doublons_log). La séance 72 h (n° 0) ne bouge jamais.
//
// Ce qui suit le numéro est mis à jour en même temps :
//   · coaching_autosync/{fichier}.numero (+ nouvel envoi à l'Academy au
//     prochain passage de la synchro, sans nouvel e-mail au client) ;
//   · bookings/{id}.coachingSync.numero ;
//   · e-mail de replay déjà envoyé : le marqueur replaySentAt suit la séance
//     (lu dans le registre clients/{id}/replay_emails si la séance ne l'a pas).
// État d'avant gardé dans coaching_doublons_log ({lot}_{client}).
//
// À BLANC par défaut. Écriture : --apply (après validation d'Adrien).
//   GOOGLE_APPLICATION_CREDENTIALS=~/.secrets/ambitio-team-sa.json \
//     node scripts/coaching-resserrer-seances.js [--apply]
// ============================================================================
'use strict';
const fs = require('fs');
const sa = JSON.parse(fs.readFileSync(String(process.env.GOOGLE_APPLICATION_CREDENTIALS || '').replace(/^~/, process.env.HOME || ''), 'utf8'));
process.env.FIREBASE_ADMIN_PROJECT_ID = sa.project_id;
process.env.FIREBASE_ADMIN_CLIENT_EMAIL = sa.client_email;
process.env.FIREBASE_ADMIN_PRIVATE_KEY = sa.private_key;
if (sa.project_id !== 'ambitio-team') { console.error('Mauvais projet : ' + sa.project_id); process.exit(1); }

const { db } = require('../api/_firebaseAdmin.js');
const APPLY = process.argv.indexOf('--apply') >= 0;

// Titre par défaut d'une séance : il porte le numéro, il suit donc la séance.
const RE_TITRE = /^(\s*COACHING\s*#)\s*\d+\s*$/i;
function est72(s) { return s.numero === 0 || s.type === 'rdv72h'; }
// Séance vide = planifiée, sans date, sans rien de saisi.
function vide(s) {
  if (s.statut && s.statut !== 'planifie') return false;
  return Object.keys(s).every(function (k) {
    if (k === 'numero' || k === 'statut' || k === 'type') return true;
    if (k === 'titre' && RE_TITRE.test(String(s[k] || ''))) return true;
    const v = s[k];
    return v == null || v === '' || v === false || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
  });
}

// Resserre les séances d'une année. Renvoie les déplacements [{ de, vers, date }].
function resserrer(sessions) {
  const idx = [];
  sessions.forEach(function (s, i) { if (s && !est72(s)) idx.push(i); });
  idx.sort(function (a, z) { return (Number(sessions[a].numero) || 0) - (Number(sessions[z].numero) || 0); });
  const numeros = idx.map(function (i) { return sessions[i].numero; });
  const contenus = idx.map(function (i) { return sessions[i]; });
  const ordre = contenus.filter(function (s) { return !vide(s); }).concat(contenus.filter(vide));
  const moves = [];
  ordre.forEach(function (s, k) {
    if (s.numero !== numeros[k]) {
      if (!vide(s)) moves.push({ de: s.numero, vers: numeros[k], date: s.date || null, statut: s.statut || '' });
      s = Object.assign({}, s, { numero: numeros[k] });
      if (RE_TITRE.test(String(s.titre || ''))) s.titre = String(s.titre).replace(RE_TITRE, '$1' + numeros[k]);
    }
    sessions[idx[k]] = s;
  });
  return moves;
}

function corriger(c, registre) {
  const avant = JSON.parse(JSON.stringify(Array.isArray(c.years) && c.years.length ? c.years.map(function (y) { return (y && y.sessions) || []; }) : [c.sessions || []]));
  const tous = [];
  const blocs = Array.isArray(c.years) && c.years.length ? c.years.map(function (y, yi) { return { yi: yi, sessions: (y && y.sessions) || [] }; }) : [{ yi: null, sessions: c.sessions || [] }];
  blocs.forEach(function (b) {
    // Le marqueur d'e-mail suit la séance : repris du registre AVANT de bouger.
    b.sessions.forEach(function (s) {
      if (!s || s.replaySentAt) return;
      const L = registre[(b.yi == null ? 'legacy' : 'y' + b.yi) + '-n' + s.numero];
      if (L && L.sentAt && L.sessionDate && L.sessionDate === s.date) {
        s.replaySentAt = L.sentAt; s.replaySentTo = L.to || ''; s.replaySentBy = L.by || 'registre';
      }
    });
    resserrer(b.sessions).forEach(function (m) { tous.push(Object.assign({ yi: b.yi }, m)); });
  });
  return { moves: tous, avant: avant };
}

(async function () {
  const logs = await db.collection('coaching_doublons_log').get();
  const ids = {};
  logs.forEach(function (d) { const x = d.data() || {}; if (x.clientId && !x.resserrage) ids[x.clientId] = true; });
  const lot = 'res_' + new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15);
  let nClients = 0, nMoves = 0;
  const liste = Object.keys(ids).sort();
  for (let i = 0; i < liste.length; i++) {
    const ref = db.collection('clients').doc(liste[i]);
    const regSnap = await ref.collection('replay_emails').get();
    const registre = {};
    regSnap.forEach(function (d) { registre[d.id] = d.data() || {}; });
    const traces = await db.collection('coaching_autosync').where('clientId', '==', liste[i]).get();
    const resas = await db.collection('bookings').where('coachingSync.clientId', '==', liste[i]).get();

    let r, nom;
    if (!APPLY) {
      const snap = await ref.get();
      if (!snap.exists) continue;
      nom = snap.data().nom;
      r = corriger(snap.data(), registre);
    } else {
      r = await db.runTransaction(async function (tx) {
        const snap = await tx.get(ref);
        const c = snap.data() || {};
        nom = c.nom;
        const rr = corriger(c, registre);
        if (!rr.moves.length) return rr;
        const patch = { _updatedAt: Date.now() };
        if (Array.isArray(c.years) && c.years.length) patch.years = c.years; else patch.sessions = c.sessions || [];
        tx.update(ref, patch);
        tx.set(db.collection('coaching_doublons_log').doc(lot + '_' + liste[i]), { lot: lot, resserrage: true, clientId: liste[i], clientNom: c.nom || '', at: new Date().toISOString(), deplacements: rr.moves, seancesAvant: JSON.stringify(rr.avant) });
        // Traces de la synchro et réservations : même numéro que la séance.
        traces.forEach(function (t) {
          const x = t.data() || {};
          const m = rr.moves.find(function (mv) { return Number(mv.de) === Number(x.numero) && (mv.yi == null ? x.yi == null : mv.yi === x.yi); });
          if (!m) return;
          const p = { numero: m.vers, numeroAvantResserrage: x.numero };
          if (x.statut === 'lie') { p.aval = Object.assign({ mail: true, ia: true }, x.aval || {}, { academy: false }); p.avalAFaire = true; p.avalTentatives = 0; }
          tx.set(t.ref, p, { merge: true });
        });
        // Registre des e-mails de replay (clé = année + numéro) : il suit la séance.
        // Une clé d'arrivée qui portait une autre séance est remplacée (gardée dans « avant »).
        rr.moves.forEach(function (m) {
          const pre = m.yi == null ? 'legacy' : 'y' + m.yi;
          const src = registre[pre + '-n' + m.de];
          const dst = registre[pre + '-n' + m.vers];
          if (!src && !dst) return;
          const doc = src ? Object.assign({}, src, { sessionNumero: m.vers, deplaceDe: m.de, deplaceLe: Date.now() }) : { sessionNumero: m.vers, sentAt: null, libereLe: Date.now() };
          if (dst) doc.avant = JSON.stringify(dst).slice(0, 4000);
          tx.set(ref.collection('replay_emails').doc(pre + '-n' + m.vers), doc);
        });
        resas.forEach(function (b) {
          const cs = (b.data() || {}).coachingSync || {};
          const m = rr.moves.find(function (mv) { return Number(mv.de) === Number(cs.numero); });
          if (m) tx.set(b.ref, { coachingSync: { numero: m.vers } }, { merge: true });
        });
        return rr;
      });
    }
    if (!r.moves.length) continue;
    nClients++;
    nMoves += r.moves.length;
    console.log((nom || liste[i]) + ' : ' + r.moves.map(function (m) { return '#' + m.de + ' (' + (m.date || 'sans date') + ') → #' + m.vers; }).join(' ; '));
  }
  console.log('\n' + (APPLY ? 'ÉCRIT' : 'À BLANC') + ' — ' + nClients + ' clients, ' + nMoves + ' séances renumérotées' + (APPLY ? ' — trace coaching_doublons_log, lot ' + lot : ''));
  process.exit(0);
})().catch(function (e) { console.error(e); process.exit(1); });
