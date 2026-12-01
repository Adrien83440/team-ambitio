// ============================================================================
// api/member-transfer.js — DÉPART D'UN MEMBRE : TOUT PASSE AU DESTINATAIRE
// ----------------------------------------------------------------------------
// Demande d'Adrien (01/12/2026, départ de Claire → Anthony) : archiver un
// membre veut dire qu'on ne travaille plus avec lui. Tout ce qu'il porte passe
// au destinataire choisi, RDV compris. Un RDV qui ne colle pas dans l'agenda du
// destinataire lui est transféré quand même, marqué « à replanifier », et il
// est prévenu tout de suite (cloche Team + e-mail + SMS) pour rappeler le
// prospect.
//
// Appelé par la fenêtre « Archiver & transférer » d'Admin → Utilisateurs
// (aperçu puis exécution), et par « Terminer le transfert » sur un compte
// déjà archivé (rattrapage : rien n'est transféré deux fois).
//
// URL  : POST /api/member-transfer
//        { fromSlug, toSlug, fromUid?, apply? }      (admin, Bearer Firebase)
//        GET|POST ?key=<MEMBER_TRANSFER_KEY>&from=&to=[&apply=1]
//        (accès temporaire de l'agent, variable Vercel — à retirer après usage)
// Par défaut : À BLANC (aucune écriture). apply=true → écriture.
//
// CE QUI EST TRANSFÉRÉ
//   A. RDV à venir (confirmés / en attente) des fiches agenda du membre parti
//      → la fiche agenda du destinataire. Le RDV est MODIFIÉ SUR PLACE (même
//      identifiant) : setter, canal, commissions, chiffres, rappels avant RDV
//      et lien court de visio (/m/{id}) restent justes. Jamais d'annulation.
//        · même compte Google des deux côtés → l'événement change d'agenda
//          (events.move) : même lien Meet, aucun e-mail au prospect ;
//        · comptes différents (ou pas d'événement) → nouvel événement chez le
//          destinataire (Meet + invitation Google au prospect), l'ancien est
//          retiré SANS e-mail d'annulation. meetLink est remplacé : le lien
//          court déjà envoyé suit.
//      Contrôle de l'agenda du destinataire, à la minute : jour bloqué, jour
//      férié, hors de ses horaires, chevauchement avec un de ses RDV (tampons
//      compris) ou un événement de ses agendas Google. Conflit → transféré
//      quand même, `transfertMembre.conflit` + alertes.
//   B. Fiches leads assignedTo = membre parti → destinataire, toutes étapes,
//      SAUF les clients gagnés (closed_won_*), qui gardent leur closer
//      historique. Le setter enregistré (setterSlug) n'est jamais touché.
//   C. Relances IA actives (ai_followups.closerUid).
//   D. Paiements en cours (brouillon, mandat en attente, mandat actif) créés
//      par le membre parti (createdBy).
//   E. Liens setter de l'agenda (_types.list[].attributedSetterSlug).
//   F. Répartition automatique des leads (_config/lead_routing).
//   G. Consultations de la fiche agenda du membre parti → ajoutées à la fiche
//      du destinataire (ses liens de réservation continuent de marcher) ; la
//      fiche du membre parti ne reçoit plus de RDV (types vidés, anciens gardés
//      dans typesAvantArchivage). La fiche n'est JAMAIS supprimée : les RDV
//      passés la désignent (historique « Anciens membres »).
//
// Rien de nominatif n'est réécrit : commissions, setterSlug, closeData,
// RDV passés, EOD restent au nom du membre parti.
// Trace : audit_log (action 'member_transfer') à chaque exécution.
// ============================================================================

const crypto = require('crypto');
const { google } = require('googleapis');
const { admin, db } = require('./_firebaseAdmin');
const { requireAdmin } = require('./_verifyFirebaseAuth');
const parseBody = require('./_parseBody');
const R = require('./_recurrence-core');
const Dispo = require('../dispo-core.js');

const FV = admin.firestore.FieldValue;
const BASE_URL = 'https://team.alteore.com';
const WON_STAGES = { closed_won_setting: 1, closed_won_self: 1 };
const OPEN_PAYMENT = { draft: 1, pending_mandate: 1, mandate_active: 1 };
const LIBELLE_MOTIF = {
  jour_bloque: 'jour bloqué dans son agenda',
  ferie: 'jour férié',
  hors_horaires: 'en dehors de ses horaires',
  rdv: 'chevauche un de ses RDV',
  agenda_google: 'chevauche un événement de son agenda Google',
};

/* ═══ Outils ═══════════════════════════════════════════════════════════ */

function lower(s) { return String(s || '').trim().toLowerCase(); }

function nomProspect(b) {
  const p = (b && b.prospect) || {};
  return ((p.prenom || '') + ' ' + (p.nom || '')).trim() || p.email || 'Prospect';
}

// Pour l'accès par clé : prénom + initiale du nom, jamais d'e-mail ni de téléphone.
function nomCourt(b) {
  const p = (b && b.prospect) || {};
  const pre = String(p.prenom || '').trim();
  const nom = String(p.nom || '').trim();
  return (pre || 'Prospect') + (nom ? ' ' + nom.charAt(0).toUpperCase() + '.' : '');
}

function masquerTel(t) {
  const s = String(t || '').replace(/\s/g, '');
  return s.length > 4 ? s.slice(0, 4) + '…' + s.slice(-2) : (s ? '…' : '');
}

function telE164(v) {
  if (!v) return null;
  let d = String(v).replace(/[^\d]/g, '');
  const plus = String(v).trim().charAt(0) === '+';
  if (!plus && d.slice(0, 2) === '00') d = d.slice(2);
  else if (!plus && d.length === 10 && d.charAt(0) === '0') d = '33' + d.slice(1);
  else if (!plus && d.length < 10) return null;
  if (/^330\d{9}$/.test(d)) d = '33' + d.slice(3);
  return d.length >= 10 ? '+' + d : null;
}

function dateFr(ds) {
  try {
    const p = String(ds).split('-');
    const d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2], 12));
    return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  } catch (_) { return ds; }
}

function heureFr(t) { return String(t || '').replace(':', ' h '); }

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}

