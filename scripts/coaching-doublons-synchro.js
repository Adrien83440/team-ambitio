// ============================================================================
// scripts/coaching-doublons-synchro.js — SÉANCES COMPTÉES EN DOUBLE (16/11/2026)
// ----------------------------------------------------------------------------
// Le rattrapage du 16/11/2026 de la synchro des coachings comparait les liens
// Drive caractère par caractère : une séance déjà remplie à la main (lien en
// « /edit?usp=sharing », lien d'agenda…) n'était pas reconnue, et le même
// enregistrement a rempli une DEUXIÈME séance, passée en « fait » → une séance
// de trop décomptée du quota du client. Corrigé dans api/_coachingAutoSync.js
// (identifiant Drive + « une séance de ce jour porte déjà ses notes »).
//
// Ce script remet ces séances en « planifiée » :
//   · doublon = séance passée en fait par la synchro (autoSync.passeEnFait)
//     dont une AUTRE séance faite porte le même doc, la même vidéo, ou la
//     même date ;
//   · la séance d'origine reçoit seulement ce qui lui MANQUE (synthèse,
//     titre, heure, vidéo) — rien n'est écrasé ;
//   · nbCoachingsFaits / lastSessionDate recalculés (72 h exclue) ;
//   · la séance d'avant est gardée dans coaching_doublons_log (rien n'est perdu).
//
// À BLANC par défaut. Écriture : --apply (après validation d'Adrien).
//   GOOGLE_APPLICATION_CREDENTIALS=~/.secrets/ambitio-team-sa.json \
//     node scripts/coaching-doublons-synchro.js [--apply]
// ============================================================================
'use strict';
const fs = require('fs');
const sa = JSON.parse(fs.readFileSync(String(process.env.GOOGLE_APPLICATION_CREDENTIALS || '').replace(/^~/, process.env.HOME || ''), 'utf8'));
process.env.FIREBASE_ADMIN_PROJECT_ID = sa.project_id;
process.env.FIREBASE_ADMIN_CLIENT_EMAIL = sa.client_email;
process.env.FIREBASE_ADMIN_PRIVATE_KEY = sa.private_key;
if (sa.project_id !== 'ambitio-team') { console.error('Mauvais projet : ' + sa.project_id); process.exit(1); }

const { db } = require('../api/_firebaseAdmin.js');
const Sync = require('../api/_coachingAutoSync.js');
const id = Sync.idDrive;
const APPLY = process.argv.indexOf('--apply') >= 0;

// Champs posés par la synchro sur une séance vierge.
// (replaySent* : trace de l'e-mail de replay envoyé par l'aval de la synchro)
const CHAMPS_SYNCHRO = ['date', 'heure', 'driveUrl', 'driveTitle', 'driveSummary', 'resume', 'visioUrl', 'bookingId', 'autoSync', 'coach', 'replaySentAt', 'replaySentTo', 'replaySentBy'];
// Champs d'une séance planifiée vierge (tout le reste = saisi par quelqu'un).
const CHAMPS_NEUTRES = ['numero', 'statut', 'type', 'label', 'titre'].concat(CHAMPS_SYNCHRO);

function toutes(c) {
  const out = [];
  if (Array.isArray(c.years) && c.years.length) c.years.forEach(function (y, yi) { ((y && y.sessions) || []).forEach(function (s) { if (s) out.push({ s: s, yi: yi }); }); });
  else (c.sessions || []).forEach(function (s) { if (s) out.push({ s: s, yi: null }); });
  return out;
}
function est72(s) { return s.numero === 0 || s.type === 'rdv72h'; }

function trouver(c) {
  const all = toutes(c);
  const res = [];
  all.forEach(function (x) {
    const s = x.s;
    if (!(s.autoSync && s.autoSync.par === 'auto' && s.autoSync.passeEnFait === true)) return;
    let pourquoi = '';
    const orig = all.find(function (y) {
      if (y === x || y.s.statut !== 'fait' || est72(y.s) !== est72(s)) return false;
      if (y.s.autoSync && y.s.autoSync.passeEnFait === true) return false; // deux séances de la synchro : pas un doublon de saisie
      if (id(s.driveUrl) && id(s.driveUrl) === id(y.s.driveUrl)) { pourquoi = 'meme_doc'; return true; }
      if (id(s.visioUrl) && id(s.visioUrl) === id(y.s.visioUrl)) { pourquoi = 'meme_video'; return true; }
      if (s.date && y.s.date === s.date && y.s.driveUrl) { pourquoi = 'meme_jour'; return true; }
      return false;
    });
    if (orig) res.push({ x: x, orig: orig, pourquoi: pourquoi });
  });
  return res;
}

