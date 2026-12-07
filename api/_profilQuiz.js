// ============================================================================
// api/_profilQuiz.js — CE QUE LE PROSPECT A RÉPONDU AU QUESTIONNAIRE (05/12/2026)
// ----------------------------------------------------------------------------
// Règles FIXES (jamais d'IA) qui lisent le questionnaire d'une fiche :
// douleur (« Qu'est-ce qui vous pèse le plus ? »), citation de sa réponse,
// phrases miroir. Sorti tel quel de _parcoursSuite.js pour être partagé sans
// charger tout le parcours RDV : séquences d'après-RDV (_parcoursSuite.js) et
// SMS après NRP (nrp-sms.js). Aucune dépendance hors lqs-core.js.
// ============================================================================
const Lqs = require('../lqs-core.js');

/* ═══ Douleur et phrases miroir (règles fixes, jamais d'IA) ═════════════ */

function norm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
}

/* Question → douleur. La citation renvoyée est SA réponse, telle quelle. */
const DOULEURS = [
  { q: /^qu'est-ce qui vous pese le plus dans votre entreprise/, r: [
    [/^je fais du chiffre, mais il ne me reste presque rien/, 'rentabilite'], [/^je suis noye dans l'operationnel/, 'operationnel'],
    [/^mon entreprise a avale ma vie/, 'vie'], [/^mes salaries viennent me voir pour tout/, 'equipe'],
    [/^mon chiffre d'affaires plafonne/, 'plafond']] },
];
/* L'ancien formulaire (« Quel est votre principal défi ? ») n'ouvre PAS
   d'histoire : les e-mails citent la question et les mots du nouveau
   questionnaire. Ces prospects reçoivent la séquence simple de leur frein. */

const ECHELLE_HAUTE = /^[45]\s*\/\s*5/;
const MIROIRS = [
  { cle: 'm_marge', q: /quelle marge vous gagnez sur chacune/, r: [[/^non$/, 'Vous nous avez dit ne pas connaître précisément la marge de chacune de vos offres.']] },
  { cle: 'm_sommeil', q: /mal dormir en pensant a la tresorerie/, r: [[ECHELLE_HAUTE, 'Vous nous avez aussi dit qu\'il vous arrive de mal dormir en pensant à la trésorerie des semaines à venir.']] },
  { cle: 'm_2semaines', q: /2 semaines sans telephone/, r: [[/^non$/, 'Vous nous avez dit que votre entreprise ne tournerait pas deux semaines sans vous.']] },
  { cle: 'm_autonome', q: /nouveau salarie peut-il devenir autonome/, r: [[/^non$/, 'Vous nous avez dit qu\'un nouveau salarié ne devient pas autonome sans que vous le formiez vous-même.']] },
  { cle: 'm_consignes', q: /repeter les memes consignes/, r: [[ECHELLE_HAUTE, 'Vous nous avez dit avoir l\'impression de répéter les mêmes consignes, encore et encore.']] },
  { cle: 'm_charge', q: /c'est moi qui absorbe la charge/, r: [[ECHELLE_HAUTE, 'Vous nous avez dit que, chaque fois que l\'activité augmente, c\'est vous qui absorbez la charge en plus.']] },
  { cle: 'm_levier', q: /quel levier actionner/, r: [[/^non$/, 'Vous nous avez dit ne pas savoir exactement quel levier actionner pour augmenter votre chiffre d\'affaires.']] },
  { cle: 'm_heures', q: /^heures travaillees/, r: [
    [/^entre 50 et 60/, 'Vous travaillez entre 50 et 60 heures par semaine.'], [/^plus de 60/, 'Vous travaillez plus de 60 heures par semaine.']] },
  { cle: 'm_rythme', q: /comment vivez-vous ce rythme/, r: [
    [/^je suis a bout/, 'Et quand nous vous avons demandé comment vous viviez ce rythme, vous avez répondu : « Je suis à bout. »'],
    [/^c'est tendu, mais je tiens/, 'Et quand nous vous avons demandé comment vous viviez ce rythme, vous avez répondu : « C\'est tendu, mais je tiens. »']] },
  { cle: 'm_duree', q: /^depuis combien de temps (etes-vous noye|manquez-vous de tresorerie|tout remonte-t-il|votre entreprise deborde)/, r: [
    [/^plus de 3 ans/, 'Cela dure depuis plus de trois ans.'], [/^entre 1 et 3 ans/, 'Cela dure depuis plus d\'un an.'], [/^entre 6 mois et 1 an/, 'Cela dure depuis plusieurs mois.']] },
  { cle: 'm_tente', q: /^qu'avez-vous deja tente/, multi: true, r: [
    [/^deleguer/, 'Vous avez déjà essayé de déléguer, avant de tout reprendre vous-même.'],
    [/^embaucher quelqu'un/, 'Vous avez déjà essayé d\'embaucher quelqu\'un pour vous soulager.'],
    [/^bloquer du temps/, 'Vous avez déjà essayé de bloquer du temps dans votre agenda, et il a fini par sauter.'],
    [/^commencer plus tot/, 'Vous avez déjà essayé de commencer plus tôt et de finir plus tard pour « vous avancer ».'],
    [/^recruter un responsable/, 'Vous avez déjà recruté un responsable ou un bras droit.'],
    [/^ecrire des procedures/, 'Vous avez déjà écrit des procédures ou des fiches de poste.'],
    [/^faire des reunions/, 'Vous avez déjà mis en place des réunions d\'équipe régulières.'],
    [/^augmenter mes prix/, 'Vous avez déjà essayé d\'augmenter vos prix.'],
    [/^reduire mes charges/, 'Vous avez déjà essayé de réduire vos charges.'],
    [/^faire plus de volume/, 'Vous avez déjà essayé de faire plus de volume.'],
    [/^en parler avec mon expert-comptable/, 'Vous en avez déjà parlé avec votre expert-comptable.'],
    [/^de nouveaux outils/, 'Vous avez déjà essayé de nouveaux outils.']] },
  { cle: 'm_temps', q: /que feriez-vous en premier/, r: [
    [/^souffler/, 'Vous nous avez dit ce que vous feriez en premier si votre entreprise tournait sans vous : souffler, tout simplement.'],
    [/^partir en vacances/, 'Vous nous avez dit ce que vous feriez en premier si votre entreprise tournait sans vous : partir en vacances avec vos proches, téléphone éteint.'],
    [/^prendre de la hauteur/, 'Vous nous avez dit ce que vous feriez en premier si votre entreprise tournait sans vous : prendre de la hauteur pour préparer la suite.'],
    [/^avancer enfin/, 'Vous nous avez dit ce que vous feriez en premier si votre entreprise tournait sans vous : avancer enfin sur le projet que vous repoussez depuis des mois.']] },
  { cle: 'm_12mois', q: /dans 12 mois, quel resultat/, r: [
    [/^une rentabilite solide/, 'Dans douze mois, ce qui changerait tout pour vous : une rentabilité solide, et enfin vous payer correctement.'],
    [/^une entreprise qui tourne sans moi/, 'Dans douze mois, ce qui changerait tout pour vous : une entreprise qui tourne sans vous au quotidien.'],
    [/^travailler moins/, 'Dans douze mois, ce qui changerait tout pour vous : travailler moins sans perdre de chiffre d\'affaires.'],
    [/^une equipe autonome/, 'Dans douze mois, ce qui changerait tout pour vous : une équipe autonome, qui décide sans tout vous remonter.']] },
];