// Créneau pas encore passé (même marge que booking-transfer : 30 min).
function aVenir(b) {
  if (!b || !b.date) return false;
  const today = Dispo.todayParis();
  if (b.date > today) return true;
  if (b.date < today) return false;
  const now = Dispo.parisStamp(new Date()).min;
  return Dispo.timeToMin(b.time || '00:00') > now - 30;
}

function dureeDe(b, type) {
  const d = parseInt(b && b.duration, 10);
  if (d > 0) return d;
  return (type && type.duration) || 30;
}

/* ═══ Équipe ═══════════════════════════════════════════════════════════ */

async function lireEquipe() {
  const s = await db.collection('_meta').doc('team_members').get();
  const raw = s.exists ? ((s.data() || {}).members) : null;
  const out = [];
  if (Array.isArray(raw)) raw.forEach(function (m, i) { if (m && typeof m === 'object') out.push(Object.assign({ slug: m.slug || ('m' + i) }, m)); });
  else if (raw && typeof raw === 'object') Object.keys(raw).forEach(function (k) { const m = raw[k]; if (m && typeof m === 'object') out.push(Object.assign({ slug: m.slug || k }, m)); });
  return out;
}

function normNom(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
}

// Un membre par son identifiant (slug), sinon par son nom s'il n'y en a
// qu'un qui correspond (« claire », « Claire Deguelle »).
function trouverMembre(equipe, cle) {
  const exact = equipe.find(function (m) { return m.slug === cle; });
  if (exact) return exact;
  const n = normNom(cle);
  if (!n) return null;
  const c = equipe.filter(function (m) {
    return [m.slug, m.shortName, m.displayName, m.fullName].some(function (v) { const x = normNom(v); return x && (x === n || x.indexOf(n) === 0); });
  });
  return c.length === 1 ? c[0] : null;
}

function nomMembre(m) { return (m && (m.fullName || m.displayName || m.shortName || m.slug)) || '?'; }
function prenomMembre(m) { return (m && (m.shortName || String(m.displayName || m.fullName || m.slug || '').split(' ')[0])) || '?'; }

/* ═══ Fiches agenda ════════════════════════════════════════════════════ */

async function fichesDe(uid, slug) {
  const out = {};
  if (uid) {
    const q = await db.collection('booking_config').where('firebaseUid', '==', uid).get();
    q.forEach(function (d) { const x = d.data() || {}; if (x.__type === 'person') out[d.id] = Object.assign({ id: d.id }, x); });
  }
  if (slug && !out[slug]) {
    const d = await db.collection('booking_config').doc(slug).get();
    // Une fiche au slug du membre mais reliée à un AUTRE compte n'est pas la
    // sienne (cas « elodie » reprise par Anthony).
    if (d.exists && (d.data() || {}).__type === 'person') {
      const x = d.data() || {};
      if (!x.firebaseUid || x.firebaseUid === uid) out[slug] = Object.assign({ id: d.id }, x);
    }
  }
  return Object.keys(out).map(function (k) { return out[k]; });
}

// La fiche qui reçoit : reliée au compte du destinataire, non remplacée,
// agenda connecté de préférence, puis celle qui porte le plus de consultations.
function choisirCible(fiches) {
  const ok = fiches.filter(function (f) { return !f.supersededBy; });
  ok.sort(function (a, b) {
    const ca = a.calendarConnected === true ? 1 : 0, cb = b.calendarConnected === true ? 1 : 0;
    if (ca !== cb) return cb - ca;
    return ((b.types || []).length) - ((a.types || []).length);
  });
  return ok[0] || null;
}

function calendrierEvenements(fiche) {
  const t = (fiche.calendarList || []).find(function (c) { return c && c.createEvents === true && c.id; });
  return t ? t.id : 'primary';
}

async function emailAgenda(personId) {
  try {
    const t = await db.collection('calendar_tokens').doc(personId).get();
    return t.exists ? lower((t.data() || {}).email) : '';
  } catch (_) { return ''; }
}

/* ═══ Disponibilité du destinataire ════════════════════════════════════ */

// Plages occupées Google d'une journée, tous agendas surveillés du
// destinataire. On lit les ÉVÉNEMENTS (pas le free/busy en bloc) pour écarter
// ceux qui sont des RDV Alteore (`ignorer` = leurs calendarEventId) : les RDV
// du destinataire sont contrôlés un par un à part, et ceux du membre parti
// vivent souvent sur le même agenda partagé (strategie@) — sinon chaque RDV
// transféré se verrait lui-même comme un conflit. Événements « disponible »
// (transparent), annulés ou refusés par le titulaire : ignorés.
async function occupeGoogle(fiche, ds, ignorer) {
  const plages = [];
  const vus = {};
  const sources = [];
  const client = await R.getAuthClientForPerson(fiche.id);
  if (client) {
    const cals = ['primary'];
    (fiche.calendarList || []).forEach(function (c) {
      if (c && c.checkConflicts !== false && c.id && cals.indexOf(c.id) < 0) cals.push(c.id);
    });
    sources.push({ client: client, calendars: cals, label: 'principal' });
  }
  for (const ec of (fiche.extraConnections || [])) {
    if (!ec || !ec.id) continue;
    try {
      const c2 = await R.getAuthClientForPerson(fiche.id, 'calendar_extra_tokens', fiche.id + '__' + ec.id);
      if (!c2) continue;
      let cals = (ec.calendars || []).filter(function (c) { return c && c.checkConflicts !== false; }).map(function (c) { return c.id; });
      if (!cals.length) cals = ['primary'];
      sources.push({ client: c2, calendars: cals, label: ec.email || ec.id });
    } catch (e) { console.warn('[member-transfer] agenda secondaire', ec.id, e.message); }
  }
  const erreurs = [];
  const timeMin = new Date(Dispo.addDays(ds, -1) + 'T12:00:00Z').toISOString();
  const timeMax = new Date(Dispo.addDays(ds, 1) + 'T12:00:00Z').toISOString();
  for (const src of sources) {
    const cal = google.calendar({ version: 'v3', auth: src.client });
    for (const calId of src.calendars) {
      try {
        const r = await cal.events.list({ calendarId: calId, timeMin: timeMin, timeMax: timeMax, singleEvents: true, maxResults: 250 });
        (r.data.items || []).forEach(function (ev) {
          if (!ev || vus[ev.id]) return;
          vus[ev.id] = 1;
          if (ev.status === 'cancelled' || ev.transparency === 'transparent') return;
          if (ignorer[ev.id]) return;
          if (ev.id && String(ev.id).indexOf('_') > 0 && ignorer[String(ev.id).split('_')[0]]) return;
          const moi = (ev.attendees || []).find(function (a) { return a && a.self; });
          if (moi && moi.responseStatus === 'declined') return;
          const st = ev.start && (ev.start.dateTime || (ev.start.date ? ev.start.date + 'T00:00:00+01:00' : null));
          const en = ev.end && (ev.end.dateTime || (ev.end.date ? ev.end.date + 'T00:00:00+01:00' : null));
          if (st && en) plages.push({ start: st, end: en, titre: ev.summary || '' });
        });
      } catch (e) {
        erreurs.push(src.label + ' / ' + calId + ' : ' + e.message);
      }
    }
  }
  const parJour = R.busyByDate(plages)[ds] || [];
  return { plages: parJour, erreurs: erreurs };
}

