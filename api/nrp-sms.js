// ============================================================================
// api/nrp-sms.js — SMS AUTOMATIQUES SUR LES « NRP » (05/12/2026, demande d'Adrien)
// ----------------------------------------------------------------------------
// 30 % des leads ne sont jamais joints au téléphone. Quand le setter note
// « pas de réponse », la fiche passe en NRP 1 → NRP 2 → NRP 3 → All NRP, et
// jusqu'ici rien ne partait vers le prospect. Ce module envoie :
//   · étape « nrp1 »  — 1er SMS dès que la fiche est en NRP 1 ou NRP 2 :
//     « j'ai essayé de vous appeler… choisissez un créneau ici : {lien} » ;
//   · étape « final » — dernier SMS (+ e-mail) dès NRP 3 ou All NRP.
// Un SMS par étape et par fiche, jamais deux le même passage.
//
// LIEN = CELUI DU SETTER ASSIGNÉ (décision d'Adrien, 05/12/2026) : lien court
// /r/{jeton} (api/relance-lien.js, `lienRdv: 'setter'` sur le lien) → type de
// RDV attribué au setter (`attributedSetterSlug`), sinon setter de repli de
// _config/relances. Le RDV compte en Setting, commission au setter qui a fait
// les appels. Sans lien setter possible : rien ne part (motif noté).
//
// PAS D'ENVOI VERS LES ANCIENS NRP : les fiches ne portent pas la date de
// passage en NRP. À l'activation (et au passage en production), le module
// PHOTOGRAPHIE les fiches déjà en NRP (`nrp_sms/{leadId}.base` = étape vue) :
// elles ne reçoivent rien tant qu'elles restent à cette étape. Seul un
// passage en NRP survenu APRÈS déclenche un SMS. En plus, une fiche entrée
// (ou revenue par opt-in) il y a plus de `maxAgeJours` est ignorée.
//
// GARDE-FOUS : plage et jours de _config/relances (9 h – 19 h Paris, ni
// dimanche ni férié), exclusions du module Relances (client, faux numéro,
// disqualifié, pas intéressé, STOP SMS, contact bloqué, exclu définitif, RDV
// à venir, séquence de relance en cours), détecteur de prix, plafond par jour.
// Un rappel programmé par le setter N'EMPÊCHE PAS le SMS (c'est le cas normal
// après un NRP), un opt-in récent non plus.
//
// RÉGLAGES `_config/nrp_sms` (Admin SDK seul) : actif (FAUX par défaut),
// modeTest (VRAI par défaut : seul le téléphone de test de _config/relances
// reçoit ; les autres fiches sont notées « à blanc »), plafondJour, maxAgeJours,
// etapes.{nrp1,final}.{actif,texte}, etapes.final.{email,objet,texteEmail},
// accroches.{clé} (phrase personnalisée, voir plus bas).
//
// PERSONNALISATION (05/12/2026, demande d'Adrien : « que les SMS fassent
// prendre RDV et soient adaptés à chaque personne ») : {{accroche}} = UNE
// phrase qui reprend ce que le prospect a répondu, par des règles FIXES
// (jamais d'IA : ces SMS partent sans relecture). Ordre :
//   1. sa réponse à « Qu'est-ce qui vous pèse le plus ? » (même lecture que
//      les séquences d'après-RDV : api/_profilQuiz.js) ;
//   2. sinon le pilier prioritaire de l'ancien diagnostic (quiz.pilier_prioritaire) ;
//   3. sinon « j'ai lu vos réponses » s'il a rempli un questionnaire ;
//   4. sinon une phrase neutre.
// La clé retenue (`variante`) est notée sur chaque envoi : l'onglet compte,
// par étape et par accroche, SMS envoyés → liens ouverts → RDV pris, pour
// garder les phrases qui font réserver.
// Textes écrits en alphabet GSM (ni ê, ç, ’ ni « ») : un SMS reste à
// 2 segments au lieu de 5 ; la typographie collée par erreur est remplacée
// à l'envoi (nettoyerSms).
// Production = « PRODUCTION » tapé. Page : admin-relances.html, onglet 📞.
//
// DONNÉES (Admin SDK seul, aucune règle Firestore) :
//   nrp_sms/{leadId}             { base, baseAt, envois:{nrp1,final}, aBlanc,
//                                  essais, dernierEnvoiA, dernierMotif }
//   nrp_sms_compteurs/{AAAA-MM-JJ} { envois }
// Sur la fiche : AJOUTS seulement (communications[] `source: 'nrp_sms'`,
// timeline_history[]).
//
// APPELS
//   GET  Bearer <CRON_SECRET>            → passage (cron */10)
//   GET  ?action=etat     (admin)        → réglages, compteurs, derniers envois
//   POST {action:'simuler'}  (admin)     → ce que ferait le passage, rien d'envoyé
//   POST {action:'config', patch, confirmation?} (admin)
//   POST {action:'test', etape}  (admin) → envoie l'étape aux coordonnées de test
// ============================================================================

const { db, admin } = require('./_firebaseAdmin');
const { requireAdmin } = require('./_verifyFirebaseAuth');
const parseBody = require('./_parseBody');
const { phoneNormalized } = require('./_leadLookup');
const R = require('./_relances');
const PQ = require('./_profilQuiz');
const PR = require('./_parcoursRdv');

/* Expéditeur (05/12/2026, demande d'Adrien) : le nom « adrienemily », comme le
   parcours RDV (service d'envoi Twilio de _config/twilio, numéro français
   seulement). Non livré → renvoyé UNE fois depuis le 09 (repliNonLivres).
   Le prospect ne peut pas répondre à ce nom : le SMS l'envoie au lien. */
const NRP_EXPEDITEUR = 'adrienemily';
const REPLI_APRES_MS = 3 * 60000, REPLI_AVANT_MS = 3 * 3600000;

const Core = R.Core;
const FV = admin.firestore.FieldValue;
const JOUR_MS = 86400000;
const MAX_PAR_PASSAGE = 25;
const RESERVATION_MS = 10 * 60000;
const ESSAIS_MAX = 3;

/* Étape de la fiche → étape d'envoi. */
const ETAPE_DE = { nrp1: 'nrp1', nrp2: 'nrp1', nrp3: 'final', all_nrp: 'final' };
const STAGES = Object.keys(ETAPE_DE);