/* Lit le questionnaire d'une fiche : { douleur, citation, miroirs, miroirsIdx }.
   miroirsIdx[cle] = rang de la réponse reconnue dans MIROIRS[].r (SMS NRP). */
function profilDe(lead) {
  // Réponses du QUESTIONNAIRE seulement (jamais un formulaire libre).
  const rep = Lqs.extractAnswers(lead || {}).filter(function (a) { return a && a.o === 'quiz'; });
  const out = { douleur: null, citation: null, miroirs: {}, miroirsIdx: {} };
  for (let d = 0; d < DOULEURS.length && !out.douleur; d++) {
    for (let i = 0; i < rep.length && !out.douleur; i++) {
      if (!DOULEURS[d].q.test(norm(rep[i].ql))) continue;
      const a = norm(rep[i].al);
      for (let k = 0; k < DOULEURS[d].r.length; k++) {
        if (DOULEURS[d].r[k][0].test(a)) {
          out.douleur = DOULEURS[d].r[k][1];
          out.citation = String(rep[i].al).replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
          break;
        }
      }
    }
  }
  MIROIRS.forEach(function (m) {
    for (let i = 0; i < rep.length; i++) {
      if (!m.q.test(norm(rep[i].ql))) continue;
      const options = m.multi ? String(rep[i].al).split(/ \| |, (?=[A-ZÉÈÀ])/) : [rep[i].al];
      // Choix multiple : la première phrase de NOTRE liste qui correspond.
      for (let k = 0; k < m.r.length && !out.miroirs[m.cle]; k++) {
        for (let o = 0; o < options.length; o++) {
          if (m.r[k][0].test(norm(options[o]))) { out.miroirs[m.cle] = m.r[k][1]; out.miroirsIdx[m.cle] = k; break; }
        }
      }
      if (out.miroirs[m.cle]) break;
    }
  });
  return out;
}

module.exports = { norm: norm, DOULEURS: DOULEURS, MIROIRS: MIROIRS, profilDe: profilDe };