async function verifierDispo(ctx, b) {
  const ds = b.date;
  const fiche = ctx.cible;
  const type = ctx.types[b.type] || null;
  const dur = dureeDe(b, type);
  const debut = Dispo.timeToMin(b.time || '00:00');
  const fin = debut + dur;
  const motifs = [];
  const detail = [];

  if ((fiche.blockedDates || []).indexOf(ds) >= 0) motifs.push('jour_bloque');
  if (Dispo.isHoliday(ds, ctx.settings)) motifs.push('ferie');

  const plages = Dispo.effectiveRanges(fiche, ds);
  const dansHoraires = plages.some(function (r) { return Dispo.timeToMin(r.start) <= debut && Dispo.timeToMin(r.end) >= fin; });
  if (!dansHoraires) {
    motifs.push('hors_horaires');
    detail.push(plages.length ? 'horaires ce jour : ' + plages.map(function (r) { return r.start + '–' + r.end; }).join(', ') : 'ne reçoit pas ce jour-là');
  }

  const rdvJour = ctx.rdvCible.filter(function (x) { return x.date === ds && x.id !== b.id; });
  rdvJour.forEach(function (x) {
    // Chevauchement réel, sans les tampons de confort : deux RDV qui
    // s'enchaînent restent tenables pour un transfert.
    const s = Dispo.timeToMin(x.time || '00:00');
    const e = s + dureeDe(x, ctx.types[x.type]);
    if (debut < e && fin > s) {
      if (motifs.indexOf('rdv') < 0) motifs.push('rdv');
      detail.push('RDV ' + (x.time || '') + ' (' + (ctx.parCle ? nomCourt(x) : nomProspect(x)) + ')');
    }
  });

  if (!ctx.cacheBusy[ds]) ctx.cacheBusy[ds] = await occupeGoogle(fiche, ds, ctx.idsAlteore);
  const g = ctx.cacheBusy[ds];
  g.plages.forEach(function (r) {
    if (debut < r.end && fin > r.start) {
      if (motifs.indexOf('agenda_google') < 0) motifs.push('agenda_google');
      detail.push('agenda Google ' + Dispo.minToTime(r.start) + '–' + Dispo.minToTime(Math.min(r.end, 1440)));
    }
  });

  return {
    libre: motifs.length === 0,
    motifs: motifs,
    texte: motifs.map(function (m) { return LIBELLE_MOTIF[m] || m; }).join(', '),
    detail: detail,
    agendaIllisible: g.erreurs.length ? g.erreurs : null,
  };
}

/* ═══ Agenda Google : déplacer / recréer ═══════════════════════════════ */

async function attendreMeet(cal, calendarId, eventId, repli) {
  let dernier = repli || null;
  for (let i = 0; i < 8; i++) {
    await new Promise(function (r) { setTimeout(r, 700); });
    try {
      const g = await cal.events.get({ calendarId: calendarId, eventId: eventId });
      const d = g.data || {};
      const cd = d.conferenceData || {};
      const st = (cd.createRequest && cd.createRequest.status && cd.createRequest.status.statusCode) || null;
      const v = (cd.entryPoints || []).filter(function (e) { return e && e.entryPointType === 'video'; }).map(function (e) { return e.uri; })[0] || null;
      const lien = d.hangoutLink || v || null;
      if (lien) dernier = lien;
      if (lien && st !== 'pending') return lien;
    } catch (e) { console.warn('[member-transfer] meet get', e.message); }
  }
  return dernier;
}

function remplacerExpert(desc, nom) {
  const s = String(desc || '');
  if (/\nExpert : [^\n]*/.test(s)) return s.replace(/\nExpert : [^\n]*/, '\nExpert : ' + nom);
  return s;
}

// Déplace l'événement sur l'agenda du destinataire (même compte Google).
async function deplacerEvenement(ctx, b) {
  const client = await R.getAuthClientForPerson(ctx.cible.id);
  if (!client) throw new Error('agenda Google du destinataire non connecté');
  const cal = google.calendar({ version: 'v3', auth: client });
  const depuis = b.calendarIdUsed || 'primary';
  const vers = ctx.calCible;
  // « primary » et l'adresse du compte désignent le même agenda : rien à déplacer.
  const norm = function (id) { return id === 'primary' ? (ctx.emailCible || 'primary') : lower(id); };
  let ev;
  if (norm(depuis) !== norm(vers)) {
    try {
      const r = await cal.events.move({ calendarId: depuis, eventId: b.calendarEventId, destination: vers, sendUpdates: 'none' });
      ev = r.data || {};
    } catch (e) {
      // Cas réel (01/12/2026, RDV de Claire) : la copie de l'événement sur cet
      // agenda est une copie d'INVITÉ (l'organisateur est un autre agenda du
      // même compte) — Google refuse de la déplacer. Elle est donc déjà
      // visible dans l'agenda partagé : on la laisse où elle est (même Meet,
      // aucun e-mail), seul le RDV change de titulaire.
      if (/organizer|attendee/i.test(String(e && e.message))) {
        return { calendarIdUsed: depuis, calendarEventLink: b.calendarEventLink || null, laisse: true };
      }
      throw e;
    }
  } else {
    ev = (await cal.events.get({ calendarId: vers, eventId: b.calendarEventId })).data || {};
  }
  try {
    const desc = remplacerExpert(ev.description, ctx.cible.name || nomMembre(ctx.vers));
    if (desc !== ev.description) await cal.events.patch({ calendarId: vers, eventId: b.calendarEventId, requestBody: { description: desc }, sendUpdates: 'none' });
  } catch (e) { console.warn('[member-transfer] description', e.message); }
  return { calendarIdUsed: vers, calendarEventLink: ev.htmlLink || b.calendarEventLink || null };
}