const DEFAUTS = {
  actif: false,
  modeTest: true,
  plafondJour: 60,
  maxAgeJours: 60,
  etapes: {
    nrp1: {
      actif: true,
      texte: 'Bonjour {{prenom}},\nC\'est {{setter}}, de l\'équipe d\'Adrien et Emily. J\'ai essayé de vous appeler.\n\n{{accroche}} {{detail}}\n\n{{objectif}}\n\nVotre créneau :\n{{lien_rdv}}',
    },
    final: {
      actif: true,
      texte: 'Bonjour {{prenom}},\n{{setter}} à nouveau. Je n\'arrive pas à vous joindre, c\'est mon dernier message.\n\n{{accroche}} {{detail}}\n\n{{objectif}}\n\nSi le sujet compte toujours :\n{{lien_rdv}}',
      email: true,
      objet: 'Votre appel offert, {{prenom}}',
      texteEmail: 'Bonjour {{prenom}},\n\nJ\'ai essayé de vous joindre plusieurs fois par téléphone, sans succès.\n\n{{accroche}} {{detail}}\n\nC\'est exactement le genre de sujet qu\'un expert peut regarder avec vous. {{objectif}}\n\nJe ne vais pas insister. Choisissez le créneau qui vous arrange ici :\n{{lien_rdv}}\n\nBelle journée,\n{{setter}}\nL\'équipe d\'Adrien et Emily',
    },
  },
  /* {{accroche}} : une phrase par profil (voir profilSms). Modifiables dans
     l'onglet ; une clé vide reprend le texte par défaut. */
  accroches: {
    rentabilite: 'Vous nous avez dit faire du chiffre sans qu\'il vous en reste assez à la fin.',
    operationnel: 'Vous nous avez dit que l\'opérationnel vous prend tout votre temps.',
    vie: 'Vous nous avez dit que votre entreprise a avalé votre vie.',
    equipe: 'Vous nous avez dit que vos salariés viennent vous voir pour tout.',
    plafond: 'Vous nous avez dit que votre chiffre d\'affaires plafonne.',
    delegation: 'Votre diagnostic montre que la délégation est votre premier levier.',
    systematisation: 'Votre diagnostic montre que structurer votre organisation est votre premier levier.',
    pilotage: 'Votre diagnostic montre que piloter avec les bons chiffres est votre premier levier.',
    croissance: 'Votre diagnostic montre que la croissance commerciale est votre premier levier.',
    questionnaire: 'J\'ai lu vos réponses au questionnaire.',
    aucune: 'Vous avez demandé à échanger avec notre équipe.',
  },
};

/* Anciens textes par défaut (avant le 05/12/2026 midi) : un texte enregistré
   identique à l'un d'eux est remplacé par le nouveau texte par défaut. */
const ANCIENS_TEXTES = {
  nrp1: ['Bonjour {{prenom}}, c\'est {{setter}}, de l\'équipe d\'Adrien et Emily. J\'ai essayé de vous appeler. {{accroche}} {{detail}} {{objectif}} Votre créneau : {{lien_rdv}}',
    'Bonjour {{prenom}}, c\'est {{setter}}, de l\'équipe d\'Adrien et Emily. J\'ai essayé de vous appeler. {{accroche}} Un expert peut faire le point avec vous en 30 min, c\'est offert. Choisissez votre créneau ici : {{lien_rdv}}'],
  final: ['Bonjour {{prenom}}, {{setter}} à nouveau. Je n\'arrive pas à vous joindre, c\'est mon dernier message. {{accroche}} {{detail}} {{objectif}} Si le sujet compte toujours : {{lien_rdv}}',
    'Bonjour {{prenom}}, {{setter}} à nouveau. Je n\'arrive pas à vous joindre et je ne veux pas insister, c\'est mon dernier message. {{accroche}} Si le sujet compte toujours pour vous, réservez vos 30 min offertes avec un expert ici : {{lien_rdv}}'],
  texteEmail: ['Bonjour {{prenom}},\n\nJ\'ai essayé de vous joindre plusieurs fois par téléphone, sans succès.\n\n{{accroche}} C\'est exactement le genre de sujet qu\'un expert peut regarder avec vous.\n\nJe ne vais pas insister. Si vous souhaitez faire le point sur votre entreprise avec un expert (30 minutes, offert), choisissez le créneau qui vous arrange ici :\n{{lien_rdv}}\n\nBelle journée,\n{{setter}}\nL\'équipe d\'Adrien et Emily'],
};

/* ── {{detail}} et {{objectif}} : SES réponses, en phrases courtes ────────
   Règles fixes (aucune IA : ces SMS partent sans relecture). Une phrase par
   réponse reconnue par _profilQuiz.js (MIROIRS, rang = miroirsIdx). Alphabet
   GSM seulement (ni ê, â, î, ô, û, ç, ’, «) : sinon tout le SMS passe en
   Unicode et coûte deux fois plus. */
const DETAILS_SMS = {
  m_marge: ['Vous ne connaissez pas la marge de chacune de vos offres.'],
  m_sommeil: ['La trésorerie vous fait parfois mal dormir.'],
  m_2semaines: ['Votre entreprise ne tiendrait pas 2 semaines sans vous.'],
  m_autonome: ['Un nouveau salarié ne devient pas autonome sans vous.'],
  m_consignes: ['Vous répétez sans cesse les consignes.'],
  m_charge: ['Quand l\'activité monte, c\'est vous qui absorbez tout.'],
  m_levier: ['Vous ne savez pas quel levier actionner pour grandir.'],
  m_heures: ['Vous travaillez 50 à 60 h par semaine.', 'Vous travaillez plus de 60 h par semaine.'],
  m_rythme: ['Vous nous avez dit que vous étiez à bout.', 'Vous tenez, mais c\'est tendu.'],
  m_duree: ['Et cela dure depuis plus de 3 ans.', 'Et cela dure depuis plus d\'un an.', 'Et cela dure depuis des mois.'],
  m_tente: ['Vous avez déjà essayé de déléguer', 'Vous avez déjà essayé d\'embaucher', 'Vous avez déjà essayé de bloquer du temps',
    'Vous avez déjà essayé de travailler plus tard', 'Vous avez déjà recruté un bras droit', 'Vous avez déjà écrit des procédures',
    'Vous avez déjà essayé les réunions d\'équipe', 'Vous avez déjà essayé d\'augmenter vos prix', 'Vous avez déjà essayé de réduire vos charges',
    'Vous avez déjà essayé de faire plus de volume', 'Vous en avez déjà parlé à votre comptable', 'Vous avez déjà essayé de nouveaux outils'],
};
const SUFFIXE_TENTE = ', sans que cela suffise.';
/* Ordre de lecture des réponses selon ce qui lui pèse le plus. */
const PRIORITE_DETAILS = {
  rentabilite: ['m_marge', 'm_sommeil', 'm_levier', 'm_tente'],
  operationnel: ['m_heures', 'm_2semaines', 'm_rythme', 'm_tente'],
  vie: ['m_rythme', 'm_heures', 'm_2semaines', 'm_tente'],
  equipe: ['m_consignes', 'm_autonome', 'm_charge', 'm_tente'],
  plafond: ['m_levier', 'm_charge', 'm_heures', 'm_tente'],
  autre: ['m_heures', 'm_2semaines', 'm_levier', 'm_marge', 'm_consignes', 'm_autonome', 'm_charge', 'm_tente'],
};
/* Son résultat voulu dans 12 mois (MIROIRS m_12mois, même ordre). */
const OBJECTIFS_SMS = ['une rentabilité solide', 'une entreprise qui tourne sans vous', 'travailler moins sans perdre de chiffre', 'une équipe autonome'];
const OBJECTIF_AVEC = 'Votre objectif : {{x}}. Un expert vous montre comment y arriver en 30 min, c\'est offert.';
const OBJECTIF_SANS = 'Un expert peut faire le point avec vous en 30 min, c\'est offert.';
/* Au-delà, le SMS perd d'abord sa 2e phrase de détail, puis la 1re, puis l'objectif. */
const SEGMENTS_MAX = 3;

