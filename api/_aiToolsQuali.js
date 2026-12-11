// ============================================================================
// api/_aiToolsQuali.js — OUTILS « CONTENU DES ÉCHANGES » en LECTURE SEULE
// ----------------------------------------------------------------------------
// Demande de Vincent / Adrien du 04/12/2026 : le mode « 📊 Analyse » de la
// bulle Aide Team (admins seuls, api/ai-ask.js mode 'analyse') doit pouvoir
// lire CE QUI S'EST DIT, pas seulement les chiffres :
//   • closings_dossiers          — RDV de vente à issue saisie : note du closer,
//                                   questionnaire, offre vendue, analyse IA de
//                                   l'appel (profil du prospect, objections) ;
//   • closing_transcript_search  — un mot / une expression dans les
//                                   transcriptions des closings (extraits) ;
//   • closing_transcript         — la transcription d'UN closing ;
//   • setting_calls              — appels de setting analysés par l'IA ;
//   • objections_detail          — objections avec citation et réponse ;
//   • coaching_dossiers          — comptes rendus des séances de coaching ;
//   • qualite_leads              — LQS (note 1-5 de chaque lead) et MQS (note
//                                   1-5 d'une source pub) : le calcul de
//                                   l'onglet « ⭐ Qualité leads » (lqs-core.js),
//                                   ajouté le 11/12/2026 (Vincent : « l'IA dit
//                                   ne pas avoir les LQS »). La note LQS figure
//                                   aussi dans chaque dossier de closing.
// Complète api/_aiTools.js (les CHIFFRES, référentiel commun) : ces outils ne
// renvoient AUCUN chiffre d'écran — seulement des dossiers à lire, avec le
// nombre de dossiers lus et ce qui manque (`couverture`), pour que
// l'assistant annonce toujours la taille de son échantillon.
// AUCUN outil n'écrit en base. Un ancien membre n'est jamais nommé
// (« Anciens membres », règle D10 de _aiTools.js).
// Fichier préfixé `_` : exclu du routing Vercel.
// ============================================================================

const { db } = require('./_firebaseAdmin');
const { tsToMs, cap } = require('./_ai');
const SC = require('../stats-core.js');
const Lqs = require('../lqs-core.js');
const T = require('./_aiTools');
const MT = require('./_meetTranscript');

/* Taille maximale (caractères JSON) de la liste renvoyée par un outil : au-delà
   la liste est coupée et l'outil le DIT (`listeTronquee`). */
const BUDGET = 120000;
const ISSUES = { close: 1, non_close: 1, offre: 1, disqualifie: 1 };
const LIBELLE_ISSUE = { close: 'Close', non_close: 'Non close', offre: 'Offre en attente', disqualifie: 'Disqualifié' };

const RANGE_PROPS = {
  from: { type: 'string', description: 'Début AAAA-MM-JJ, heure de Paris (défaut : il y a 89 jours)' },
  to: { type: 'string', description: 'Fin incluse AAAA-MM-JJ, heure de Paris (défaut : aujourd\'hui)' },
};

/* Période par défaut des outils de contenu : 90 jours (les analyses IA des
   closings n'existent que depuis octobre 2026). */
function periode(i) {
  const today = SC.jourParis(Date.now());
  const inp = { from: i && i.from, to: i && i.to };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(inp.from || ''))) inp.from = T.decaler(today, -89);
  return T.range(inp);
}

function plat(s) {
  let t = String(s == null ? '' : s);
  try { t = t.normalize('NFD').replace(/[̀-ͯ]/g, ''); } catch (e) { /* rien */ }
  return t.toLowerCase();
}
/* Mots cherchés : chaîne ou tableau → liste aplatie (sans accents), 8 au plus. */
function motsDe(v) {
  const l = Array.isArray(v) ? v : (v ? [v] : []);
  return l.map(function (x) { return plat(x).trim(); }).filter(function (x) { return x.length >= 2; }).slice(0, 8);
}
function contient(texte, mots) {
  if (!mots.length) return true;
  const p = plat(texte);
  for (let k = 0; k < mots.length; k++) if (p.indexOf(mots[k]) >= 0) return true;
  return false;
}
function prospectDe(b) {
  if (b && b.prospect) return ((b.prospect.prenom || '') + ' ' + (b.prospect.nom || '')).trim();
  return (b && b.clientName) || '';
}
/* Coupe une liste au budget de caractères ; renvoie { liste, coupe }. */
function auBudget(items) {
  const out = [];
  let n = 0;
  for (let k = 0; k < items.length; k++) {
    const len = JSON.stringify(items[k]).length;
    if (out.length && n + len > BUDGET) return { liste: out, coupe: items.length - out.length };
    out.push(items[k]);
    n += len;
  }
  return { liste: out, coupe: 0 };
}

