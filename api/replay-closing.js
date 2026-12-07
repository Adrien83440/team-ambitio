// ============================================================================
// api/replay-closing.js — module « Replay closing » (sales + admin)
// ----------------------------------------------------------------------------
// Sert la page admin-replay-closing.html : liste des appels de closing avec
// le client rattaché, replay chapitré (vidéo + chapitres + transcription
// cliquable), édition des chapitres, import à la demande. Sert aussi de cron
// d'import nocturne.
//
// URL  : /api/replay-closing
// Auth : • Bearer <ID token Firebase> d'un ADMIN ou d'un SALES (page) —
//          les sales n'ont que la consultation (list, get), et seulement
//          sur les RDV de closing (17/10/2026) ; tout le reste est admin.
//        • Bearer <CRON_SECRET> ou x-api-key: <CRON_SECRET> (cron / curl)
//
// ─── ACTIONS ──────────────────────────────────────────────────────────────
//   GET  ?action=list&days=60      appels de closing passés de la fenêtre
//   GET  ?action=get&id=<booking>  replay complet (chapitres + transcription
//                                  + URL vidéo signée)
//   ↑ sales + admin   ↓ admin uniquement
//   POST { action:'import', id }             importe / réimporte un appel
//   POST { action:'chapters', id, chapters } enregistre les chapitres édités
//   POST { action:'regen', id }              régénère les chapitres par l'IA
//   POST { action:'sync', days, max }        importe les appels pas encore
//                                            traités (bouton « Tout synchroniser »,
//                                            la page rappelle tant qu'il en reste)
//
// ─── CRON (CRON_SECRET) ───────────────────────────────────────────────────
//   GET  (sans action, ou action=sync)   importe les appels pas encore traités
//     days=<n>  fenêtre en jours (défaut 7, cap 30 — Google purge à 30 jours)
//     dry=1     liste ce qui serait importé, n'écrit RIEN, n'appelle pas l'IA
//     max=<n>   nombre max d'appels traités par passage (défaut 6)
//   Tous les jours à 04:30 UTC (après meet-recordings-sync) — voir vercel.json.
//
//   curl -H "x-api-key: <CRON_SECRET>" \
//     "https://team.alteore.com/api/replay-closing?action=sync&days=30&dry=1"
//
// La logique d'import vit dans _meetTranscript.js ; la vidéo est servie par
// replay-closing-video.js (URL signée, valable 6 h).
// ============================================================================

const crypto = require('crypto');
const { admin, db } = require('./_firebaseAdmin');
const { requireAuth } = require('./_verifyFirebaseAuth');
const MT = require('./_meetTranscript');

const QUERY_LIMIT = 1500;
const PAST_MARGIN_MS = 60 * 60000;  // le RDV doit être fini depuis ≥ 1 h
const VIDEO_TTL_MS = 6 * 3600000;
const SYNC_BUDGET_MS = 200000;      // on n'entame pas un import après ça

function parisTodayIso() {
  return new Intl.DateTimeFormat('fr-CA', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}
function isoAddDays(iso, delta) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function videoSig(id, exp) {
  return crypto.createHmac('sha256', String(process.env.CRON_SECRET || ''))
    .update('replay-video|' + id + '|' + exp).digest('hex');
}
function signedVideoUrl(id) {
  if (!process.env.CRON_SECRET) return null;
  const exp = Date.now() + VIDEO_TTL_MS;
  return '/api/replay-closing-video?id=' + encodeURIComponent(id) + '&exp=' + exp + '&sig=' + videoSig(id, exp);
}

function tsMs(v) {
  if (!v) return null;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v === 'number') return v;
  return null;
}