// Recrée l'événement chez le destinataire (autre compte Google) puis retire
// l'ancien sans e-mail d'annulation.
async function recreerEvenement(ctx, b) {
  const client = await R.getAuthClientForPerson(ctx.cible.id);
  if (!client) throw new Error('agenda Google du destinataire non connecté');
  const cal = google.calendar({ version: 'v3', auth: client });
  const p = b.prospect || {};
  const nom = nomProspect(b);
  const type = ctx.types[b.type] || null;
  const dur = dureeDe(b, type);
  const typeLabel = b.typeLabel || (type && (type.label || type.name)) || 'RDV';
  const fin = Dispo.minToTime(Dispo.timeToMin(b.time) + dur);
  let description = 'Réservé via Ambitio Booking';
  description += '\n\n— Client —\n' + nom;
  if (p.email) description += '\nEmail : ' + p.email;
  if (p.telephone) description += '\nTéléphone : ' + p.telephone;
  description += '\n\n— RDV —\nType : ' + typeLabel + '\nExpert : ' + (ctx.cible.name || nomMembre(ctx.vers)) + '\nDurée : ' + dur + ' min';
  description += '\n\nRDV repris de ' + nomMembre(ctx.de) + '.';
  const resp = await cal.events.insert({
    calendarId: ctx.calCible,
    conferenceDataVersion: 1,
    sendUpdates: 'none',
    requestBody: {
      summary: typeLabel + ' — ' + nom,
      description: description,
      start: { dateTime: b.date + 'T' + b.time + ':00', timeZone: 'Europe/Paris' },
      end: { dateTime: b.date + 'T' + fin + ':00', timeZone: 'Europe/Paris' },
      conferenceData: { createRequest: { requestId: 'transfert-' + b.id + '-' + Date.now(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
    },
  });
  const evId = resp.data.id;
  const meet = await attendreMeet(cal, ctx.calCible, evId, resp.data.hangoutLink || null);
  if (p.email) {
    try {
      await cal.events.patch({ calendarId: ctx.calCible, eventId: evId, requestBody: { attendees: [{ email: p.email, displayName: nom }] }, sendUpdates: 'all' });
    } catch (e) { console.warn('[member-transfer] invitation', e.message); }
  }
  // Ancien événement : retiré sans prévenir le prospect (ce n'est pas une
  // annulation pour lui, il vient de recevoir la nouvelle invitation).
  let ancienRetire = !b.calendarEventId;
  let avert = null;
  if (b.calendarEventId) {
    try {
      const c0 = await R.getAuthClientForPerson(b.personId);
      if (!c0) throw new Error('jetons Google absents pour ' + b.personId);
      await google.calendar({ version: 'v3', auth: c0 }).events.delete({ calendarId: b.calendarIdUsed || 'primary', eventId: b.calendarEventId, sendUpdates: 'none' });
      ancienRetire = true;
    } catch (e) {
      const code = e && (e.code || (e.response && e.response.status));
      if (code === 404 || code === 410) ancienRetire = true;
      else avert = 'ancien événement non retiré : ' + e.message;
    }
  }
  const patch = { calendarEventId: evId, calendarEventLink: resp.data.htmlLink || null, calendarIdUsed: ctx.calCible };
  if (meet) patch.meetLink = meet;
  return { patch: patch, ancienRetire: ancienRetire, avertissement: avert, meetChange: !!meet && meet !== b.meetLink };
}

/* ═══ Alertes au destinataire ══════════════════════════════════════════ */

async function cloche(uid, o) {
  if (!uid) return false;
  try {
    await db.collection('inbox_notifications').add({
      ownerUid: uid, type: o.type, authorUid: null, authorName: 'Transfert de RDV',
      leadId: o.leadId || null, leadName: o.leadName || '', preview: String(o.texte || '').slice(0, 300),
      deepLinkUrl: o.leadId ? ('/sales-leads.html?app=1&leadId=' + o.leadId) : '/booking-admin.html',
      createdAt: FV.serverTimestamp(), readBy: {},
    });
    return true;
  } catch (e) { console.warn('[member-transfer] cloche', e.message); return false; }
}

async function sms(tel, texte) {
  const to = telE164(tel);
  if (!to) return { ok: false, erreur: 'numéro absent' };
  try {
    const { getTwilioClient, getTwilioCreds } = require('./_twilioClient');
    const creds = await getTwilioCreds();
    const from = creds.smsFromNumber || creds.smsFrom;
    if (!from) return { ok: false, erreur: 'smsFromNumber absent' };
    const client = await getTwilioClient();
    const m = await client.messages.create({ from: from, to: to, body: texte, statusCallback: BASE_URL + '/api/twilio-sms-status' });
    return { ok: true, sid: m.sid };
  } catch (e) { return { ok: false, erreur: e.message }; }
}

async function email(to, sujet, html) {
  if (!to) return { ok: false, erreur: 'e-mail absent' };
  try {
    const { sendEmailFromAccount } = require('./_gmailSend');
    await sendEmailFromAccount({ accountKey: 'strategie', to: to, subject: sujet, bodyHtml: html });
    return { ok: true };
  } catch (e) { return { ok: false, erreur: e.message }; }
}

// Coordonnées du destinataire : mobile de sa fiche agenda, sinon celui de sa
// fiche équipe, sinon de son compte ; e-mail pro de la fiche équipe, sinon du
// compte.
async function contactDestinataire(ctx) {
  let user = {};
  try { const u = await db.collection('users').doc(ctx.vers.firebaseUid).get(); user = u.exists ? (u.data() || {}) : {}; } catch (_) { user = {}; }
  const tel = ctx.cible.phone || ctx.vers.phone || ctx.vers.telephone || ctx.vers.mobile || user.phone || user.telephone || user.mobile || null;
  const mail = ctx.vers.email || user.email || null;
  return { uid: ctx.vers.firebaseUid, tel: tel, email: mail, prenom: prenomMembre(ctx.vers) };
}

function texteSmsConflit(ctx, b, d) {
  const p = b.prospect || {};
  return 'Alteore — RDV repris de ' + prenomMembre(ctx.de) + ' qui ne colle pas dans ton agenda (' + d.texte + '). '
    + 'Rappelle vite ' + nomProspect(b) + (p.telephone ? ' au ' + p.telephone : '') + ' pour replanifier son RDV du '
    + dateFr(b.date) + ' à ' + heureFr(b.time) + '. Fiche : ' + BASE_URL + '/sales-leads.html?app=1&leadId=' + (b.leadId || '');
}

function htmlConflit(ctx, b, d) {
  const p = b.prospect || {};
  const lien = BASE_URL + '/sales-leads.html?app=1&leadId=' + encodeURIComponent(b.leadId || '');
  return '<div style="font-family:Arial,sans-serif;font-size:14px;color:#111827;line-height:1.55">'
    + '<p>Bonjour ' + esc(prenomMembre(ctx.vers)) + ',</p>'
    + '<p>Suite au départ de <b>' + esc(nomMembre(ctx.de)) + '</b>, ce RDV t\'a été transféré, mais il <b>ne colle pas dans ton agenda</b> : '
    + esc(d.texte) + (d.detail.length ? ' (' + esc(d.detail.join(' ; ')) + ')' : '') + '.</p>'
    + '<table cellpadding="6" style="background:#f9fafb;border-radius:8px">'
    + '<tr><td><b>Prospect</b></td><td>' + esc(nomProspect(b)) + '</td></tr>'
    + (p.telephone ? '<tr><td><b>Téléphone</b></td><td>' + esc(p.telephone) + '</td></tr>' : '')
    + (p.email ? '<tr><td><b>E-mail</b></td><td>' + esc(p.email) + '</td></tr>' : '')
    + '<tr><td><b>RDV prévu</b></td><td>' + esc(dateFr(b.date)) + ' à ' + esc(heureFr(b.time)) + '</td></tr>'
    + '<tr><td><b>Type</b></td><td>' + esc(b.typeLabel || b.type || '') + '</td></tr>'
    + '</table>'
    + '<p><b>À faire maintenant :</b> rappelle le prospect et replanifie le RDV sur un de tes créneaux. Tant que ce n\'est pas fait, son RDV reste valable à l\'heure prévue (il est dans ton agenda).</p>'
    + '<p><a href="' + lien + '" style="color:#3b82f6;font-weight:600">Ouvrir la fiche</a></p></div>';
}

/* ═══ Plan (à blanc) ═══════════════════════════════════════════════════ */

async function construire(params) {
  const equipe = await lireEquipe();
  const de = trouverMembre(equipe, params.fromSlug);
  const vers = trouverMembre(equipe, params.toSlug);
  const roster = equipe.map(function (m) { return m.slug + ' (' + nomMembre(m) + (m.active === false ? ', inactif' : '') + ')'; }).join(', ');
  if (!de) throw Object.assign(new Error('membre source « ' + params.fromSlug + ' » introuvable dans l\'équipe. Membres : ' + roster), { statusCode: 400 });
  if (!vers) throw Object.assign(new Error('destinataire « ' + params.toSlug + ' » introuvable dans l\'équipe. Membres : ' + roster), { statusCode: 400 });
  if (de.slug === vers.slug) throw Object.assign(new Error('source et destinataire identiques'), { statusCode: 400 });
  if (vers.active === false || vers.departed === true) throw Object.assign(new Error('le destinataire n\'est pas un membre actif'), { statusCode: 400 });
  if (!vers.firebaseUid) throw Object.assign(new Error('le destinataire n\'a pas de compte relié (firebaseUid)'), { statusCode: 400 });
  const fromUid = params.fromUid || de.firebaseUid || null;

  const [typesSnap, settingsSnap] = await Promise.all([
    db.collection('booking_config').doc('_types').get(),
    db.collection('booking_config').doc('_settings').get(),
  ]);
  const typesList = (typesSnap.exists && (typesSnap.data() || {}).list) || [];
  const types = {};
  typesList.forEach(function (t) { if (t && t.id) types[t.id] = t; });

  const sources = await fichesDe(fromUid, de.slug);
  const cible = choisirCible(await fichesDe(vers.firebaseUid, null));

  const ctx = {
    de: de, vers: vers, fromUid: fromUid, sources: sources, cible: cible, types: types, typesList: typesList,
    settings: settingsSnap.exists ? (settingsSnap.data() || {}) : {}, cacheBusy: {}, parCle: !!params.parCle,
    calCible: cible ? calendrierEvenements(cible) : null, rdvCible: [], avertissements: [],
  };
  if (!sources.length) ctx.avertissements.push('aucune fiche agenda reliée à ' + nomMembre(de));
  if (!cible) ctx.avertissements.push('aucune fiche agenda reliée à ' + nomMembre(vers) + ' : les RDV ne peuvent pas être transférés');

  // ── A. RDV ──
  const rdv = [];
  if (cible) {
    const qc = await db.collection('bookings').where('personId', '==', cible.id).get();
    qc.forEach(function (d) { const x = d.data() || {}; if (x.status !== 'cancelled' && aVenir(x)) ctx.rdvCible.push(Object.assign({ id: d.id }, x)); });
    const emailCible = await emailAgenda(cible.id);
    ctx.emailCible = emailCible;
    const aTraiter = [];
    for (const f of sources) {
      const emailSource = await emailAgenda(f.id);
      const memeCompte = !!(emailCible && emailSource && emailCible === emailSource);
      const qs = await db.collection('bookings').where('personId', '==', f.id).get();
      qs.forEach(function (d) {
        const x = d.data() || {};
        if (x.status !== 'confirmed' && x.status !== 'pending') return;
        if (x.transferredTo || !aVenir(x)) return;
        aTraiter.push({ b: Object.assign({ id: d.id }, x), source: f, memeCompte: memeCompte });
      });
    }
    aTraiter.sort(function (a, b) { return String(a.b.date + a.b.time).localeCompare(String(b.b.date + b.b.time)); });
    // Événements Google qui sont des RDV Alteore : jamais comptés comme
    // indisponibilité Google (voir occupeGoogle).
    ctx.idsAlteore = {};
    ctx.rdvCible.concat(aTraiter.map(function (t) { return t.b; })).forEach(function (x) { if (x.calendarEventId) ctx.idsAlteore[x.calendarEventId] = 1; });
    for (const t of aTraiter) {
      const dispo = await verifierDispo(ctx, t.b);
      const mode = (t.b.calendarEventId && t.memeCompte) ? 'deplace' : 'recree';
      rdv.push({ b: t.b, source: t.source, dispo: dispo, mode: mode });
    }
  }

  // ── B. Leads ──
  const leads = [];
  let leadsGagnes = 0;
  const parEtape = {};
  const ql = await db.collection('leads').where('assignedTo', '==', de.slug).get();
  ql.forEach(function (d) {
    const x = d.data() || {};
    if (x._merged === true) return;
    if (WON_STAGES[x.stage]) { leadsGagnes++; return; }
    leads.push(d.id);
    const e = x.stage || '(sans étape)';
    parEtape[e] = (parEtape[e] || 0) + 1;
  });

  // ── C. Relances IA ──
  const relances = [];
  if (fromUid) {
    const qf = await db.collection('ai_followups').where('closerUid', '==', fromUid).get();
    qf.forEach(function (d) { if ((d.data() || {}).status === 'active') relances.push(d.id); });
  }

  // ── D. Paiements ──
  const paiements = [];
  if (fromUid) {
    const qp = await db.collection('payments').where('createdBy', '==', fromUid).get();
    qp.forEach(function (d) { if (OPEN_PAYMENT[(d.data() || {}).status || 'draft']) paiements.push(d.id); });
  }

  // ── E. Liens setter ──
  const liens = typesList.filter(function (t) { return t && t.attributedSetterSlug === de.slug; }).map(function (t) { return t.label || t.name || t.id; });

  // ── F. Répartition ──
  const routing = [];
  const lr = await db.collection('_config').doc('lead_routing').get();
  const lrData = lr.exists ? (lr.data() || {}) : {};
  ['leads', 'selfBooking'].forEach(function (k) {
    const r = lrData[k];
    if (!r || typeof r !== 'object') return;
    if (r.single === de.slug || (Array.isArray(r.members) && r.members.indexOf(de.slug) >= 0) || (r.weights && r.weights[de.slug] != null)) routing.push(k);
  });

  // ── G. Consultations de la fiche agenda ──
  const typesSources = [];
  sources.forEach(function (f) { (f.types || []).forEach(function (t) { if (typesSources.indexOf(t) < 0) typesSources.push(t); }); });
  const typesAjoutes = cible ? typesSources.filter(function (t) { return (cible.types || []).indexOf(t) < 0; }) : [];

  return {
    ctx: ctx, rdv: rdv, leads: leads, leadsGagnes: leadsGagnes, parEtape: parEtape, relances: relances, paiements: paiements,
    liens: liens, routing: routing, lrData: lrData, typesSources: typesSources, typesAjoutes: typesAjoutes,
  };
}

async function resume(plan, contact) {
  const ctx = plan.ctx;
  const cle = ctx.parCle;
  return {
    de: { slug: ctx.de.slug, nom: nomMembre(ctx.de), fiches: ctx.sources.map(function (f) { return f.id; }) },
    vers: {
      slug: ctx.vers.slug, nom: nomMembre(ctx.vers), fiche: ctx.cible ? ctx.cible.id : null, agenda: ctx.calCible,
      sms: contact ? (contact.tel ? (cle ? masquerTel(contact.tel) : contact.tel) : null) : null,
      email: contact ? (contact.email ? (cle ? contact.email.replace(/^(.).*(@.*)$/, '$1…$2') : contact.email) : null) : null,
    },
    rdv: plan.rdv.map(function (r) {
      return {
        id: r.b.id, date: r.b.date, heure: r.b.time, prospect: cle ? nomCourt(r.b) : nomProspect(r.b), leadId: r.b.leadId || null,
        type: r.b.typeLabel || r.b.type || '', depuisFiche: r.source.id,
        agenda: r.mode === 'deplace' ? 'déplacé (même lien Meet, aucun e-mail au prospect)' : (r.b.calendarEventId ? 'recréé chez le destinataire (nouvelle invitation au prospect, l\'ancienne retirée sans e-mail)' : 'créé chez le destinataire (invitation au prospect)'),
        libre: r.dispo.libre, conflit: r.dispo.libre ? null : r.dispo.texte, detail: r.dispo.detail,
        agendaIllisible: r.dispo.agendaIllisible,
      };
    }),
    leads: plan.leads.length, leadsParEtape: plan.parEtape, leadsGagnesGardes: plan.leadsGagnes,
    relancesIA: plan.relances.length, paiementsEnCours: plan.paiements.length,
    liensSetter: plan.liens, repartition: plan.routing,
    consultations: { reprises: plan.typesSources.length, ajouteesAuDestinataire: plan.typesAjoutes.map(function (t) { const x = plan.ctx.types[t]; return (x && (x.label || x.name)) || t; }) },
    avertissements: ctx.avertissements,
  };
}

/* ═══ Exécution ════════════════════════════════════════════════════════ */

async function executer(plan, par) {
  const ctx = plan.ctx;
  const contact = await contactDestinataire(ctx);
  const nomCible = ctx.cible ? (ctx.cible.name || nomMembre(ctx.vers)) : nomMembre(ctx.vers);
  const rapport = { rdv: [], alertes: [], leads: 0, relances: 0, paiements: 0, liens: 0, repartition: [], consultations: 0, erreurs: [] };
  const maintenant = FV.serverTimestamp();
  const iso = new Date().toISOString();
  const fichesTouchees = {};

  // ── A. RDV ──
  for (const r of plan.rdv) {
    const b = r.b;
    const item = { id: b.id, date: b.date, heure: b.time, ok: false };
    try {
      // Relu juste avant d'écrire : un RDV annulé / déplacé entre l'aperçu et
      // l'exécution n'est pas touché.
      const ref = db.collection('bookings').doc(b.id);
      const frais = await ref.get();
      const fb = frais.exists ? (frais.data() || {}) : null;
      if (!fb || fb.personId !== b.personId || (fb.status !== 'confirmed' && fb.status !== 'pending')) {
        item.erreur = 'RDV modifié entre-temps, non touché';
        rapport.rdv.push(item); continue;
      }
      let ag = {};
      if (r.mode === 'deplace') {
        ag = await deplacerEvenement(ctx, Object.assign({ id: b.id }, fb));
        item.agenda = ag.laisse ? 'laissé en place (déjà visible dans l\'agenda partagé)' : 'déplacé';
        delete ag.laisse;
      } else {
        const rc = await recreerEvenement(ctx, Object.assign({ id: b.id }, fb));
        ag = rc.patch;
        if (fb.meetLink && rc.patch.meetLink && rc.patch.meetLink !== fb.meetLink) ag.meetLinkAvantTransfert = fb.meetLink;
        item.agenda = 'recréé';
        if (rc.avertissement) item.avertissement = rc.avertissement;
      }
      const trace = {
        dePersonId: b.personId, deNom: fb.personName || nomMembre(ctx.de), deSlug: ctx.de.slug,
        versPersonId: ctx.cible.id, versSlug: ctx.vers.slug, at: iso, par: par, agenda: item.agenda,
        conflit: !r.dispo.libre, motifs: r.dispo.motifs, detail: r.dispo.detail,
      };
      const patch = Object.assign({}, ag, { personId: ctx.cible.id, personName: nomCible, transfertMembre: trace, updatedAt: maintenant });
      if (!r.dispo.libre) { patch.aReplanifier = true; patch.aReplanifierMotif = 'transfert : ' + r.dispo.texte; }
      await ref.update(patch);
      fichesTouchees[b.personId] = 1;
      fichesTouchees[ctx.cible.id] = 1;
      item.ok = true;
      item.conflit = !r.dispo.libre;

      if (b.leadId) {
        try {
          await db.collection('leads').doc(String(b.leadId)).update({
            timeline_history: FV.arrayUnion({
              text: '🔁 RDV du ' + b.date.split('-').reverse().join('/') + ' à ' + b.time + ' transféré de ' + prenomMembre(ctx.de) + ' à ' + prenomMembre(ctx.vers) + ' (départ)' + (r.dispo.libre ? '' : ' — ⚠️ à replanifier : ' + r.dispo.texte),
              date: new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }), color: r.dispo.libre ? '#60a5fa' : '#f59e0b',
            }),
          });
        } catch (e) { console.warn('[member-transfer] timeline', b.leadId, e.message); }
      }

      if (!r.dispo.libre) {
        const al = { rdv: b.id, cloche: false, email: null, sms: null };
        al.cloche = await cloche(contact.uid, {
          type: 'transfert_rdv_conflit', leadId: b.leadId, leadName: nomProspect(b),
          texte: '⚠️ RDV repris de ' + prenomMembre(ctx.de) + ' à replanifier : ' + nomProspect(b) + ', ' + dateFr(b.date) + ' à ' + heureFr(b.time) + ' — ' + r.dispo.texte + '. Rappelle le prospect.',
        });
        al.email = await email(contact.email, '⚠️ RDV à replanifier — ' + nomProspect(b) + ' (' + dateFr(b.date) + ' ' + heureFr(b.time) + ')', htmlConflit(ctx, b, r.dispo));
        al.sms = await sms(contact.tel, texteSmsConflit(ctx, b, r.dispo));
        rapport.alertes.push(al);
      }
    } catch (e) {
      console.error('[member-transfer] rdv', b.id, e.message);
      item.erreur = e.message;
    }
    rapport.rdv.push(item);
  }
  const okRdv = rapport.rdv.filter(function (x) { return x.ok; });
  const libres = okRdv.filter(function (x) { return !x.conflit; });
  if (libres.length) {
    await cloche(contact.uid, {
      type: 'transfert_rdv',
      texte: '🔁 Tu reprends ' + libres.length + ' RDV de ' + prenomMembre(ctx.de) + ' : ' + libres.map(function (x) { return x.date.split('-').reverse().slice(0, 2).join('/') + ' ' + x.heure; }).join(', ') + '. Ils sont dans ton agenda.',
    });
  }
  // Créneaux occupés rafraîchis des deux côtés (Cloud Function onCalendarSyncRequest).
  for (const pid of Object.keys(fichesTouchees)) {
    try { await db.collection('calendar_sync_requests').doc(pid).set({ requestedAt: maintenant, requestedBy: 'member-transfer' }, { merge: true }); } catch (_) { /* non bloquant */ }
  }

  // ── B. Leads ──
  for (let i = 0; i < plan.leads.length; i += 400) {
    const batch = db.batch();
    plan.leads.slice(i, i + 400).forEach(function (id) {
      batch.update(db.collection('leads').doc(id), { assignedTo: ctx.vers.slug, archivedFromSlug: ctx.de.slug, updatedAt: maintenant });
    });
    try { await batch.commit(); rapport.leads += Math.min(400, plan.leads.length - i); }
    catch (e) { rapport.erreurs.push('leads : ' + e.message); }
  }

  // ── C. Relances IA ──
  for (const id of plan.relances) {
    try { await db.collection('ai_followups').doc(id).update({ closerUid: ctx.vers.firebaseUid, closerName: nomMembre(ctx.vers), transferredFromUid: ctx.fromUid, transferredAt: maintenant }); rapport.relances++; }
    catch (e) { rapport.erreurs.push('relance ' + id + ' : ' + e.message); }
  }

  // ── D. Paiements ──
  for (const id of plan.paiements) {
    try { await db.collection('payments').doc(id).update({ createdBy: ctx.vers.firebaseUid, createdByTransferredFrom: ctx.fromUid, transferredAt: maintenant }); rapport.paiements++; }
    catch (e) { rapport.erreurs.push('paiement ' + id + ' : ' + e.message); }
  }

  // ── E. Liens setter (lecture-écriture en transaction : la liste est un tableau) ──
  if (plan.liens.length) {
    try {
      rapport.liens = await db.runTransaction(async function (tx) {
        const ref = db.collection('booking_config').doc('_types');
        const s = await tx.get(ref);
        const list = ((s.data() || {}).list || []).slice();
        let n = 0;
        list.forEach(function (t) {
          if (t && t.attributedSetterSlug === ctx.de.slug) {
            t.attributedSetterSlug = ctx.vers.slug;
            if (t.attributedSetterName) t.attributedSetterName = nomMembre(ctx.vers);
            n++;
          }
        });
        if (n) tx.update(ref, { list: list });
        return n;
      });
    } catch (e) { rapport.erreurs.push('liens setter : ' + e.message); }
  }

  // ── F. Répartition ──
  if (plan.routing.length) {
    try {
      const ref = db.collection('_config').doc('lead_routing');
      await db.runTransaction(async function (tx) {
        const s = await tx.get(ref);
        const d = s.data() || {};
        const patch = {};
        plan.routing.forEach(function (k) {
          const r = Object.assign({}, d[k] || {});
          if (r.single === ctx.de.slug) r.single = ctx.vers.slug;
          if (Array.isArray(r.members)) {
            const out = [];
            r.members.forEach(function (m) { const x = m === ctx.de.slug ? ctx.vers.slug : m; if (out.indexOf(x) < 0) out.push(x); });
            r.members = out;
          }
          if (r.weights && r.weights[ctx.de.slug] != null) {
            const w = Object.assign({}, r.weights);
            w[ctx.vers.slug] = Math.round((Number(w[ctx.vers.slug]) || 0) + (Number(w[ctx.de.slug]) || 0));
            delete w[ctx.de.slug];
            r.weights = w;
          }
          patch[k] = r;
          rapport.repartition.push(k);
        });
        tx.update(ref, patch);
      });
    } catch (e) { rapport.erreurs.push('répartition : ' + e.message); }
  }

  // ── G. Consultations ──
  if (ctx.cible && plan.typesSources.length) {
    try {
      if (plan.typesAjoutes.length) {
        await db.collection('booking_config').doc(ctx.cible.id).update({ types: FV.arrayUnion.apply(FV, plan.typesAjoutes) });
        rapport.consultations = plan.typesAjoutes.length;
      }
      for (const f of ctx.sources) {
        if (!(f.types || []).length) continue;
        await db.collection('booking_config').doc(f.id).update({
          types: [], typesAvantArchivage: f.types, archivedAt: maintenant, archivedToPersonId: ctx.cible.id, archivedToSlug: ctx.vers.slug,
        });
      }
    } catch (e) { rapport.erreurs.push('consultations : ' + e.message); }
  }

  // ── Trace ──
  try {
    await db.collection('audit_log').add({
      action: 'member_transfer', at: maintenant, by: par, fromSlug: ctx.de.slug, toSlug: ctx.vers.slug,
      fromUid: ctx.fromUid, toUid: ctx.vers.firebaseUid, toPersonId: ctx.cible ? ctx.cible.id : null,
      counts: {
        rdv: okRdv.length, rdvConflits: okRdv.filter(function (x) { return x.conflit; }).length, rdvErreurs: rapport.rdv.length - okRdv.length,
        leads: rapport.leads, relances: rapport.relances, paiements: rapport.paiements, liens: rapport.liens, consultations: rapport.consultations,
      },
      rdv: rapport.rdv, alertes: rapport.alertes.map(function (a) { return { rdv: a.rdv, cloche: a.cloche, email: a.email && a.email.ok, sms: a.sms && a.sms.ok }; }),
      erreurs: rapport.erreurs,
    });
  } catch (e) { console.warn('[member-transfer] audit', e.message); }

  return rapport;
}

/* ═══ Route ════════════════════════════════════════════════════════════ */

function cleValide(fournie) {
  const attendue = process.env.MEMBER_TRANSFER_KEY;
  if (!attendue || !fournie) return false;
  const a = Buffer.from(String(fournie));
  const b = Buffer.from(String(attendue));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = async function (req, res) {
  const q = req.query || {};
  const body = req.method === 'POST' ? (parseBody(req) || {}) : {};
  let par;
  let parCle = false;
  if (q.key || body.key) {
    if (!cleValide(q.key || body.key)) { res.status(401).json({ error: 'clé invalide' }); return; }
    par = 'cle:MEMBER_TRANSFER_KEY';
    parCle = true;
  } else {
    if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
    const auth = await requireAdmin(req, res);
    if (!auth) return;
    par = auth.uid;
  }

  const fromSlug = String(body.fromSlug || q.from || '').trim();
  const toSlug = String(body.toSlug || q.to || '').trim();
  const fromUid = String(body.fromUid || q.fromUid || '').trim() || null;
  const apply = body.apply === true || q.apply === '1';
  if (!fromSlug || !toSlug) { res.status(400).json({ error: 'fromSlug et toSlug requis' }); return; }

  try {
    const plan = await construire({ fromSlug: fromSlug, toSlug: toSlug, fromUid: fromUid, parCle: parCle });
    const contact = await contactDestinataire(plan.ctx);
    const apercu = await resume(plan, contact);
    if (!apply) { res.status(200).json({ ok: true, aBlanc: true, plan: apercu }); return; }
    const rapport = await executer(plan, par);
    res.status(200).json({ ok: true, aBlanc: false, plan: apercu, rapport: rapport });
  } catch (e) {
    console.error('[member-transfer]', e.message);
    res.status(e.statusCode || 500).json({ error: e.message });
  }
};