/* Fiches (leads) par lots de 100, fiche fusionnée → ignorée. */
async function lireLeads(ids) {
  const uniq = Object.keys(ids || {});
  const out = {};
  for (let i = 0; i < uniq.length; i += 100) {
    const refs = uniq.slice(i, i + 100).map(function (id) { return db.collection('leads').doc(id); });
    let snaps = [];
    try { snaps = await db.getAll.apply(db, refs); } catch (e) { snaps = []; }
    snaps.forEach(function (s) { if (s && s.exists) out[s.id] = s.data() || {}; });
  }
  return out;
}

/* Questionnaire d'une fiche (LqsCore.questionnaireOf — la règle des dossiers
   de Qualité leads), réponses seulement, sans les scores par pilier. */
function questionnaire(lead, complet) {
  if (!lead) return null;
  let q = [];
  try { q = Lqs.questionnaireOf(lead) || []; } catch (e) { q = []; }
  q = q.filter(function (x) { return complet || x.kind !== 'resultat' || /prioritaire/i.test(x.q); });
  const out = q.slice(0, complet ? 30 : 7).map(function (x) { return cap(x.q, complet ? 140 : 48) + ' → ' + cap(x.a, complet ? 300 : 80); });
  return out.length ? out : null;
}

/* Barème LQS (_config/lqs_grid, édité dans l'onglet Qualité leads) — lu une
   fois par appel d'outil, même normalisation que l'onglet. */
async function grilleLqs() {
  let raw = null;
  try { const s = await db.collection('_config').doc('lqs_grid').get(); raw = s.exists ? s.data() : null; } catch (e) { raw = null; }
  return Lqs.normalizeGrid(raw);
}
/* Note LQS d'une fiche : même règle que l'onglet et l'envoi à Meta
   (scoreAnswers(extractAnswers(lead), barème)). null = aucune réponse notée. */
function lqsDe(lead, grid) {
  if (!lead || !grid) return null;
  try {
    const sc = Lqs.scoreAnswers(Lqs.extractAnswers(lead), grid);
    return sc.note == null ? null : sc.note;
  } catch (e) { return null; }
}

function dossierClosing(b, lead, ctx, complet) {
  const rp = b.replay || {};
  const a = rp.analysis || null;
  const cd = b.closeData || {};
  const o = {
    id: b._id, date: b.date, prospect: prospectDe(b), leadId: b.leadId || null,
    closer: ctx.nomDe(SC.closerDuRdv(b, ctx.resoudre)),
    canal: SC.CLASSES[b._class] || null,
    issue: LIBELLE_ISSUE[b.outcome] || b.outcome,
  };
  if (cd.offre) o.offreVendue = cd.offre;
  if (cd.contracte) o.montantDeclare = Number(cd.contracte) || null;
  if (b.outcomeNote) o.noteDuCloser = cap(b.outcomeNote, complet ? 1200 : 200);
  const frein = (b.parcoursRdv && b.parcoursRdv.frein && b.parcoursRdv.frein.frein) || (lead && lead.freinPrincipal && lead.freinPrincipal.frein) || null;
  if (frein) o.freinPrincipal = frein;
  if (lead) {
    if (lead.secteur) o.secteur = cap(lead.secteur, 120);
    if (lead.defi) o.defi = cap(lead.defi, complet ? 500 : 120);
    const n = lqsDe(lead, ctx.grilleLqs);
    if (n != null) o.lqs = n;
    const q = questionnaire(lead, complet);
    if (q) o.questionnaire = q;
  }
  if (a) {
    o.analyseIA = {
      note: a.score, verdict: cap(a.verdict || '', complet ? 700 : 170),
      douleurs: (a.prospect && a.prospect.douleurs || []).slice(0, complet ? 8 : 3).map(function (x) { return cap(x, complet ? 200 : 100); }),
      motivations: (a.prospect && a.prospect.motivations || []).slice(0, complet ? 8 : 2).map(function (x) { return cap(x, complet ? 200 : 100); }),
      freins: (a.prospect && a.prospect.freins || []).slice(0, complet ? 8 : 3).map(function (x) { return cap(x, complet ? 200 : 100); }),
      /* Vue courte : l'objection en une ligne (les citations : vue complète,
         objections_detail ou closing_transcript_search). */
      objections: (a.objections || []).slice(0, complet ? 12 : 4).map(function (x) {
        if (!complet) return (x.category || '?') + ' — ' + cap(x.label || '', 70) + (x.worked ? ' (levée)' : ' (non levée)');
        const ob = { categorie: x.category, objection: cap(x.label || '', 120), levee: !!x.worked };
        if (x.quote) ob.citation = cap(x.quote, 400);
        if (x.response) ob.reponseDuCloser = cap(x.response, 400);
        return ob;
      }),
    };
    if (complet) {
      o.analyseIA.pointsForts = (a.pointsForts || []).slice(0, 4);
      o.analyseIA.axesProgres = (a.axesProgres || []).slice(0, 4);
      if (a.bascule && a.bascule.description) o.analyseIA.bascule = cap(a.bascule.description, 400);
    }
    if (complet && a.conseilRelance) o.analyseIA.conseilRelance = cap(a.conseilRelance, 500);
  }
  if (rp.summary && (complet || !a)) o.resumeDeLAppel = cap(rp.summary, complet ? 1500 : 220);
  o.transcriptionDisponible = rp.status === 'ready' && Number(rp.chunks) > 0;
  return o;
}
/* Tout le texte d'un dossier, pour le filtre par mot. */
function texteDossier(b, lead) {
  const rp = b.replay || {};
  const parts = [b.outcomeNote, rp.summary, prospectDe(b)];
  if (rp.analysis) parts.push(JSON.stringify(rp.analysis));
  if (lead) { parts.push(lead.secteur, lead.defi); try { parts.push(JSON.stringify(Lqs.questionnaireOf(lead) || [])); } catch (e) { /* rien */ } }
  return parts.join(' \n ');
}