// Résumé d'un RDV pour la liste et l'en-tête du lecteur.
function bookingSummary(id, b) {
  const pr = b.prospect || {};
  const rp = b.replay || {};
  const fileId = rp.videoFileId || MT.driveFileIdFromUrl(b.meetRecordingUrl);
  return {
    id: id,
    date: b.date || null,
    time: b.time || null,
    duration: Number(b.duration) || null,
    clientName: MT.clientName(b),
    clientEmail: pr.email || null,
    leadId: b.leadId || null,
    closer: b.personName || b.expertName || null,
    typeLabel: b.typeLabel || b.type || null,
    outcome: b.outcome || null,
    status: b.status || 'confirmed',
    hasVideo: !!fileId,
    videoPending: !!rp.videoPending,
    hasMeetLink: !!MT.meetCodeFromLink(b.meetLink),
    replayStatus: rp.status || null,
    replayReason: rp.reason || null,
    durationSec: rp.durationSec || null,
    entriesCount: rp.entriesCount || 0,
    chaptersCount: (rp.chapters || []).length,
    importedAt: tsMs(rp.importedAt),
  };
}

async function closingBookings(days) {
  const todayIso = parisTodayIso();
  const startIso = isoAddDays(todayIso, -days);
  const snap = await db.collection('bookings')
    .where('date', '>=', startIso)
    .where('date', '<=', todayIso)
    .limit(QUERY_LIMIT)
    .get();
  const typeMap = await MT.loadTypeMap();
  const nowMs = Date.now();
  const out = [];
  snap.forEach(function (doc) {
    const b = doc.data() || {};
    if (!MT.isClosingBooking(b, typeMap)) return;
    if (MT.bookingEndMs(b) + PAST_MARGIN_MS > nowMs) return;
    out.push({ id: doc.id, b: b });
  });
  return { list: out, from: startIso, to: todayIso, truncated: snap.size >= QUERY_LIMIT };
}

// ─── Actions admin ───────────────────────────────────────────────────────
async function actionList(req, res) {
  const days = Math.min(Math.max(parseInt((req.query || {}).days, 10) || 60, 1), 365);
  const r = await closingBookings(days);
  const items = [];
  r.list.forEach(function (x) {
    const s = bookingSummary(x.id, x.b);
    // Un RDV annulé / no-show sans aucune trace d'enregistrement n'a rien à
    // montrer : on l'écarte pour ne garder que les appels réellement tenus.
    const st = x.b.status || 'confirmed';
    const held = st === 'confirmed' || st === 'completed';
    if (!held && !s.hasVideo && s.replayStatus !== 'ready') return;
    items.push(s);
  });
  items.sort(function (a, b) {
    const ka = (a.date || '') + ' ' + (a.time || ''), kb = (b.date || '') + ' ' + (b.time || '');
    return ka < kb ? 1 : (ka > kb ? -1 : 0);
  });
  const conn = await MT.connectionStatus();
  res.status(200).json({
    ok: true, items: items, window: { from: r.from, to: r.to }, truncated: r.truncated,
    google: conn, aiReady: !!process.env.ANTHROPIC_API_KEY,
  });
}

async function loadBooking(id) {
  const snap = await db.collection('bookings').doc(id).get();
  return snap.exists ? (snap.data() || {}) : null;
}