/* Libellés des accroches (onglet, statistiques). */
const LIB_ACCROCHE = {
  rentabilite: 'Pèse le plus : rentabilité', operationnel: 'Pèse le plus : noyé dans l\'opérationnel', vie: 'Pèse le plus : entreprise qui avale sa vie',
  equipe: 'Pèse le plus : salariés qui remontent tout', plafond: 'Pèse le plus : chiffre qui plafonne',
  delegation: 'Diagnostic : délégation', systematisation: 'Diagnostic : systématisation', pilotage: 'Diagnostic : pilotage',
  croissance: 'Diagnostic : croissance', questionnaire: 'Questionnaire sans réponse reconnue', aucune: 'Sans questionnaire',
};
const ACCROCHES = Object.keys(DEFAUTS.accroches);
const VARIABLES_NRP = ['prenom', 'setter', 'lien_rdv', 'accroche', 'detail', 'objectif'];

const CHAMPS = ['nom', 'prenom', 'fullName', 'telephone', 'email', 'stage', 'status', 'isClient', 'clientSince',
  'assignedTo', 'createdAt', 'importedCreatedAt', 'dateWebinaire', 'lastOptinAt', 'smsOptedOut', 'smsOptOut',
  '_merged', 'followUps', 'quiz', 'formAnswers'];

/* ── Réglages ──────────────────────────────────────────────────────────── */
async function config() {
  const s = await db.collection('_config').doc('nrp_sms').get();
  const d = s.exists ? (s.data() || {}) : {};
  const etapes = {};
  ['nrp1', 'final'].forEach(function (k) {
    etapes[k] = Object.assign({}, DEFAUTS.etapes[k], (d.etapes && d.etapes[k]) || {});
    if (ANCIENS_TEXTES[k].indexOf(etapes[k].texte) >= 0) etapes[k].texte = DEFAUTS.etapes[k].texte;
  });
  if (ANCIENS_TEXTES.texteEmail.indexOf(etapes.final.texteEmail) >= 0) etapes.final.texteEmail = DEFAUTS.etapes.final.texteEmail;
  const accroches = {};
  ACCROCHES.forEach(function (k) {
    const v = d.accroches && typeof d.accroches[k] === 'string' ? d.accroches[k].trim() : '';
    accroches[k] = v || DEFAUTS.accroches[k];
  });
  return Object.assign({}, DEFAUTS, d, { etapes: etapes, accroches: accroches });
}

function checkCron(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const h = req.headers.authorization || '';
  const bearer = h.startsWith('Bearer ') ? h.slice(7).trim() : null;
  return bearer === secret || req.headers['x-api-key'] === secret;
}

