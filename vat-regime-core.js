/* ═══════════════════════════════════════════════════════════════════════
   vat-regime-core.js — RÉGIME DE TVA D'UN CLIENT (navigateur ↔ serveur)
   ─────────────────────────────────────────────────────────────────────────
   01/12/2026 (demande d'Adrien, 2e livraison « sociétés étrangères ») :
   UNE règle pour savoir si une facture porte la TVA française ou non, lue
   par la facturation (admin-facturation.html, api/invoice-validate.js,
   api/_qonto-client.js, api/_billing-pdf.js) et par le pilote de closing
   (close-pilot.js : montant prélevé).

   Trois régimes, pour une prestation de services à une ENTREPRISE (100 % B2B) :
     · 'fr'      — TVA française 20 %. France, Monaco (territoire fiscal
                   français), et société de l'UE SANS numéro de TVA
                   intracommunautaire (on ne peut pas prouver qu'elle est
                   assujettie : TVA française par prudence) ;
     · 'ue'      — société établie dans un autre État de l'UE, avec numéro de
                   TVA : prestation non soumise à la TVA française (article
                   259-1 du CGI), autoliquidée par le client (article 196 de la
                   directive 2006/112/CE) ; mention « Autoliquidation »
                   obligatoire (article 242 nonies A, annexe II du CGI) ;
     · 'hors_ue' — société établie hors de l'UE : TVA non applicable
                   (article 259-1 du CGI).
   Code Qonto de la raison d'exonération (vat_exemption_reason, valeurs
   françaises S293B / S262.1 / S259 / S283 / S261 / S262 / S263 — doc
   docs.qonto.com, création d'une facture client) : S259 dans les deux cas
   exonérés.

   Le régime se DÉDUIT de la fiche (pays + numéro de TVA) ; un admin peut le
   fixer à la main (invoice_clients.vatRegime) — la fiche fait alors foi.
   Textes des mentions : rédaction de l'agent, à faire valider par
   l'expert-comptable. ES5, aucune dépendance.
   ═══════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VatRegime = factory();
}(this, function () {
  'use strict';

  /* États membres de l'UE (codes ISO 3166-1 alpha-2 ; la Grèce est « GR »
     en ISO, « EL » dans les numéros de TVA). */
  var UE = ['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT',
    'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK'];
  /* Territoire de la TVA française. */
  var TVA_FRANCE = ['FR', 'MC'];

  /* Noms français → ISO (le champ « Pays » des fiches est du texte libre ;
     la synchro GoCardless y pose parfois directement le code ISO). */
  var NOMS = {
    FR: 'France', ES: 'Espagne', BE: 'Belgique', IT: 'Italie', PT: 'Portugal', LU: 'Luxembourg', DE: 'Allemagne',
    NL: 'Pays-Bas', AT: 'Autriche', IE: 'Irlande', BG: 'Bulgarie', CY: 'Chypre', CZ: 'Tchéquie', DK: 'Danemark',
    EE: 'Estonie', FI: 'Finlande', GR: 'Grèce', HR: 'Croatie', HU: 'Hongrie', LT: 'Lituanie', LV: 'Lettonie',
    MT: 'Malte', PL: 'Pologne', RO: 'Roumanie', SE: 'Suède', SI: 'Slovénie', SK: 'Slovaquie', MC: 'Monaco',
    CH: 'Suisse', GB: 'Royaume-Uni', NO: 'Norvège', AD: 'Andorre', MA: 'Maroc', TN: 'Tunisie', DZ: 'Algérie',
    SN: 'Sénégal', CI: 'Côte d\'Ivoire', CM: 'Cameroun', MU: 'Maurice', US: 'États-Unis', CA: 'Canada',
    AE: 'Émirats arabes unis', IL: 'Israël', BR: 'Brésil', MX: 'Mexique', AU: 'Australie', LI: 'Liechtenstein',
    IS: 'Islande', SM: 'Saint-Marin', VA: 'Vatican', JP: 'Japon', CN: 'Chine', IN: 'Inde', SG: 'Singapour',
    HK: 'Hong Kong', TR: 'Turquie', UA: 'Ukraine', RU: 'Russie', QA: 'Qatar', SA: 'Arabie saoudite', NZ: 'Nouvelle-Zélande',
    ZA: 'Afrique du Sud', GA: 'Gabon', CG: 'Congo', CD: 'République démocratique du Congo', MG: 'Madagascar',
    BJ: 'Bénin', BF: 'Burkina Faso', ML: 'Mali', NE: 'Niger', TG: 'Togo', GN: 'Guinée', LB: 'Liban', EG: 'Égypte',
  };
  /* Autres façons d'écrire un pays (repliées : minuscules, sans accents). */
  var ALIAS = {
    'espana': 'ES', 'spain': 'ES', 'belgie': 'BE', 'belgium': 'BE', 'italia': 'IT', 'italy': 'IT',
    'deutschland': 'DE', 'germany': 'DE', 'nederland': 'NL', 'netherlands': 'NL', 'hollande': 'NL',
    'osterreich': 'AT', 'austria': 'AT', 'schweiz': 'CH', 'switzerland': 'CH', 'svizzera': 'CH',
    'uk': 'GB', 'united kingdom': 'GB', 'angleterre': 'GB', 'grande bretagne': 'GB', 'royaume uni': 'GB',
    'usa': 'US', 'etats unis d amerique': 'US', 'united states': 'US', 'republique tcheque': 'CZ', 'czechia': 'CZ',
    'luxemburg': 'LU', 'greece': 'GR', 'portugal': 'PT', 'ireland': 'IE', 'eire': 'IE', 'principaute de monaco': 'MC',
    'dubai': 'AE', 'emirats': 'AE', 'maurice ile': 'MU', 'ile maurice': 'MU', 'cote divoire': 'CI',
    'reunion': 'FR', 'la reunion': 'FR', 'ile de la reunion': 'FR', 'guadeloupe': 'FR', 'martinique': 'FR', 'guyane': 'FR',
    'guyane francaise': 'FR', 'mayotte': 'FR',
  };
  function fold(s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }
  var PAR_NOM = {};
  Object.keys(NOMS).forEach(function (k) { PAR_NOM[fold(NOMS[k])] = k; });
  Object.keys(ALIAS).forEach(function (k) { PAR_NOM[k] = ALIAS[k]; });

  /* Texte libre ou code → code ISO alpha-2, '' si inconnu. */
  function isoPays(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    var up = s.toUpperCase();
    if (/^[A-Z]{2}$/.test(up)) {
      if (up === 'EL') return 'GR';
      if (up === 'UK') return 'GB';
      /* Départements d'outre-mer : codes ISO propres (GoCardless pose « RE »),
         mais ce sont des sociétés françaises (SIRET, annuaire de la facturation
         électronique) : pays FR, le régime DOM se lit à part (domDe). */
      if (DOM_ISO[up]) return 'FR';
      return up;
    }
    return PAR_NOM[fold(s)] || '';
  }
  function nomPays(iso) { return NOMS[iso] || iso || ''; }
  function estUE(iso) { return UE.indexOf(iso) >= 0; }

  /* ── Départements d'outre-mer (01/12/2026, cas réel : une cliente dont la
     société est immatriculée à La Réunion) ──────────────────────────────
     Territoires à part pour la TVA (correction du 01/12/2026, position
     d'Adrien vérifiée dans la doctrine) :
       · Guadeloupe, Martinique, La Réunion (régime 'dom') : l'autoliquidation
         de l'article 283-2 du CGI NE s'applique PAS quand le prestataire est
         établi en métropole et le preneur assujetti dans l'un de ces
         départements (BOFiP, BOI-TVA-DECLA-10-10-20 ; BOI-TVA-GEO-20-40) :
         Ambitio reste redevable et facture la TVA au taux des DOM, 8,5 %
         (taux normal ; 2,1 % taux réduit, sans objet ici) ;
       · Guyane, Mayotte (régime 'dom_hors') : TVA non applicable (article
         294-1 du CGI) ; aucun code Qonto français dédié (S259 par défaut).
     À faire confirmer par l'expert-comptable.
     Détection : code postal du siège 971 / 972 / 974 (dom) ou 973 / 976
     (dom_hors), ou code / nom du territoire dans le champ Pays. */
  var DOM_ISO = { GP: 'dom', MQ: 'dom', RE: 'dom', GF: 'dom_hors', YT: 'dom_hors' };
  var DOM_CP = { '971': 'dom', '972': 'dom', '974': 'dom', '973': 'dom_hors', '976': 'dom_hors' };
  var DOM_NOMS = { 'guadeloupe': 'dom', 'martinique': 'dom', 'reunion': 'dom', 'la reunion': 'dom', 'ile de la reunion': 'dom',
    'guyane': 'dom_hors', 'guyane francaise': 'dom_hors', 'mayotte': 'dom_hors' };
  /* 'dom' | 'dom_hors' | '' pour une fiche (adresse + pays). */
  function domDe(c) {
    var a = (c && c.address) || {};
    var code = String(a.countryCode || '').toUpperCase();
    if (DOM_ISO[code]) return DOM_ISO[code];
    var pays = String(a.country || '').trim();
    if (/^[A-Za-z]{2}$/.test(pays) && DOM_ISO[pays.toUpperCase()]) return DOM_ISO[pays.toUpperCase()];
    if (DOM_NOMS[fold(pays)]) return DOM_NOMS[fold(pays)];
    var cp = String(a.postalCode || '').replace(/\s+/g, '');
    if (/^97\d{3}$/.test(cp) && (!pays || isoPays(pays) === 'FR')) return DOM_CP[cp.slice(0, 3)] || '';
    return '';
  }

  var MENTION_DOM = 'TVA au taux applicable en Guadeloupe, en Martinique et à La Réunion (8,5 %) : '
    + 'prestation de services rendue à un preneur établi dans l\'un de ces départements.';
  var MENTION_DOM_HORS = 'TVA non applicable — article 294-1 du CGI (preneur établi en Guyane ou à Mayotte).';

  var MENTION_UE = 'Autoliquidation — TVA due par le preneur (article 196 de la directive 2006/112/CE). '
    + 'Prestation de services non soumise à la TVA française (article 259-1 du CGI).';
  var MENTION_HORS_UE = 'TVA non applicable — article 259-1 du CGI (prestation de services à un preneur établi hors de l\'Union européenne).';

  var REGIMES = {
    fr: { code: 'fr', exonere: false, taux: 20, libelle: 'France — TVA 20 %', court: 'TVA FR', mention: '', qonto: '' },
    ue: { code: 'ue', exonere: true, taux: 0, libelle: 'Union européenne — autoliquidation', court: 'Autoliquidation UE', mention: MENTION_UE, qonto: 'S259' },
    hors_ue: { code: 'hors_ue', exonere: true, taux: 0, libelle: 'Hors UE — TVA non applicable (art. 259-1)', court: 'Hors UE', mention: MENTION_HORS_UE, qonto: 'S259' },
    dom: { code: 'dom', exonere: false, taux: 8.5, libelle: 'DOM (Guadeloupe, Martinique, Réunion) — TVA 8,5 %', court: 'TVA DOM 8,5 %', mention: MENTION_DOM, qonto: '' },
    dom_hors: { code: 'dom_hors', exonere: true, taux: 0, libelle: 'Guyane, Mayotte — TVA non applicable (art. 294-1)', court: 'Hors TVA (Guyane, Mayotte)', mention: MENTION_DOM_HORS, qonto: 'S259' },
  };
  function copie(r, extra) {
    var o = {};
    Object.keys(r).forEach(function (k) { o[k] = r[k]; });
    Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
    return o;
  }

  /* Pays d'une fiche invoice_clients (ou d'un clientSnapshot). */
  function paysDeFiche(c) {
    var a = (c && c.address) || {};
    return isoPays(a.countryCode) || isoPays(a.country) || (a.country ? '' : 'FR');
  }
  /* Numéro de TVA d'un AUTRE État membre (pas un numéro français). */
  function tvaEtrangere(c) {
    var v = String((c && c.vatNumber) || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return v.length >= 4 && v.indexOf('FR') !== 0 ? v : '';
  }

  /* Régime d'une fiche → { code, exonere, libelle, mention, qonto, iso,
     source: 'fiche' | 'auto', alerte }. alerte : 'ue_sans_tva' (société de
     l'UE sans numéro de TVA : TVA française), 'pays_inconnu' (pays illisible :
     TVA française), 'force_contre_pays' (régime posé à la main qui contredit
     le pays). */
  function regimeClient(c) {
    c = c || {};
    var iso = paysDeFiche(c);
    var force = REGIMES[c.vatRegime] ? c.vatRegime : '';
    var auto;
    var alerte = '';
    var dom = domDe(c);
    if (dom) auto = dom;
    else if (!iso) { auto = 'fr'; alerte = 'pays_inconnu'; }
    else if (TVA_FRANCE.indexOf(iso) >= 0) auto = 'fr';
    else if (estUE(iso)) { if (tvaEtrangere(c)) auto = 'ue'; else { auto = 'fr'; alerte = 'ue_sans_tva'; } }
    else auto = 'hors_ue';
    if (force) {
      return copie(REGIMES[force], { iso: iso, source: 'fiche', auto: auto, alerte: force !== auto && iso ? 'force_contre_pays' : '' });
    }
    return copie(REGIMES[auto], { iso: iso, source: 'auto', auto: auto, alerte: alerte });
  }

  /* Régime d'une société signataire d'un contrat (signature_requests.company :
     France sans champ country, 'CA', ou code ISO — api/_companyForeign.js). */
  function regimeSociete(co) {
    co = co || {};
    /* Société française : régime DOM si son siège est outre-mer (code postal
       97x du registre ou de la saisie). */
    if (!co.country || co.country === 'FR') return regimeClient({ address: { postalCode: (co.address || {}).postalCode || '', country: 'France' } });
    var iso = co.country === 'XX' ? isoPays(co.countryLabel) : co.country;
    /* « Autre pays » au nom inconnu : il n'est pas dans la liste, qui compte
       tous les États de l'UE → hors UE. */
    if (!iso) return copie(REGIMES.hors_ue, { iso: '', source: 'auto', auto: 'hors_ue', alerte: '' });
    return regimeClient({ vatNumber: co.vatNumber || '', address: { countryCode: iso || '', country: co.countryLabel || (co.country === 'CA' ? 'Canada' : '') } });
  }

  return {
    UE: UE, NOMS: NOMS, REGIMES: REGIMES, MENTION_UE: MENTION_UE, MENTION_HORS_UE: MENTION_HORS_UE,
    MENTION_DOM: MENTION_DOM, MENTION_DOM_HORS: MENTION_DOM_HORS, domDe: domDe,
    isoPays: isoPays, nomPays: nomPays, estUE: estUE, paysDeFiche: paysDeFiche, tvaEtrangere: tvaEtrangere,
    regimeClient: regimeClient, regimeSociete: regimeSociete,
  };
}));