async function actionGet(req, res, auth) {
  const id = String((req.query || {}).id || '').trim();
  if (!id) { res.status(400).json({ ok: false, error: 'id_required' }); return; }
  const b = await loadBooking(id);
  if (!b) { res.status(404).json({ ok: false, error: 'booking_not_found' }); return; }
  // Un sales ne lit que des RDV de closing : pas de séance coaching ni
  // d'autre RDV ouvert en devinant un identifiant.
  if (auth.role !== 'admin' && !MT.isClosingBooking(b, await MT.loadTypeMap())) {
    res.status(404).json({ ok: false, error: 'booking_not_found' });
    return;
  }
  const rp = b.replay || {};
  const fileId = rp.videoFileId || MT.driveFileIdFromUrl(b.meetRecordingUrl);
  const entries = rp.status === 'ready' ? await MT.readEntries(id, rp.chunks) : [];
  res.status(200).json({
    ok: true,
    booking: bookingSummary(id, b),
    replay: {
      status: rp.status || null,
      reason: rp.reason || null,
      summary: rp.summary || '',
      chapters: rp.chapters || [],
      chaptersEdited: !!rp.chaptersEditedAt,
      chaptersError: rp.chaptersError || null,
      analysis: rp.analysis || null,
      analysisAt: rp.analysisAt || null,
      analysisError: rp.analysisError || null,
      speakers: rp.speakers || [],
      durationSec: rp.durationSec || null,
      // Durée filmée : les anciens imports n'avaient que durationSec, qui
      // valait alors la durée de la vidéo.
      videoDurationSec: rp.videoDurationSec || (rp.videoSize ? rp.durationSec || null : null),
      videoPending: !!rp.videoPending,
      videoError: rp.videoError || null,
    },
    entries: entries,
    video: {
      fileId: fileId || null,
      // Flux natif (saut instantané) : seulement si le compte Google connecté
      // a pu lire le fichier à l'import.
      streamUrl: fileId && rp.videoSize ? signedVideoUrl(id) : null,
      driveUrl: fileId ? 'https://drive.google.com/file/d/' + fileId + '/view' : (b.meetRecordingUrl || null),
    },
  });
}

async function actionImport(req, res, body) {
  const id = String(body.id || '').trim();
  if (!id) { res.status(400).json({ ok: false, error: 'id_required' }); return; }
  const b = await loadBooking(id);
  if (!b) { res.status(404).json({ ok: false, error: 'booking_not_found' }); return; }
  const r = await MT.importBooking(id, b, {});
  res.status(200).json({ ok: true, result: r });
}

async function actionChapters(req, res, body, auth) {
  const id = String(body.id || '').trim();
  if (!id) { res.status(400).json({ ok: false, error: 'id_required' }); return; }
  const b = await loadBooking(id);
  if (!b) { res.status(404).json({ ok: false, error: 'booking_not_found' }); return; }
  const rp = b.replay || {};
  const chapters = MT.cleanChapters(body.chapters, rp.durationSec);
  await db.collection('bookings').doc(id).set({ replay: {
    chapters: chapters,
    chaptersEditedAt: admin.firestore.FieldValue.serverTimestamp(),
    chaptersEditedBy: auth.uid,
  } }, { merge: true });
  res.status(200).json({ ok: true, chapters: chapters });
}

async function actionRegen(req, res, body, auth) {
  const id = String(body.id || '').trim();
  if (!id) { res.status(400).json({ ok: false, error: 'id_required' }); return; }
  const b = await loadBooking(id);
  if (!b) { res.status(404).json({ ok: false, error: 'booking_not_found' }); return; }
  const rp = b.replay || {};
  if (rp.status !== 'ready') { res.status(409).json({ ok: false, error: 'no_transcript' }); return; }
  const entries = await MT.readEntries(id, rp.chunks);
  if (!entries.length) { res.status(409).json({ ok: false, error: 'no_transcript' }); return; }
  const ai = await MT.generateChapters(entries, rp.speakers || [], {
    closer: b.personName || b.expertName || '', client: MT.clientName(b), durationSec: rp.durationSec,
    uid: auth.uid, bookingId: id,
  });
  // Les chapitres remplacés restent en base (chaptersPrev) : une régénération
  // ne fait jamais perdre un découpage retouché à la main.
  await db.collection('bookings').doc(id).set({ replay: {
    summary: ai.summary, chapters: ai.chapters, chaptersAi: ai.chapters,
    chaptersPrev: rp.chapters || [],
    chaptersModel: ai.model,
    chaptersGeneratedAt: admin.firestore.FieldValue.serverTimestamp(),
    chaptersEditedAt: null, chaptersEditedBy: null, chaptersError: null,
  } }, { merge: true });
  res.status(200).json({ ok: true, summary: ai.summary, chapters: ai.chapters });
}