function estBloque(l, blocs) {
  const n = phoneNormalized(l.telephone);
  if (n && blocs['phone:' + n.replace(/\//g, '_')]) return true;
  const e = String(l.email || '').trim().toLowerCase();
  return !!(e && blocs['email:' + e.replace(/\//g, '_')]);
}

/* Motif d'exclusion, ou null. Règles du module Relances, sauf « rappel
   programmé » et « opt-in récent », normaux après un NRP. */
function motifExclusion(l, ctx, now) {
  if (estBloque(l, ctx.blocs)) return 'bloque';
  const m = Core.exclusion(l, { exclus: ctx.exclus, rdvAVenir: ctx.rdvAVenir, enSequence: ctx.enSequence, now: now, optinRecentJours: 0 });
  if (m && m !== 'rappel_prevu' && m !== 'optin_recent' && m !== 'sans_coordonnees') return m;
  if (!Core.telephoneE164(l.telephone)) return 'sans_telephone';
  return null;
}

function cle(k, v) { const o = {}; o[k] = v; return o; }
function premierMot(s) {
  const m = String(s || '').trim().split(/\s+/)[0] || '';
  return /@/.test(m) ? '' : m; /* jamais une adresse e-mail dans un SMS */
}

/* Profil SMS d'une fiche : { cle, accroche }. Règles fixes, ordre en tête. */
function sansAccent(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
}
const PILIERS = { delegation: 'delegation', systematisation: 'systematisation', pilotage: 'pilotage', croissance: 'croissance' };
function cleProfil(lead, p) {
  if (p === undefined) { try { p = PQ.profilDe(lead || {}); } catch (e) { p = null; } }
  if (p && p.douleur && DEFAUTS.accroches[p.douleur]) return p.douleur;
  const q = lead && lead.quiz && typeof lead.quiz === 'object' ? lead.quiz : null;
  const pil = q ? PILIERS[sansAccent(q.pilier_prioritaire)] : null;
  if (pil) return pil;
  const aRepondu = (q && Array.isArray(q.reponses) && q.reponses.length > 0)
    || (Array.isArray(lead && lead.formAnswers) && lead.formAnswers.length > 0);
  return aRepondu ? 'questionnaire' : 'aucune';
}
/* Phrases de détail (2 au plus, dans l'ordre de PRIORITE_DETAILS ; la durée
   vient en 2e, elle complète la 1re) et objectif à 12 mois. */
function detailsDe(cle, idx) {
  idx = idx || {};
  const ordre = PRIORITE_DETAILS[cle] || PRIORITE_DETAILS.autre;
  const out = [];
  for (let i = 0; i < ordre.length && !out.length; i++) {
    const k = ordre[i], r = idx[k];
    if (r === undefined || !DETAILS_SMS[k] || !DETAILS_SMS[k][r]) continue;
    out.push(k === 'm_tente' ? DETAILS_SMS[k][r] + SUFFIXE_TENTE : DETAILS_SMS[k][r]);
  }
  if (!out.length) return out;
  if (idx.m_duree !== undefined && DETAILS_SMS.m_duree[idx.m_duree]) { out.push(DETAILS_SMS.m_duree[idx.m_duree]); return out; }
  for (let i = 0; i < ordre.length && out.length < 2; i++) {
    const k = ordre[i], r = idx[k];
    if (r === undefined || !DETAILS_SMS[k] || !DETAILS_SMS[k][r]) continue;
    const t = k === 'm_tente' ? DETAILS_SMS[k][r] + SUFFIXE_TENTE : DETAILS_SMS[k][r];
    if (out.indexOf(t) < 0) out.push(t);
  }
  return out;
}
function objectifDe(idx) {
  const r = idx ? idx.m_12mois : undefined;
  return r !== undefined && OBJECTIFS_SMS[r] ? OBJECTIF_AVEC.replace('{{x}}', OBJECTIFS_SMS[r]) : OBJECTIF_SANS;
}
function profilSms(lead, cfg) {
  let p = null;
  try { p = PQ.profilDe(lead || {}); } catch (e) { p = null; }
  const cle = cleProfil(lead, p);
  const idx = (p && p.miroirsIdx) || {};
  return { cle: cle, accroche: (cfg.accroches && cfg.accroches[cle]) || DEFAUTS.accroches[cle],
    details: detailsDe(cle, idx), objectif: objectifDe(idx) };
}
/* Profil d'exemple pour l'essai : l'accroche choisie et des réponses typiques. */
function profilExemple(cle, cfg) {
  const idx = { m_marge: 0, m_sommeil: 0, m_2semaines: 0, m_autonome: 0, m_consignes: 0, m_charge: 0, m_levier: 0,
    m_heures: 0, m_rythme: 1, m_duree: 1, m_tente: 0 };
  const obj = { rentabilite: 0, operationnel: 1, vie: 2, equipe: 3, plafond: 1 };
  if (obj[cle] !== undefined) idx.m_12mois = obj[cle];
  const sans = cle === 'questionnaire' || cle === 'aucune';
  return { cle: cle, accroche: (cfg.accroches && cfg.accroches[cle]) || DEFAUTS.accroches[cle],
    details: sans ? [] : detailsDe(cle, idx), objectif: sans ? OBJECTIF_SANS : objectifDe(idx) };
}

/* Typographie collée par erreur → équivalent GSM (sinon le SMS entier passe
   en Unicode : 70 caractères par segment au lieu de 160). */
function nettoyerSms(t) {
  return String(t || '')
    .replace(/[\u2018\u2019\u02BC\u00B4]/g, '\'').replace(/[\u00AB\u00BB\u201C\u201D]/g, '"')
    .replace(/\u2026/g, '...').replace(/[\u2013\u2014]/g, '-').replace(/[\u00A0\u202F\u2009]/g, ' ')
    .replace(/\u0153/g, 'oe').replace(/\u0152/g, 'OE')
    .replace(/[ \t]{2,}/g, ' ').replace(/ +([.,])/g, '$1').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function variablesInconnues(t) {
  const out = [], re = /\{\{\s*([a-z_0-9]+)\s*\}\}/g;
  let m;
  while ((m = re.exec(String(t || ''))) !== null) if (VARIABLES_NRP.indexOf(m[1]) < 0 && out.indexOf(m[1]) < 0) out.push(m[1]);
  return out;
}
/* Texte d'un SMS tel qu'il partirait (lien réel ou lien type de 37 caractères). */
/* Core.remplir garde une variable vide telle quelle : {{detail}} vide = rien. */
function remplirNrp(t, v) {
  return Core.remplir(t, v).replace(/\{\{\s*(detail|objectif)\s*\}\}/g, '').replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n');
}
/* Caractère hors alphabet GSM (prénom « Françoise », « Jérôme »…) → sa lettre
   de base, pour que le SMS reste en GSM. */
function gsm(t) {
  return String(t || '').split('').map(function (ch) {
    if (!Core.segmentsSms(ch).unicode) return ch;
    const b = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return b && !Core.segmentsSms(b).unicode ? b : '';
  }).join('');
}
/* Valeurs des variables, ajustées pour tenir en SEGMENTS_MAX segments :
   on retire la 2e phrase de détail, puis la 1re, puis l'objectif. */
function valeursSms(gabarit, lead, setterNom, prof, lien) {
  const det = (prof.details || []).slice(0, 2);
  const essais = [[det, prof.objectif], [det.slice(0, 1), prof.objectif], [[], prof.objectif], [[], OBJECTIF_SANS]];
  let v = null;
  for (let i = 0; i < essais.length; i++) {
    v = { prenom: Core.prenom(lead), setter: setterNom, accroche: prof.accroche, detail: essais[i][0].join(' '),
      objectif: essais[i][1] || OBJECTIF_SANS, lien_rdv: lien || 'https://team.alteore.com/r/AbCdEfGhIj' };
    if (Core.segmentsSms(gsm(nettoyerSms(remplirNrp(gabarit, v)))).segments <= SEGMENTS_MAX) return v;
  }
  return v;
}
function texteSms(e, lead, setterNom, prof, lien) {
  return gsm(nettoyerSms(remplirNrp(e.texte, valeursSms(e.texte, lead, setterNom, prof, lien))));
}

function texteVersHtml(t) {
  const esc = String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#1f2937">'
    + esc.replace(/(https:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br>') + '</div>';
}

async function envoyerEmail(objet, texte, email, compte) {
  if (!email || !/@/.test(email)) return { ok: false, erreur: 'email_invalide' };
  if (Core.contientPrix(objet + ' ' + texte)) return { ok: false, erreur: 'texte_contient_un_prix' };
  try {
    const { sendEmailFromAccount } = require('./_gmailSend');
    const r = await sendEmailFromAccount({ accountKey: compte || 'strategie', to: email, subject: objet,
      bodyHtml: texteVersHtml(texte), bodyText: texte });
    if (!r || !r.ok) return { ok: false, erreur: (r && r.error) || 'echec_gmail' };
    return { ok: true, id: r.messageId || null };
  } catch (err) {
    return { ok: false, erreur: (err && err.message) || 'echec_gmail' };
  }
}

/* Lien court du setter : le setter est relu AU CLIC (réattribution prise en
   compte), le type de RDV est celui du setter, jamais le lien public. */
async function lienSetter(leadId, test) {
  const t = await R.creerLien({ type: 'rdv', leadId: leadId, test: !!test, lienRdv: 'setting_ia', source: 'nrp_sms' });
  return R.urlLien(t);
}

/* ── Photographie des fiches déjà en NRP ───────────────────────────────── */
async function photographier(cfg) {
  const snap = await db.collection('leads').where('stage', 'in', STAGES).select('stage').get();
  const now = Date.now();
  let batch = db.batch(), n = 0, total = 0;
  for (const d of snap.docs) {
    batch.set(db.collection('nrp_sms').doc(d.id), { base: (d.data() || {}).stage || null, baseAt: now }, { merge: true });
    n++; total++;
    if (n >= 400) { await batch.commit(); batch = db.batch(); n = 0; }
  }
  if (n) await batch.commit();
  await db.collection('_config').doc('nrp_sms').set({ baselineAt: now, baselineNb: total }, { merge: true });
  return total;
}

/* ── Un passage ────────────────────────────────────────────────────────── */
async function passage(opts) {
  const dry = !!(opts && opts.dry);
  const cfg = await config();
  const relCfg = await R.config();
  const now = Date.now();
  const res = { ok: true, actif: cfg.actif === true, modeTest: cfg.modeTest !== false, ouvert: Core.ouvert(now, relCfg),
    envoyes: [], aBlanc: [], ecartes: {}, examines: 0 };

  if (!cfg.actif && !dry) { res.saute = 'inactif'; return res; }
  if (!cfg.baselineAt) {
    if (dry) { res.saute = 'photographie_a_faire'; return res; }
    res.photographies = await photographier(cfg);
    res.saute = 'photographie_faite';
    return res;
  }
  if (!dry) res.replis = await repliNonLivres(now);
  if (!res.ouvert && !dry) { res.saute = 'hors_plage'; return res; }

  const jour = Core.aujourdhui(now);
  const cRef = db.collection('nrp_sms_compteurs').doc(jour);
  const cSnap = await cRef.get();
  let envoisJour = cSnap.exists ? (+(cSnap.data() || {}).envois || 0) : 0;
  const plafond = Math.max(1, +cfg.plafondJour || DEFAUTS.plafondJour);
  const testTel = Core.telephoneE164(relCfg.testTelephone);

  const [snap, ctx, types, liste] = await Promise.all([
    (function () { const q = db.collection('leads').where('stage', 'in', STAGES); return q.select.apply(q, CHAMPS).get(); })(),
    R.contexteExclusions(),
    R.typesRdv(),
    R.membres(),
  ]);
  const ageMax = Math.max(1, +cfg.maxAgeJours || DEFAUTS.maxAgeJours) * JOUR_MS;
  /* Rattrapage (05/12/2026, demande d'Adrien) : les fiches photographiées à
     l'activation mais ENTRÉES (ou revenues par opt-in) depuis cette date
     reçoivent quand même leur SMS. Simulation : opts.rattrapageJours. */
  const rattrapage = (opts && opts.rattrapageJours) ? now - Math.min(30, Math.max(1, Math.round(+opts.rattrapageJours))) * JOUR_MS : (+cfg.rattrapageDepuis || 0);
  if (rattrapage) res.rattrapageDepuis = rattrapage;

  function ecarter(motif) { res.ecartes[motif] = (res.ecartes[motif] || 0) + 1; }

  /* 1. Filtre sans lecture supplémentaire. */
  const candidats = [];
  snap.forEach(function (d) {
    const l = Object.assign({ id: d.id }, d.data() || {});
    res.examines++;
    const etape = ETAPE_DE[l.stage];
    if (!etape || !cfg.etapes[etape] || cfg.etapes[etape].actif === false) { ecarter('etape_desactivee'); return; }
    const recent = Math.max(Core.dateEntree(l), Core.msDe(l.lastOptinAt));
    if (!recent || recent < now - ageMax) { ecarter('trop_ancien'); return; }
    const m = motifExclusion(l, ctx, now);
    if (m) { ecarter(m); return; }
    candidats.push({ l: l, etape: etape, recent: recent });
  });

  /* 2. État d'envoi de chaque candidat. */
  const refs = candidats.map(function (c) { return db.collection('nrp_sms').doc(c.l.id); });
  const etats = {};
  for (let i = 0; i < refs.length; i += 300) {
    const part = refs.slice(i, i + 300);
    if (!part.length) continue;
    const docs = await db.getAll.apply(db, part);
    docs.forEach(function (s) { etats[s.id] = s.exists ? (s.data() || {}) : null; });
  }

  const aTraiter = [];
  candidats.forEach(function (c) {
    const e = etats[c.l.id];
    if (e && e.base === c.l.stage && !(rattrapage && c.recent >= rattrapage)) { ecarter('deja_en_nrp_a_l_activation'); return; }
    const envois = (e && e.envois) || {};
    if (envois.final) { ecarter('deja_fait'); return; }
    const deja = envois[c.etape];
    if (deja && (deja.etat === 'envoye' || (deja.etat === 'reserve' && now - (+deja.at || 0) < RESERVATION_MS))) { ecarter('deja_fait'); return; }
    if (e && (+e.essais || 0) >= ESSAIS_MAX) { ecarter('echecs_repetes'); return; }
    /* Lien : TOUJOURS celui de l'Audit stratégique marqué « Setting IA » (décision
       d'Adrien du 05/12/2026 : un RDV né du SMS automatique n'est attribué à
       aucun setter). Le prénom signé est celui du setter assigné, sinon du repli. */
    if (!R.typePublic(types, relCfg)) { ecarter('sans_lien_audit'); return; }
    let m = R.membre(liste, c.l.assignedTo);
    const choix = { setter: m ? c.l.assignedTo : relCfg.setterRepli };
    if (!m) m = relCfg.setterRepli ? R.membre(liste, relCfg.setterRepli) : null;
    if (!m) { ecarter('sans_setter'); return; }
    if (e && e.base === c.l.stage) res.rattrapes = (res.rattrapes || 0) + 1;
    aTraiter.push({ l: c.l, etape: c.etape, setter: premierMot(m.nom), setterSlug: choix.setter, etat: e, prof: profilSms(c.l, cfg) });
  });
  res.dus = aTraiter.length;

  for (let i = 0; i < aTraiter.length && i < MAX_PAR_PASSAGE; i++) {
    const a = aTraiter[i];
    const tel = Core.telephoneE164(a.l.telephone);
    const estTest = res.modeTest && !(testTel && tel === testTel);
    const ligne = { leadId: a.l.id, nom: a.l.nom || '', etape: a.etape, setter: a.setter, variante: a.prof.cle };
    if (dry) {
      ligne.texte = texteSms(cfg.etapes[a.etape], a.l, a.setter, a.prof, null);
      ligne.segments = Core.segmentsSms(ligne.texte).segments;
      (estTest ? res.aBlanc : res.envoyes).push(ligne);
      continue;
    }
    if (envoisJour >= plafond) { res.plafondAtteint = true; break; }

    const ref = db.collection('nrp_sms').doc(a.l.id);
    if (estTest) {
      await ref.set({ aBlanc: cle(a.etape, now), dernierMotif: 'mode_test', variante: a.prof.cle }, { merge: true });
      res.aBlanc.push(ligne);
      continue;
    }
    /* Réservation : deux passages simultanés n'envoient jamais deux fois. */
    const pris = await db.runTransaction(async function (tx) {
      const s = await tx.get(ref);
      const d = s.exists ? (s.data() || {}) : {};
      const ev = (d.envois || {})[a.etape];
      if (ev && (ev.etat === 'envoye' || (ev.etat === 'reserve' && now - (+ev.at || 0) < RESERVATION_MS))) return false;
      tx.set(ref, { envois: cle(a.etape, { etat: 'reserve', at: now }) }, { merge: true });
      return true;
    });
    if (!pris) { ecarter('deja_fait'); continue; }

    const r = await envoyerEtape(a.l, a.etape, a.setter, cfg, relCfg, false, null, a.prof);
    if (r.sms.ok) {
      envoisJour++;
      await ref.set({
        envois: cle(a.etape, { etat: 'envoye', at: Date.now(), sid: r.sms.id || null, expediteur: r.sms.expediteur || null,
          texte: r.texte, setter: a.setterSlug,
          email: r.email ? (r.email.ok ? 'envoye' : r.email.erreur) : null, lien: r.lien,
          variante: a.prof.cle, segments: Core.segmentsSms(r.texte).segments }),
        dernierEnvoiA: Date.now(), dernierMotif: null, nom: a.l.nom || '',
      }, { merge: true });
      await tracer(a.l.id, a.etape, r);
      res.envoyes.push(ligne);
    } else {
      await ref.set({ envois: cle(a.etape, FV.delete()), essais: FV.increment(1), dernierMotif: r.sms.erreur || 'echec' }, { merge: true });
      ligne.erreur = r.sms.erreur;
      (res.echecs = res.echecs || []).push(ligne);
    }
  }
  if (!dry && res.envoyes.length) await cRef.set({ envois: FV.increment(res.envoyes.length) }, { merge: true });
  return res;
}

/* SMS « adrienemily » non livré par l'opérateur (statut Twilio undelivered /
   failed, lu entre 3 min et 3 h après l'envoi) → renvoyé une fois depuis le 09,
   au téléphone ACTUEL de la fiche. Trace : envois.{etape}.repli. */
async function repliNonLivres(now) {
  const out = [];
  const snap = await db.collection('nrp_sms').where('dernierEnvoiA', '>=', now - REPLI_AVANT_MS).limit(200).get().catch(function () { return null; });
  if (!snap) return out;
  for (const d of snap.docs) {
    const ev = (d.data() || {}).envois || {};
    for (const k of ['nrp1', 'final']) {
      const e = ev[k];
      if (!e || e.etat !== 'envoye' || e.expediteur !== 'adrienemily' || !e.sid || !e.texte || e.repli) continue;
      const age = now - (+e.at || 0);
      if (age < REPLI_APRES_MS || age > REPLI_AVANT_MS) continue;
      const st = await PR.statutSmsAlpha(e.sid);
      if (st !== 'undelivered' && st !== 'failed') continue;
      const ref = d.ref;
      const pris = await db.runTransaction(async function (tx) {
        const s2 = await tx.get(ref);
        const e2 = (((s2.data() || {}).envois) || {})[k] || {};
        if (e2.repli) return false;
        tx.set(ref, { envois: { [k]: { repli: { etat: 'reserve', at: Date.now(), motif: st } } } }, { merge: true });
        return true;
      });
      if (!pris) continue;
      const l = await db.collection('leads').doc(d.id).get().catch(function () { return null; });
      const tel = l && l.exists ? Core.telephoneE164((l.data() || {}).telephone) : null;
      const r = tel ? await PR.envoyerSms(tel, e.texte, 'numero') : { ok: false, erreur: 'telephone_absent' };
      await ref.set({ envois: { [k]: { repli: { etat: r.ok ? 'envoye' : 'echec', at: Date.now(), motif: st, sid: r.id || null, erreur: r.ok ? null : (r.erreur || 'echec') } } } }, { merge: true });
      out.push({ id: d.id, etape: k, motif: st, resultat: r.ok ? 'envoye' : 'echec' });
    }
  }
  return out;
}

/* Envoie une étape (SMS, + e-mail pour la dernière). */
async function envoyerEtape(lead, etape, setterNom, cfg, relCfg, test, vers, prof) {
  const e = cfg.etapes[etape];
  prof = prof || profilSms(lead, cfg);
  const lien = await lienSetter(lead.id || null, test);
  const v = { prenom: Core.prenom(lead), setter: setterNom, lien_rdv: lien, accroche: prof.accroche,
    detail: (prof.details || []).join(' '), objectif: prof.objectif || OBJECTIF_SANS };
  const texte = texteSms(e, lead, setterNom, prof, lien);
  const out = { lien: lien, texte: texte, variante: prof.cle };
  out.sms = await PR.envoyerSms((vers && vers.tel) || Core.telephoneE164(lead.telephone), texte, NRP_EXPEDITEUR);
  if (etape === 'final' && e.email !== false && out.sms.ok) {
    const email = (vers && vers.email) || lead.email;
    if (email) out.email = await envoyerEmail(remplirNrp(e.objet, v), remplirNrp(e.texteEmail, v), email, relCfg.emailCompte);
  }
  return out;
}

async function tracer(leadId, etape, r) {
  const iso = new Date().toISOString();
  const comms = [{
    type: 'sms', direction: 'outbound', content: String(r.texte || '').slice(0, 2000), source: 'nrp_sms', auto: true,
    date: iso, createdAt: iso, providerMessageSid: r.sms.id || null, ownerName: 'SMS NRP auto',
  }];
  if (r.email && r.email.ok) {
    comms.push({ type: 'email', direction: 'outbound', content: 'E-mail « dernier essai » (NRP)', source: 'nrp_sms', auto: true,
      date: iso, createdAt: iso, ownerName: 'SMS NRP auto' });
  }
  try {
    await db.collection('leads').doc(leadId).update({
      communications: FV.arrayUnion.apply(FV, comms),
      timeline_history: FV.arrayUnion({
        text: '📞 SMS automatique après NRP — ' + (etape === 'final' ? 'dernier essai' + (r.email && r.email.ok ? ' (+ e-mail)' : '') : '1er SMS')
          + ' avec le lien de réservation du setter' + (r.variante ? ' (accroche : ' + (LIB_ACCROCHE[r.variante] || r.variante) + ')' : ''),
        date: R.dateFr(), color: '#a78bfa',
      }),
    });
  } catch (e) {
    console.warn('[nrp-sms] trace lead', leadId, e && e.message);
  }
}

/* ── Ce qui fait réserver : envoyés → liens ouverts → RDV, par accroche ──
   30 derniers jours. Un RDV pris APRÈS un SMS (14 jours au plus) est compté
   au DERNIER SMS parti avant lui ; un RDV par SMS au plus. */
const FENETRE_RDV_MS = 14 * JOUR_MS;
function jetonDe(url) { const m = /\/r\/([A-Za-z0-9]+)/.exec(String(url || '')); return m ? m[1] : null; }
async function statistiques(now) {
  now = now || Date.now();
  const depuis = now - 30 * JOUR_MS;
  const snap = await db.collection('nrp_sms').where('dernierEnvoiA', '>=', depuis).limit(1500).get().catch(function () { return null; });
  const envois = [];
  if (snap) snap.forEach(function (d) {
    const ev = (d.data() || {}).envois || {};
    ['nrp1', 'final'].forEach(function (k) {
      const e = ev[k];
      if (!e || e.etat !== 'envoye' || !(+e.at >= depuis)) return;
      envois.push({ leadId: d.id, etape: k, variante: e.variante || 'avant', at: +e.at, jeton: jetonDe(e.lien), clic: false, rdv: false });
    });
  });
  /* Liens ouverts. */
  const jetons = envois.map(function (x) { return x.jeton; }).filter(Boolean);
  const clics = {};
  for (let i = 0; i < jetons.length; i += 300) {
    const docs = await db.getAll.apply(db, jetons.slice(i, i + 300).map(function (t) { return db.collection('relance_liens').doc(t); }));
    docs.forEach(function (s) { if (s.exists && (+(s.data() || {}).clics || 0) > 0) clics[s.id] = true; });
  }
  envois.forEach(function (x) { x.clic = !!(x.jeton && clics[x.jeton]); });
  /* RDV pris après le SMS. */
  const parLead = {};
  envois.forEach(function (x) { (parLead[x.leadId] = parLead[x.leadId] || []).push(x); });
  const ids = Object.keys(parLead);
  for (let i = 0; i < ids.length; i += 30) {
    const bs = await db.collection('bookings').where('leadId', 'in', ids.slice(i, i + 30)).get().catch(function () { return null; });
    if (!bs) continue;
    bs.forEach(function (d) {
      const b = d.data() || {};
      const t = Core.msDe(b.createdAt);
      const liste = (parLead[b.leadId] || []).slice().sort(function (a, c) { return c.at - a.at; });
      for (let k = 0; k < liste.length; k++) {
        if (liste[k].at <= t && t - liste[k].at <= FENETRE_RDV_MS) { liste[k].rdv = true; break; }
      }
    });
  }
  const lignes = {};
  envois.forEach(function (x) {
    const k = x.etape + '|' + x.variante;
    const l = lignes[k] = lignes[k] || { etape: x.etape, variante: x.variante, libelle: LIB_ACCROCHE[x.variante] || 'Avant la personnalisation',
      envoyes: 0, cliques: 0, rdv: 0 };
    l.envoyes++;
    if (x.clic) l.cliques++;
    if (x.rdv) l.rdv++;
  });
  return Object.keys(lignes).map(function (k) { return lignes[k]; })
    .sort(function (a, b) { return a.etape === b.etape ? b.envoyes - a.envoyes : (a.etape === 'nrp1' ? -1 : 1); });
}

/* ── Page admin ────────────────────────────────────────────────────────── */
async function etat() {
  const cfg = await config();
  const relCfg = await R.config();
  const jour = Core.aujourdhui();
  const [c, derniers, stats] = await Promise.all([
    db.collection('nrp_sms_compteurs').doc(jour).get(),
    db.collection('nrp_sms').orderBy('dernierEnvoiA', 'desc').limit(40).get().catch(function () { return null; }),
    statistiques().catch(function (e) { console.warn('[nrp-sms] stats', e && e.message); return null; }),
  ]);
  const liste = [];
  if (derniers) derniers.forEach(function (d) {
    const x = d.data() || {};
    const ev = x.envois || {};
    const dernier = ev.final || ev.nrp1 || {};
    liste.push({ leadId: d.id, nom: x.nom || '', nrp1: ev.nrp1 ? ev.nrp1.at : null, final: ev.final ? ev.final.at : null,
      email: ev.final ? ev.final.email : null, at: x.dernierEnvoiA || null,
      variante: dernier.variante ? (LIB_ACCROCHE[dernier.variante] || dernier.variante) : null });
  });
  return { ok: true, config: cfg, defauts: DEFAUTS, envoisAujourdhui: c.exists ? (+(c.data() || {}).envois || 0) : 0,
    testTelephone: relCfg.testTelephone || '', testEmail: relCfg.testEmail || '', plage: { debut: relCfg.heureDebut, fin: relCfg.heureFin },
    derniers: liste, stats: stats, libAccroches: LIB_ACCROCHE, ordreAccroches: ACCROCHES };
}

async function majConfig(b, auth) {
  const p = (b && b.patch) || {};
  const cfg = await config();
  const patch = {};
  if (typeof p.actif === 'boolean') {
    patch.actif = p.actif;
    if (p.actif && !cfg.actif) patch.baselineAt = FV.delete(); /* nouvelle photographie */
  }
  if (typeof p.modeTest === 'boolean') {
    if (p.modeTest === false && cfg.modeTest !== false) {
      if (b.confirmation !== 'PRODUCTION') return { ok: false, code: 400, error: 'Tape PRODUCTION pour confirmer.' };
      patch.productionA = Date.now();
      patch.productionPar = auth.email || auth.uid || null;
      patch.baselineAt = FV.delete(); /* les fiches vues à blanc ne reçoivent rien après coup */
    }
    patch.modeTest = p.modeTest;
  }
  if (p.rattrapageJours != null && isFinite(+p.rattrapageJours) && +p.rattrapageJours >= 1) {
    patch.rattrapageDepuis = Date.now() - Math.min(30, Math.round(+p.rattrapageJours)) * JOUR_MS;
    patch.rattrapageJours = Math.min(30, Math.round(+p.rattrapageJours));
    patch.rattrapageA = Date.now();
  }
  if (p.plafondJour != null && isFinite(+p.plafondJour) && +p.plafondJour >= 1) patch.plafondJour = Math.min(500, Math.round(+p.plafondJour));
  if (p.maxAgeJours != null && isFinite(+p.maxAgeJours) && +p.maxAgeJours >= 1) patch.maxAgeJours = Math.min(365, Math.round(+p.maxAgeJours));
  if (p.etapes && typeof p.etapes === 'object') {
    const erreurs = [];
    const et = {};
    ['nrp1', 'final'].forEach(function (k) {
      const x = p.etapes[k];
      if (!x || typeof x !== 'object') return;
      const o = {};
      if (typeof x.actif === 'boolean') o.actif = x.actif;
      ['texte', 'objet', 'texteEmail'].forEach(function (f) {
        if (typeof x[f] !== 'string') return;
        const t = x[f].trim();
        if (!t) return;
        if (Core.contientPrix(t)) erreurs.push('Le texte ' + f + ' (' + k + ') contient un prix.');
        if (f !== 'objet' && f !== 'texteEmail' && t.indexOf('{{lien_rdv}}') < 0) erreurs.push('Le SMS ' + k + ' doit contenir {{lien_rdv}}.');
        const inc = variablesInconnues(t);
        if (inc.length) erreurs.push('Variable inconnue dans ' + f + ' (' + k + ') : {{' + inc.join('}}, {{') + '}}.');
        o[f] = t.slice(0, 2000);
      });
      if (k === 'final' && typeof x.email === 'boolean') o.email = x.email;
      et[k] = Object.assign({}, cfg.etapes[k], o);
    });
    if (erreurs.length) return { ok: false, code: 400, error: erreurs.join(' ') };
    if (Object.keys(et).length) patch.etapes = Object.assign({}, cfg.etapes, et);
  }
  if (p.accroches && typeof p.accroches === 'object') {
    const ac = {}, erreurs = [];
    ACCROCHES.forEach(function (k) {
      if (typeof p.accroches[k] !== 'string') return;
      const t = p.accroches[k].trim().slice(0, 300);
      if (Core.contientPrix(t)) erreurs.push('L\'accroche « ' + (LIB_ACCROCHE[k] || k) + ' » contient un prix.');
      if (/\{\{/.test(t)) erreurs.push('Pas de variable dans une accroche (' + (LIB_ACCROCHE[k] || k) + ').');
      ac[k] = t; /* vide = texte par défaut */
    });
    if (erreurs.length) return { ok: false, code: 400, error: erreurs.join(' ') };
    patch.accroches = ac;
  }
  patch.majA = Date.now();
  patch.majPar = auth.email || auth.uid || null;
  await db.collection('_config').doc('nrp_sms').set(patch, { merge: true });
  await db.collection('audit_log').add({ type: 'nrp_sms_config', par: patch.majPar, at: FV.serverTimestamp(),
    changes: Object.keys(patch).filter(function (k) { return k !== 'majA' && k !== 'majPar'; }) }).catch(function () {});
  return { ok: true };
}

async function test(b, auth) {
  const etape = b && b.etape === 'final' ? 'final' : 'nrp1';
  const cfg = await config();
  const vk = b && ACCROCHES.indexOf(b.variante) >= 0 ? b.variante : 'plafond';
  const prof = profilExemple(vk, cfg);
  const relCfg = await R.config();
  const tel = Core.telephoneE164(relCfg.testTelephone);
  if (!tel) return { ok: false, code: 400, error: 'Renseigne ton portable de test dans Relances → Réglages.' };
  const lead = { id: null, prenom: 'Julie', nom: 'Julie Test', telephone: tel, email: relCfg.testEmail || '' };
  /* Expéditeur : le prénom de l'admin dans l'équipe, sinon le setter de
     repli, sinon un prénom type. Jamais une adresse e-mail. */
  const liste = await R.membres();
  let moi = null;
  for (let i = 0; i < liste.length && !moi; i++) if (auth.uid && liste[i].uid === auth.uid) moi = liste[i];
  const repli = relCfg.setterRepli ? R.membre(liste, relCfg.setterRepli) : null;
  const setterNom = premierMot(moi && moi.nom) || premierMot(repli && repli.nom) || premierMot(auth.name) || 'Valentin';
  const r = await envoyerEtape(lead, etape, setterNom, cfg, relCfg, true,
    { tel: tel, email: relCfg.testEmail || '' }, prof);
  return { ok: r.sms.ok, error: r.sms.ok ? null : r.sms.erreur, texte: r.texte, email: r.email || null };
}

module.exports = async (req, res) => {
  try {
    if (req.method === 'GET' && checkCron(req)) {
      const r = await passage({ dry: false });
      res.status(200).json(r);
      return;
    }
    const auth = await requireAdmin(req, res);
    if (!auth) return;
    if (req.method === 'GET') { res.status(200).json(await etat()); return; }
    if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'Méthode non autorisée' }); return; }
    const b = parseBody(req) || {};
    let r;
    if (b.action === 'simuler') r = await passage({ dry: true, rattrapageJours: b.rattrapageJours ? +b.rattrapageJours : 0 });
    else if (b.action === 'config') r = await majConfig(b, auth);
    else if (b.action === 'test') r = await test(b, auth);
    else r = { ok: false, code: 400, error: 'Action inconnue' };
    res.status(r.code || 200).json(r);
  } catch (e) {
    console.error('[nrp-sms]', e && e.stack || e);
    res.status(500).json({ ok: false, error: (e && e.message) || 'Erreur serveur' });
  }
};

module.exports._test = { ETAPE_DE, DEFAUTS, motifExclusion, config, cleProfil, profilSms, profilExemple, detailsDe, nettoyerSms, texteSms, gsm, statistiques };