/* RDV de vente à issue de présent (close / non close / offre / disqualifié)
   dont la date tombe dans la période — replanifiés et doublons écartés. */
async function closingsDeLaPeriode(r, ctx) {
  const liste = await T.lireRdvDates(r.from, r.to, ctx);
  return liste.filter(function (b) {
    return SC.estRdvVente(b._class) && !SC.estDoublon(b) && ISSUES[b.outcome];
  });
}

const TOOLS = [
  {
    name: 'closings_dossiers',
    description: 'DOSSIERS des RDV de vente (closings) d\'une période dont l\'issue est saisie (Close, Non close, Offre en attente, Disqualifié) : pour chaque RDV — prospect, closer, canal, issue, offre vendue (« Elite », « BP 12 » = Business Phénix…), note du closer, frein principal, secteur, défi, réponses au questionnaire (CA mensuel, équipe, objectif…), la note LQS du lead (`lqs`, 1 à 5), et l\'ANALYSE IA de l\'appel quand il a été enregistré (douleurs, motivations, freins du prospect dans ses mots, objections avec citation, verdict). ' +
      'Pour toute question sur le PROFIL des prospects, ce qu\'ils disent, la frontière entre les offres, pourquoi on gagne ou on perd. Filtres : `issue`, `offre` (texte contenu dans l\'offre vendue), `mots` (garde les dossiers dont le texte contient l\'un des mots, sans accents), `detail` (« court » par défaut : vue d\'ensemble d\'une période ; « complet » : citations des objections, réponses du closer, points forts — à réserver à moins de 15 dossiers, après un filtre). ' +
      '`couverture` dit combien de dossiers ont une analyse IA, une transcription, un questionnaire : annonce TOUJOURS ces nombres. Ce ne sont pas les chiffres des écrans (pour les Closes, le Contracté, le taux de close : bookings_stats).',
    input_schema: {
      type: 'object', additionalProperties: false,
      properties: Object.assign({}, RANGE_PROPS, {
        issue: { type: 'string', enum: ['close', 'non_close', 'offre', 'disqualifie', 'tous'] },
        offre: { type: 'string', description: 'Texte contenu dans l\'offre vendue, ex. « Elite » ou « BP »' },
        mots: { type: 'array', items: { type: 'string' }, description: 'Garde les dossiers contenant l\'un de ces mots' },
        closer: { type: 'string', description: 'Prénom du closer (ex. « Anthony ») : garde ses RDV seulement' },
        detail: { type: 'string', enum: ['court', 'complet'] },
      }),
    },
    run: async function (i) {
      const r = periode(i);
      const ctx = await T.contexte();
      let rdv = await closingsDeLaPeriode(r, ctx);
      const total = rdv.length;
      if (i.issue && i.issue !== 'tous') rdv = rdv.filter(function (b) { return b.outcome === i.issue; });
      if (i.offre) { const of = plat(i.offre); rdv = rdv.filter(function (b) { return plat(b.closeData && b.closeData.offre).indexOf(of) >= 0; }); }
      const ids = {};
      rdv.forEach(function (b) { if (b.leadId) ids[b.leadId] = 1; });
      const [leads, grille] = await Promise.all([lireLeads(ids), grilleLqs()]);
      ctx.grilleLqs = grille;
      const mots = motsDe(i.mots);
      if (mots.length) rdv = rdv.filter(function (b) { return contient(texteDossier(b, leads[b.leadId]), mots); });
      if (i.closer) { const cl = plat(i.closer); rdv = rdv.filter(function (b) { return plat(ctx.nomDe(SC.closerDuRdv(b, ctx.resoudre))).indexOf(cl) === 0; }); }
      rdv.sort(function (a, b) { return String(a.date) < String(b.date) ? 1 : -1; });
      const complet = i.detail === 'complet';
      const couv = { dossiers: rdv.length, avecAnalyseIA: 0, avecTranscription: 0, avecNoteDuCloser: 0, avecQuestionnaire: 0, avecLqs: 0, parIssue: {}, parOffreVendue: {} };
      const items = rdv.map(function (b) {
        const d = dossierClosing(b, leads[b.leadId] || null, ctx, complet);
        if (d.analyseIA) couv.avecAnalyseIA++;
        if (d.transcriptionDisponible) couv.avecTranscription++;
        if (d.noteDuCloser) couv.avecNoteDuCloser++;
        if (d.questionnaire) couv.avecQuestionnaire++;
        if (d.lqs != null) couv.avecLqs++;
        couv.parIssue[d.issue] = (couv.parIssue[d.issue] || 0) + 1;
        if (d.offreVendue) couv.parOffreVendue[d.offreVendue] = (couv.parOffreVendue[d.offreVendue] || 0) + 1;
        return d;
      });
      const B = auBudget(items);
      const out = { periode: r.label, rdvAIssueSaisieSurLaPeriode: total, couverture: couv, dossiers: B.liste };
      if (B.coupe) out.listeTronquee = B.coupe + ' dossier(s) les plus anciens non renvoyés (trop de texte) : réduire la période ou filtrer. La couverture compte tout.';
      out.aSavoir = 'Dossiers = RDV de vente à issue saisie, à la date du RDV. « lqs » = Lead Quality Score du lead (1 à 5, calculé sur ses réponses au quiz / formulaire, barème de l\'onglet Qualité leads) ; absent si le lead n\'a pas de réponse notée. « analyseIA.note » est la note de l\'APPEL (/100), ce n\'est pas le LQS. « montantDeclare » est saisi par le closer : ce n\'est ni du Contracté ni du Collecté. L\'analyse IA n\'existe que pour les appels enregistrés et analysés (depuis octobre 2026).';
      if (ctx.avert.length) out.avertissements = ctx.avert;
      return out;
    },
  },
  {
    name: 'closing_transcript_search',
    description: 'Cherche un ou plusieurs mots / expressions dans les TRANSCRIPTIONS des closings enregistrés d\'une période (sans accents, sans casse) et renvoie les extraits : qui parle, à quel moment, la phrase et son contexte, avec l\'issue du RDV et l\'offre vendue. Pour « que disent les prospects qui… », « comment les closers répondent à… ». Donne plusieurs formulations du même sujet (ex. « me paye », « me verse », « salaire », « remuneration »). `couverture` : nombre de transcriptions lues et de RDV où le mot apparaît.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['mots'],
      properties: Object.assign({}, RANGE_PROPS, {
        mots: { type: 'array', items: { type: 'string' } },
        issue: { type: 'string', enum: ['close', 'non_close', 'offre', 'disqualifie', 'tous'] },
      }),
    },
    run: async function (i) {
      const mots = motsDe(i.mots);
      if (!mots.length) return { error: 'donne au moins un mot de 2 lettres ou plus' };
      const r = periode(i);
      const ctx = await T.contexte();
      let rdv = await closingsDeLaPeriode(r, ctx);
      if (i.issue && i.issue !== 'tous') rdv = rdv.filter(function (b) { return b.outcome === i.issue; });
      const avec = rdv.filter(function (b) { return b.replay && b.replay.status === 'ready' && Number(b.replay.chunks) > 0; });
      avec.sort(function (a, b) { return String(a.date) < String(b.date) ? 1 : -1; });
      const MAX_RDV = 150, PAR_RDV = 4;
      const lus = avec.slice(0, MAX_RDV);
      const items = [];
      let illisibles = 0;
      for (let k = 0; k < lus.length; k += 10) {
        await Promise.all(lus.slice(k, k + 10).map(async function (b) {
          let entries = [];
          try { entries = await MT.readEntries(b._id, b.replay.chunks); } catch (e) { illisibles++; return; }
          const sp = b.replay.speakers || [];
          const ex = [];
          for (let n = 0; n < entries.length && ex.length < PAR_RDV; n++) {
            if (!contient(entries[n].t, mots)) continue;
            const deb = Math.max(0, n - 2), fin = Math.min(entries.length, n + 4);
            const lignes = [];
            for (let m = deb; m < fin; m++) lignes.push((sp[entries[m].p] || 'Participant') + ' : ' + cap(entries[m].t, 400));
            ex.push({ aSecondes: Math.round(entries[n].s || 0), passage: lignes.join(' / ') });
            n = fin;
          }
          if (!ex.length) return;
          const cd = b.closeData || {};
          items.push({ id: b._id, date: b.date, prospect: prospectDe(b), leadId: b.leadId || null, closer: ctx.nomDe(SC.closerDuRdv(b, ctx.resoudre)),
            issue: LIBELLE_ISSUE[b.outcome] || b.outcome, offreVendue: cd.offre || null, extraits: ex });
        }));
      }
      items.sort(function (a, b) { return String(a.date) < String(b.date) ? 1 : -1; });
      const B = auBudget(items);
      const out = { periode: r.label, mots: mots,
        couverture: { rdvAIssueSaisie: rdv.length, transcriptionsLues: lus.length - illisibles, rdvOuLeMotApparait: items.length },
        resultats: B.liste };
      if (avec.length > MAX_RDV) out.limite = 'Seules les ' + MAX_RDV + ' transcriptions les plus récentes sur ' + avec.length + ' ont été lues : réduire la période.';
      if (illisibles) out.avertissements = [illisibles + ' transcription(s) illisible(s), non comptée(s).'];
      if (B.coupe) out.listeTronquee = B.coupe + ' RDV plus anciens non renvoyés (trop de texte).';
      out.aSavoir = 'Au plus ' + PAR_RDV + ' extraits par RDV. Un RDV sans enregistrement n\'est pas cherché : l\'absence d\'un mot ne prouve rien sur ces RDV.';
      return out;
    },
  },
  {
    name: 'closing_transcript',
    description: 'Transcription horodatée d\'UN closing (identifiant `id` donné par closings_dossiers ou closing_transcript_search). `autour` (secondes) : ne renvoie que les 6 minutes autour de ce moment. Pour lire un échange en entier avant de le citer.',
    input_schema: { type: 'object', additionalProperties: false, required: ['id'],
      properties: { id: { type: 'string' }, autour: { type: 'integer', description: 'Secondes depuis le début' } } },
    run: async function (i) {
      const id = String(i.id || '').trim();
      const s = await db.collection('bookings').doc(id).get();
      if (!s.exists) return { error: 'RDV introuvable' };
      const b = s.data() || {};
      const rp = b.replay || {};
      if (rp.status !== 'ready' || !Number(rp.chunks)) return { error: 'aucune transcription pour ce RDV' };
      let entries = await MT.readEntries(id, rp.chunks);
      const centre = Number(i.autour);
      if (centre >= 0 && i.autour != null) entries = entries.filter(function (e) { return e.s >= centre - 180 && e.s <= centre + 180; });
      const texte = MT.transcriptForAi(entries, rp.speakers || []);
      const out = { id: id, date: b.date, prospect: prospectDe(b), issue: LIBELLE_ISSUE[b.outcome] || b.outcome || null,
        offreVendue: (b.closeData && b.closeData.offre) || null, transcription: cap(texte, BUDGET) };
      if (texte.length > BUDGET) out.tronquee = 'Transcription coupée à ' + BUDGET + ' caractères sur ' + texte.length + ' : utiliser `autour` pour lire la suite.';
      return out;
    },
  },
  {
    name: 'setting_calls',
    description: 'Appels de SETTING analysés par l\'IA sur une période : résumé de l\'appel, résultat, objections du prospect (citation), prochaine action, note du setter. Filtres : `mots`, `resultat` (texte contenu dans le résultat, ex. « rdv »). Seule une partie des appels est analysée (`couverture`) : annonce-le.',
    input_schema: {
      type: 'object', additionalProperties: false,
      properties: Object.assign({}, RANGE_PROPS, {
        mots: { type: 'array', items: { type: 'string' } },
        resultat: { type: 'string' },
      }),
    },
    run: async function (i) {
      const r = periode(i);
      const ctx = await T.contexte();
      const s = await db.collection('call_logs').where('initiatedAt', '>=', r.start).where('initiatedAt', '<=', r.end).get();
      const mots = motsDe(i.mots);
      const res = i.resultat ? plat(i.resultat) : '';
      let appels = 0, analyses = 0;
      const items = [];
      s.forEach(function (d) {
        const c = d.data() || {};
        appels++;
        const a = c.aiCall;
        if (!a || a.skipped || !a.resume) return;
        analyses++;
        if (res && plat(a.resultat).indexOf(res) < 0) return;
        if (mots.length && !contient(JSON.stringify(a), mots)) return;
        const au = ctx.auteurAppel(c);
        const ms = tsToMs(c.initiatedAt);
        items.push({ jour: ms ? SC.jourParis(ms) : null, setter: au.key, leadId: a.leadId || null, resultat: a.resultat || null,
          resume: cap(a.resume, 420), note: a.notation ? a.notation.score : null,
          objections: (a.objections || []).slice(0, 4).map(function (x) { return { categorie: x.category, objection: cap(x.label || '', 100), citation: cap(x.quote || '', 180), levee: !!x.worked }; }),
          prochaineAction: a.prochaineAction && a.prochaineAction.action ? cap(a.prochaineAction.action, 120) : null });
      });
      items.sort(function (a, b) { return String(a.jour) < String(b.jour) ? 1 : -1; });
      const B = auBudget(items);
      const out = { periode: r.label, couverture: { appelsDeLaPeriode: appels, appelsAnalyses: analyses, appelsRetenus: items.length }, appels: B.liste };
      if (B.coupe) out.listeTronquee = B.coupe + ' appel(s) plus anciens non renvoyés (trop de texte) : réduire la période ou filtrer.';
      out.aSavoir = 'Seuls les appels assez longs pour être transcrits sont analysés. Le nombre d\'appels n\'est pas « Appels » des écrans (calls_stats).';
      return out;
    },
  },
  {
    name: 'objections_detail',
    description: 'Objections relevées par l\'IA avec leur CITATION exacte, la réponse donnée et si elle a été levée — closings et appels de setting — sur N jours. Filtres : `categorie`, `source` (closing | setting), `mots`. Pour préparer un discours : ce que disent vraiment les prospects et ce qui a marché. (Le simple décompte par catégorie : objections_top.)',
    input_schema: { type: 'object', additionalProperties: false,
      properties: { jours: { type: 'integer' }, categorie: { type: 'string' }, source: { type: 'string', enum: ['closing', 'setting'] },
        mots: { type: 'array', items: { type: 'string' } }, leveesSeulement: { type: 'boolean' } } },
    run: async function (i) {
      const days = Math.max(1, Math.min(365, Number(i.jours) || 90));
      const depuis = SC.debutJourParis(T.decaler(SC.jourParis(Date.now()), -(days - 1))).getTime();
      const ctx = await T.contexte();
      const s = await db.collection('ai_objections').where('at', '>=', depuis).get();
      const mots = motsDe(i.mots);
      const cat = i.categorie ? plat(i.categorie) : '';
      const parCat = {};
      const items = [];
      let total = 0;
      s.forEach(function (d) {
        const o = d.data() || {};
        total++;
        if (i.source && o.source !== i.source) return;
        if (cat && plat(o.category).indexOf(cat) < 0) return;
        if (i.leveesSeulement && !o.worked) return;
        if (mots.length && !contient([o.label, o.quote, o.response].join(' '), mots)) return;
        parCat[o.category || '(inconnu)'] = (parCat[o.category || '(inconnu)'] || 0) + 1;
        items.push({ jour: o.at ? SC.jourParis(o.at) : null, source: o.source, categorie: o.category, objection: cap(o.label || '', 140),
          citation: cap(o.quote || '', 320), reponse: cap(o.response || '', 320), levee: !!o.worked,
          issueDuRdv: o.source === 'closing' ? (LIBELLE_ISSUE[o.outcome] || o.outcome || null) : (o.outcome || null),
          par: ctx.nomEnClair(o.who), rdvId: o.bookingId || null, leadId: o.leadId || null });
      });
      items.sort(function (a, b) { return String(a.jour) < String(b.jour) ? 1 : -1; });
      const B = auBudget(items);
      const out = { jours: days, depuis: SC.jourParis(depuis), couverture: { objectionsDeLaPeriode: total, retenues: items.length, parCategorie: parCat }, objections: B.liste };
      if (B.coupe) out.listeTronquee = B.coupe + ' objection(s) plus anciennes non renvoyées (trop de texte) : filtrer.';
      return out;
    },
  },
  {
    name: 'coaching_dossiers',
    description: 'Comptes rendus de COACHING des clients : programme, activité, date d\'entrée, coach, nombre de séances faites, synthèse IA du dossier et résumés des dernières séances (notes de la visio ou compte rendu du coach). Filtres : `programme` (texte contenu, ex. « elite », « business »), `client` (nom), `mots` (dans les comptes rendus), `seancesParClient` (défaut 3, max 12). Pour « de quoi parlent les clients en coaching », « quels problèmes reviennent chez les clients Élite / Business », « ce client était-il dans la bonne offre ».',
    input_schema: { type: 'object', additionalProperties: false,
      properties: { programme: { type: 'string' }, client: { type: 'string' }, mots: { type: 'array', items: { type: 'string' } },
        seancesParClient: { type: 'integer' }, actifsSeulement: { type: 'boolean' } } },
    run: async function (i) {
      const s = await db.collection('clients').get();
      const mots = motsDe(i.mots);
      const prog = i.programme ? plat(i.programme) : '';
      const nom = i.client ? plat(i.client) : '';
      const nSeances = Math.max(1, Math.min(12, Number(i.seancesParClient) || 3));
      const parProg = {};
      const items = [];
      let total = 0, avecCR = 0;
      s.forEach(function (d) {
        const c = d.data() || {};
        if (c._merged || c._archived) return;
        total++;
        if (prog && plat(c.programme).indexOf(prog) < 0) return;
        if (nom && plat(c.nom).indexOf(nom) < 0) return;
        if (i.actifsSeulement && c.statut && plat(c.statut) !== 'actif') return;
        const seances = [];
        const src = [];
        if (c.years && c.years.length) c.years.forEach(function (y) { (y.sessions || []).forEach(function (x) { if (x) src.push(x); }); });
        else (c.sessions || []).forEach(function (x) { if (x) src.push(x); });
        src.forEach(function (x) {
          const txt = x.resume || x.driveSummary || '';
          if (!txt) return;
          seances.push({ date: x.date || '', numero: x.numero, coach: x.coach || '', compteRendu: txt, devoirs: x.devoirs || '' });
        });
        (c.driveDocs || []).forEach(function (x) {
          if (!x || !x.summary) return;
          if (seances.some(function (y) { return y.date === x.date; })) return;
          seances.push({ date: x.date || '', coach: '', compteRendu: x.summary, devoirs: '' });
        });
        if (!seances.length) return;
        let retenues = seances;
        if (mots.length) {
          retenues = seances.filter(function (x) { return contient(x.compteRendu + ' ' + x.devoirs, mots); });
          if (!retenues.length) return;
        }
        avecCR++;
        retenues.sort(function (a, b) { return String(a.date) < String(b.date) ? 1 : -1; });
        const pk = c.programme || '(sans programme)';
        parProg[pk] = (parProg[pk] || 0) + 1;
        const o = { clientId: d.id, client: c.nom || '(sans nom)', programme: c.programme || '', activite: cap(c.activite || '', 140),
          entree: c.dateEntree || null, statut: c.statut || null, coach: c.coachAssigned || c.coach || '',
          seancesAvecCompteRendu: seances.length,
          seances: retenues.slice(0, nSeances).map(function (x) {
            const y = { date: x.date, compteRendu: cap(x.compteRendu, 700) };
            if (x.numero != null) y.numero = x.numero;
            if (x.coach) y.coach = x.coach;
            if (x.devoirs) y.devoirs = cap(x.devoirs, 200);
            return y;
          }) };
        if (c.aiBrief && c.aiBrief.text) o.syntheseDuDossier = cap(c.aiBrief.text, 700);
        items.push(o);
      });
      items.sort(function (a, b) { return String((a.seances[0] || {}).date) < String((b.seances[0] || {}).date) ? 1 : -1; });
      const B = auBudget(items);
      const out = { couverture: { fichesClients: total, clientsRetenus: avecCR, parProgramme: parProg }, clients: B.liste };
      if (B.coupe) out.listeTronquee = B.coupe + ' client(s) non renvoyés (trop de texte) : filtrer par programme, par mot ou réduire seancesParClient.';
      out.aSavoir = 'Seuls les clients ayant au moins un compte rendu écrit sont renvoyés. Le programme est celui de la fiche coaching.';
      return out;
    },
  },
  {
    name: 'qualite_leads',
    description: 'QUALITÉ DES LEADS ET DU MARKETING — le calcul de l\'onglet « ⭐ Qualité leads » du Stats funnel. ' +
      'LQS (Lead Quality Score) = note de 1 à 5 de CHAQUE lead, calculée uniquement sur ses réponses au quiz / formulaire avec le barème de l\'onglet (« LQS 4-5 » = bons leads). ' +
      'MQS (Marketing Quality Score) = note de 1 à 5 d\'une SOURCE (campagne, adset, créa, canal) = 60 % LQS moyen de ses leads + 40 % ce qu\'ils rapportent (contracté par lead rapporté à la moyenne), calculée dès 5 leads notés. ' +
      'Vues : `synthese` (défaut) — leads entrés sur la période, LQS moyen, répartition des notes, résultats par note (RDV, présents, closes, contracté), tableau par closer (RDV datés dans la période : LQS moyen et part de LQS 4-5) et les premières sources avec leur MQS ; ' +
      '`rdv` — les RDV datés dans la période avec la note LQS du lead, du plus récent au plus ancien (avec `closer` pour « les LQS des derniers RDV d\'Anthony » ; `detailNote` donne les points de chaque réponse) ; ' +
      '`sources` — MQS par source selon `axe` (campaign par défaut, adset, creative, channel). Période par défaut : les 30 derniers jours. ' +
      'Ne pas confondre avec la note IA d\'un appel (/100, closings_dossiers) ni avec la note donnée par l\'équipe après l\'appel.',
    input_schema: {
      type: 'object', additionalProperties: false,
      properties: Object.assign({}, {
        from: { type: 'string', description: 'Début AAAA-MM-JJ, heure de Paris (défaut : il y a 29 jours)' },
        to: { type: 'string', description: 'Fin incluse AAAA-MM-JJ, heure de Paris (défaut : aujourd\'hui)' },
      }, {
        vue: { type: 'string', enum: ['synthese', 'rdv', 'sources'] },
        closer: { type: 'string', description: 'Prénom du closer (vue rdv)' },
        axe: { type: 'string', enum: ['campaign', 'adset', 'creative', 'channel'] },
        detailNote: { type: 'boolean', description: 'Vue rdv : détail des points par réponse' },
      }),
    },
    run: async function (i) {
      const r = T.range(i);
      const ctx = await T.contexte();
      const P = { mode: 'custom', start: r.start, end: r.end };
      const D = await Lqs.loadAll(db, { P: P, typeMap: ctx.typeMap, closerRange: { start: r.start, end: r.end } });
      const grid = Lqs.normalizeGrid(D.gridRaw);
      const M = Lqs.buildModel(D, { P: P, grid: grid, gridStamp: Date.now(), teamMembers: ctx.team, typeMap: ctx.typeMap,
        closerRange: { start: r.start, end: r.end } });
      const rd = function (n, k) { if (n == null || !isFinite(n)) return null; const f = Math.pow(10, k || 0); return Math.round(n * f) / f; };
      function agg(a) {
        return { leads: a.leads, leadsNotes: a.noted, lqsMoyen: rd(a.avgNote, 2), partLqs45Pct: rd(a.pct45, 1),
          repartition: { lqs1: a.dist[1], lqs2: a.dist[2], lqs3: a.dist[3], lqs4: a.dist[4], lqs5: a.dist[5], sansNote: a.dist[0] },
          leadsAvecRdv: a.leadsAvecRdv, leadsPresents: a.leadsPresents, closes: a.closes, contracte: rd(a.con), collecte: rd(a.cash) };
      }
      function source(x) {
        return { source: x.label, horsPub: !!x.outOfAds, leads: x.agg.leads, leadsNotes: x.agg.noted, lqsMoyen: rd(x.agg.avgNote, 2),
          partLqs45Pct: rd(x.agg.pct45, 1), mqs: x.m ? x.m.mqs : null, depense: x.hasSpend ? rd(x.spend) : null,
          cpl: rd(x.cpl), coutParLeadLqs45: rd(x.cpl45), closes: x.agg.closes, contracte: rd(x.agg.con) };
      }
      const vue = i.vue || 'synthese';
      const out = { periode: r.label, vue: vue };
      const avert = (D.lectures || []).concat(M.erreursLecture || []).concat(ctx.avert || []);
      if (vue === 'rdv') {
        const cl = i.closer ? plat(i.closer) : '';
        let liste = (M.rdvRows || []).slice();
        if (cl) liste = liste.filter(function (x) { return plat(ctx.nomDe(x.closer)).indexOf(cl) === 0; });
        liste.sort(function (a, b) { return String(a.date) < String(b.date) ? 1 : -1; });
        let notes = 0, somme = 0, n45 = 0;
        const items = liste.map(function (x) {
          const lr = x.leadRow || {};
          if (x.note != null) { notes++; somme += x.note; if (x.note >= 4) n45++; }
          const o = { date: x.date, prospect: prospectDe(x.b) || null, leadId: lr.id || null, closer: ctx.nomDe(x.closer),
            etat: x.etat || null, issue: x.detailRdv || null, lqs: x.note != null ? x.note : null };
          if (lr.pts != null) o.points = lr.pts;
          if (lr.ko) o.reponseEliminatoire = true;
          if (i.detailNote && Array.isArray(lr.detail)) {
            o.reponses = lr.detail.slice(0, 20).map(function (d) { return cap(d.ql, 70) + ' → ' + cap(d.al, 90) + ' (' + d.pts + ' pt' + (d.ko ? ', éliminatoire' : '') + ')'; });
          }
          return o;
        });
        const B = auBudget(items);
        out.couverture = { rdvDatesDansLaPeriode: liste.length, rdvAvecLeadNote: notes, lqsMoyen: notes ? rd(somme / notes, 2) : null, partLqs45Pct: notes ? rd(n45 / notes * 100, 1) : null };
        out.rdv = B.liste;
        if (B.coupe) out.listeTronquee = B.coupe + ' RDV plus anciens non renvoyés : réduire la période.';
      } else if (vue === 'sources') {
        const ax = Lqs.byAxis(M.rows, i.axe || 'campaign', M.adsByAd);
        out.axe = i.axe || 'campaign';
        out.total = agg(ax.total);
        out.depenseTotale = rd(ax.spend);
        out.sources = auBudget(ax.rows.slice(0, 40).map(source)).liste;
      } else {
        const bn = Lqs.byNote(M.rows, M.periodPays, M.periodSigned);
        out.leadsEntres = agg(bn.total);
        out.parNote = {};
        ['1', '2', '3', '4', '5'].forEach(function (k) { const a = bn.byNote[k] || bn.byNote[Number(k)]; if (a && a.leads) out.parNote['lqs' + k] = agg(a); });
        out.closers = Lqs.closerBoard(M.rdvRows || [], M.memberName).map(function (a) {
          return { closer: a.nonAttribue ? 'Non attribué' : ctx.nomDe(a.slug), rdv: a.rdv, rdvAvecLeadNote: a.noted, lqsMoyen: rd(a.avgNote, 2), partLqs45Pct: rd(a.pct45, 1),
            presents: a.presents, closes: a.closes, contracte: rd(a.con) };
        });
        const ax = Lqs.byAxis(M.rows, 'campaign', M.adsByAd);
        out.campagnes = ax.rows.slice(0, 8).map(source);
      }
      out.aSavoir = 'LQS : note du LEAD sur ses réponses (barème de l\'onglet Qualité leads, modifiable : changer le barème recalcule tout l\'historique). ' +
        'Leads entrés = leads arrivés (ou réinscrits) dans la période, à leur date réelle d\'entrée. Vue rdv et tableau closers : RDV DATÉS dans la période, avec la note du lead. ' +
        'MQS : null sous 5 leads notés. Mêmes chiffres que l\'onglet « ⭐ Qualité leads » pour la même période.';
      if (avert.length) out.avertissements = avert.slice(0, 8);
      return out;
    },
  },
];

const BY_NAME = {};
TOOLS.forEach(function (t) { BY_NAME[t.name] = t; });

function claudeTools() {
  return TOOLS.map(function (t) { return { name: t.name, description: t.description, input_schema: t.input_schema }; });
}
async function runTool(name, input) {
  const t = BY_NAME[name];
  if (!t) return { error: 'outil inconnu : ' + name };
  try { return await t.run(input || {}); }
  catch (e) { return { error: e && e.message ? e.message : String(e) }; }
}
function has(name) { return !!BY_NAME[name]; }

module.exports = { TOOLS: TOOLS, claudeTools: claudeTools, runTool: runTool, has: has, BUDGET: BUDGET };