// Analyse IA du closing (programme IA, Lot 2) : (re)lance l'analyse sur la
// transcription existante. Remplace aussi les objections de cet appel dans la
// bibliothèque (idempotent).
async function actionAnalyze(req, res, body, auth) {
  const id = String(body.id || '').trim();
  if (!id) { res.status(400).json({ ok: false, error: 'id_required' }); return; }
  const b = await loadBooking(id);
  if (!b) { res.status(404).json({ ok: false, error: 'booking_not_found' }); return; }
  const rp = b.replay || {};
  if (rp.status !== 'ready') { res.status(409).json({ ok: false, error: 'no_transcript' }); return; }
  const entries = await MT.readEntries(id, rp.chunks);
  if (!entries.length) { res.status(409).json({ ok: false, error: 'no_transcript' }); return; }
  const r = await require('./_aiClosing').analyzeClosing(id, b, MT.transcriptForAi(entries, rp.speakers || []), { uid: auth.uid });
  if (!r.ok) { res.status(200).json({ ok: false, error: r.error, message: require('./_ai').humanError(r.error) }); return; }
  res.status(200).json({ ok: true, analysis: r.analysis });
}

// ─── Cron : import des appels pas encore traités ─────────────────────────
// `q` = query string (cron) ou corps JSON (bouton de la page). La page peut
// remonter plus loin que 30 jours : au-delà, Google n'a plus les segments et
// l'appel ressort en « vidéo seule » (retrouvée dans le Drive) ou « rien ».
async function actionSync(req, res, q, maxDays, t0) {
  q = q || {};
  const days = Math.min(Math.max(parseInt(q.days, 10) || 7, 1), maxDays || 30);
  const dry = q.dry === '1' || q.dry === 'true' || q.dry === true;
  const max = Math.min(Math.max(parseInt(q.max, 10) || 6, 1), 25);
  // t0 : début de la requête quand le rattrapage des analyses a déjà pris du
  // temps avant (cron) — le budget de la synchro en est diminué d'autant.
  const started = t0 || Date.now();

  const r = await closingBookings(days);
  const out = {
    ok: true, dry: dry, window: { from: r.from, to: r.to },
    closings: r.list.length, eligible: 0, processed: 0,
    ready: 0, videoOnly: 0, pending: 0, none: 0, remaining: 0, errors: [], items: [],
  };

  // Appels déjà tentés pendant cette synchronisation (envoyés par la page) :
  // un appel « en attente de Google » reste éligible, il ne doit pas
  // repasser en boucle.
  const skip = {};
  (Array.isArray(q.skip) ? q.skip : []).forEach(function (id) { skip[String(id)] = true; });

  const todo = r.list.filter(function (x) {
    const b = x.b;
    if (skip[x.id]) return false;
    const st = b.status || 'confirmed';
    if (st !== 'confirmed' && st !== 'completed') return false;
    const rp = b.replay || {};
    // Un replay prêt repasse tant que Meet n'a pas publié la vidéo, ou si
    // ses chapitres sont à régénérer (générés sur une vidéo tronquée).
    if (rp.status === 'ready' && !rp.videoPending && !rp.chaptersStale) return false;
    if (rp.status === 'video_only' || rp.status === 'none') return false;
    if ((Number(rp.checks) || 0) >= MT.MAX_CHECKS) return false;
    return !!(MT.meetCodeFromLink(b.meetLink) || b.meetRecordingUrl);
  });
  out.eligible = todo.length;
  if (!todo.length) { res.status(200).json(out); return; }

  let g;
  try { g = await MT.getGoogle(); }
  catch (e) {
    out.ok = false;
    out.error = e.message;
    res.status(200).json(out);
    return;
  }

  for (const item of todo) {
    if (out.processed >= max || Date.now() - started > SYNC_BUDGET_MS) break;
    out.processed++;
    try {
      const x = await MT.importBooking(item.id, item.b, { dry: dry, google: g });
      out.items.push({
        id: item.id, date: item.b.date, client: MT.clientName(item.b),
        status: x.status, reason: x.reason || null, entries: x.entries || 0, chapters: x.chapters || 0,
      });
      if (x.status === 'ready') out.ready++;
      else if (x.status === 'video_only') out.videoOnly++;
      else if (x.status === 'pending') out.pending++;
      else out.none++;
      if (x.chaptersError) out.errors.push({ id: item.id, error: 'chapitres: ' + x.chaptersError });
      if (x.analysisError) out.errors.push({ id: item.id, error: 'analyse: ' + x.analysisError });
    } catch (e) {
      console.error('[replay-sync]', item.id, e.message);
      // Erreur de configuration : inutile d'insister sur les appels suivants.
      if (e.code === 'meet_api_disabled') {
        out.ok = false; out.error = e.message; out.code = e.code; out.enableUrl = e.enableUrl || null;
        out.processed--;
        break;
      }
      out.errors.push({ id: item.id, error: e.message });
    }
  }
  out.remaining = todo.length - out.processed;
  res.status(200).json(out);
}