function corriger(c) {
  const journal = [];
  trouver(c).forEach(function (d) {
    const s = d.x.s;
    const o = d.orig.s;
    const saisis = Object.keys(s).filter(function (k) {
      return CHAMPS_NEUTRES.indexOf(k) < 0 && s[k] != null && s[k] !== '' && !(Array.isArray(s[k]) && !s[k].length);
    });
    const ligne = { numero: s.numero, yi: d.x.yi, date: s.date || null, de: o.numero, dateDe: o.date || null, pourquoi: d.pourquoi, saisis: saisis, avant: JSON.parse(JSON.stringify(s)), complete: [] };
    // Quelqu'un a écrit dans la séance en double (devoirs, notes…) : on n'y touche pas.
    if (saisis.length) { ligne.ignore = 'saisie_humaine'; journal.push(ligne); return; }
    if (!o.driveSummary && s.driveSummary) { o.driveSummary = s.driveSummary; ligne.complete.push('driveSummary'); }
    if (!o.driveTitle && s.driveTitle) { o.driveTitle = s.driveTitle; ligne.complete.push('driveTitle'); }
    if (!o.heure && s.heure) { o.heure = s.heure; ligne.complete.push('heure'); }
    if (!o.visioUrl && s.visioUrl) { o.visioUrl = s.visioUrl; ligne.complete.push('visioUrl'); }
    if ((!o.resume || String(o.resume).length < 20) && s.resume) { o.resume = s.resume; ligne.complete.push('resume'); }
    if (!o.replaySentAt && s.replaySentAt) {
      o.replaySentAt = s.replaySentAt; o.replaySentTo = s.replaySentTo || ''; o.replaySentBy = s.replaySentBy || '';
      ligne.complete.push('replaySent');
    }
    CHAMPS_SYNCHRO.forEach(function (k) { delete s[k]; });
    s.statut = 'planifie';
    journal.push(ligne);
  });
  let fait = 0;
  const dates = [];
  toutes(c).forEach(function (x) { if (x.s.statut === 'fait' && !est72(x.s)) { fait++; if (x.s.date) dates.push(x.s.date); } });
  return { journal: journal, nbFaits: fait, last: dates.length ? dates.sort().pop() : '' };
}

(async function () {
  const snap = await db.collection('clients').get();
  const lot = 'dbl_' + new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15);
  let nClients = 0, nSeances = 0, nIgnores = 0;
  for (let i = 0; i < snap.docs.length; i++) {
    const d = snap.docs[i];
    if (!trouver(d.data() || {}).length) continue;
    let r;
    if (!APPLY) {
      const c = d.data();
      const avant = c.nbCoachingsFaits;
      r = corriger(c);
      r.avant = avant;
    } else {
      r = await db.runTransaction(async function (tx) {
        const s2 = await tx.get(d.ref);
        const c = s2.data() || {};
        const avant = c.nbCoachingsFaits;
        const rr = corriger(c);
        rr.avant = avant;
        if (rr.journal.some(function (l) { return !l.ignore; })) {
          const patch = { nbCoachingsFaits: rr.nbFaits, lastSessionDate: rr.last, _updatedAt: Date.now() };
          if (Array.isArray(c.years) && c.years.length) patch.years = c.years; else patch.sessions = c.sessions || [];
          tx.update(d.ref, patch);
          tx.set(db.collection('coaching_doublons_log').doc(lot + '_' + d.id), { lot: lot, clientId: d.id, clientNom: c.nom || '', at: new Date().toISOString(), nbFaitsAvant: avant == null ? null : avant, nbFaitsApres: rr.nbFaits, seances: rr.journal });
        }
        return rr;
      });
    }
    nClients++;
    console.log((d.data().nom || d.id) + ' — séances faites : ' + r.avant + ' → ' + r.nbFaits);
    r.journal.forEach(function (l) {
      if (l.ignore) nIgnores++; else nSeances++;
      console.log('   #' + l.numero + ' (' + l.date + ') = #' + l.de + ' (' + l.dateDe + ') ' + l.pourquoi
        + (l.ignore ? ' — LAISSÉE : saisie dans la séance (' + l.saisis.join(', ') + ')' : ' → planifiée' + (l.complete.length ? ' ; #' + l.de + ' complétée : ' + l.complete.join(', ') : '')));
    });
  }
  console.log('\n' + (APPLY ? 'ÉCRIT' : 'À BLANC') + ' — ' + nClients + ' clients, ' + nSeances + ' séances remises en planifiée, ' + nIgnores + ' laissées (saisie humaine)' + (APPLY ? ' — trace coaching_doublons_log, lot ' + lot : ''));
  process.exit(0);
})().catch(function (e) { console.error(e); process.exit(1); });