// ─── Rattrapage des analyses IA (04/12/2026, demande d'Adrien) ───────────
// Des replays « prêts » n'ont jamais été analysés (importés avant l'analyse
// IA, ou analyse coupée par le budget). Le cron en analyse quelques-uns par
// passage tant que _config/replay_rattrapage.restant > 0 — les plus récents
// d'abord, seulement les RDV à issue saisie (close, non close, offre,
// disqualifié) avec une vraie conversation. Rien d'autre n'est modifié : même
// fonction que le bouton « Analyser » (bookings.replay.analysis + objections).
//   _config/replay_rattrapage = { restant, depuis:'AAAA-MM-JJ', fait:[{id,at}],
//     essais:{id:n}, dernierPassage } — posé à la main (Admin SDK), jamais par
//   une page. restant à 0 ou document absent = rien ne se passe.
// Compté comme une demande de l'équipe (uid 'rattrapage') : la coupure
// automatique de fin de budget ne le bloque pas, le plafond mensuel si.
const RATTRAPAGE_PAR_PASSAGE = 5;
const RATTRAPAGE_ISSUES = { close: 1, non_close: 1, offre: 1, disqualifie: 1 };
async function rattrapageAnalyses() {
  const cref = db.collection('_config').doc('replay_rattrapage');
  const cs = await cref.get();
  const cfg = cs.exists ? (cs.data() || {}) : {};
  const restant = Math.max(0, Math.floor(Number(cfg.restant) || 0));
  if (!restant) return null;
  const depuis = /^\d{4}-\d{2}-\d{2}$/.test(String(cfg.depuis || '')) ? cfg.depuis : '2026-08-01';
  const essais = cfg.essais && typeof cfg.essais === 'object' ? cfg.essais : {};
  const snap = await db.collection('bookings').where('date', '>=', depuis).get();
  const cand = [];
  snap.forEach(function (d) {
    const b = d.data() || {};
    const rp = b.replay || {};
    if (rp.status !== 'ready' || rp.analysisAt || !Number(rp.chunks)) return;
    if (!RATTRAPAGE_ISSUES[b.outcome] || (Number(rp.entriesCount) || 0) < 40) return;
    if ((Number(essais[d.id]) || 0) >= 2) return;
    cand.push({ id: d.id, b: b });
  });
  cand.sort(function (a, b) { return String(a.b.date) < String(b.b.date) ? 1 : -1; });
  const lot = cand.slice(0, Math.min(RATTRAPAGE_PAR_PASSAGE, restant));
  const fait = [], erreurs = [];
  await Promise.all(lot.map(async function (x) {
    try {
      const rp = x.b.replay || {};
      const entries = await MT.readEntries(x.id, rp.chunks);
      if (!entries.length) { erreurs.push({ id: x.id, error: 'no_transcript' }); return; }
      const r = await require('./_aiClosing').analyzeClosing(x.id, x.b, MT.transcriptForAi(entries, rp.speakers || []), { uid: 'rattrapage' });
      if (r.ok) fait.push(x.id); else erreurs.push({ id: x.id, error: String(r.error || 'erreur') });
    } catch (e) { erreurs.push({ id: x.id, error: e.message || String(e) }); }
  }));
  const now = Date.now();
  const patch = {
    restant: Math.max(0, restant - fait.length),
    dernierPassage: { at: now, analyses: fait.length, erreurs: erreurs.length, candidatsRestants: Math.max(0, cand.length - fait.length) },
  };
  if (fait.length) patch.fait = admin.firestore.FieldValue.arrayUnion.apply(null, fait.map(function (id) { return { id: id, at: now }; }));
  if (erreurs.length) {
    patch.essais = {};
    erreurs.forEach(function (e) { patch.essais[e.id] = admin.firestore.FieldValue.increment(1); });
  }
  // Plus rien à analyser : on arrête, même s'il restait du quota.
  if (cand.length - fait.length <= 0 && !erreurs.length) patch.restant = 0;
  await cref.set(patch, { merge: true });
  return { analyses: fait.length, erreurs: erreurs, restant: patch.restant };
}

// ─── Handler ─────────────────────────────────────────────────────────────
module.exports = async (req, res) => {
  const secret = process.env.CRON_SECRET;
  const authHeader = req.headers['authorization'] || '';
  const isCron = !!secret && (authHeader === 'Bearer ' + secret || req.headers['x-api-key'] === secret);

  let body = {};
  if (req.method === 'POST') {
    try { body = typeof req.body === 'object' && req.body ? req.body : JSON.parse(req.body || '{}'); }
    catch (_) { body = {}; }
  }
  const action = String((req.query || {}).action || body.action || '').trim();

  try {
    if (isCron) {
      if (action && action !== 'sync') { res.status(400).json({ ok: false, error: 'cron_sync_only' }); return; }
      // Rattrapage des analyses d'abord (au plus un lot), dans son propre
      // try : il ne doit jamais empêcher la synchro du jour.
      const t0 = Date.now();
      try {
        const rt = await rattrapageAnalyses();
        if (rt) console.log('[replay-closing] rattrapage', JSON.stringify(rt));
      } catch (e) { console.error('[replay-closing] rattrapage', e.message); }
      await actionSync(req, res, req.query, undefined, t0);
      return;
    }

    const auth = await requireAuth(req, res);
    if (!auth) return;
    if (auth.role !== 'admin' && auth.role !== 'sales') {
      res.status(403).json({ ok: false, error: 'Accès réservé à l\'équipe sales' });
      return;
    }

    if (req.method === 'GET' && action === 'list') { await actionList(req, res); return; }
    if (req.method === 'GET' && action === 'get') { await actionGet(req, res, auth); return; }
    // Au-delà de la consultation : écritures et appels IA, admin uniquement.
    if (auth.role !== 'admin') { res.status(403).json({ ok: false, error: 'Admin role required' }); return; }
    if (req.method === 'POST' && action === 'import') { await actionImport(req, res, body); return; }
    if (req.method === 'POST' && action === 'chapters') { await actionChapters(req, res, body, auth); return; }
    if (req.method === 'POST' && action === 'regen') { await actionRegen(req, res, body, auth); return; }
    if (req.method === 'POST' && action === 'analyze') { await actionAnalyze(req, res, body, auth); return; }
    if (req.method === 'POST' && action === 'sync') { await actionSync(req, res, body, 365); return; }
    res.status(400).json({ ok: false, error: 'unknown_action' });
  } catch (e) {
    console.error('[replay-closing]', action, e);
    res.status(e.statusCode || 500).json({ ok: false, error: e.message || String(e), code: e.code || null, enableUrl: e.enableUrl || null });
  }
};

module.exports.videoSig = videoSig;
