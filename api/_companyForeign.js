// ============================================================================
// api/_companyForeign.js — ENTREPRISES ÉTABLIES HORS DE FRANCE (hors Canada)
// ----------------------------------------------------------------------------
// 01/12/2026 (demande d'Adrien) : un client espagnol, belge, suisse… doit
// pouvoir signer son contrat au nom de sa société. Le Canada garde son propre
// parcours (_companyLookup.canadaCompany) ; tous les autres pays passent ici.
//
// Ce qui est contrôlé :
//   · l'identifiant de l'entreprise, avec sa clé de contrôle quand le pays en
//     a une (NIF espagnol, BCE belge, IDE suisse, partita IVA italienne, NIPC
//     portugais, ICE marocain…), sinon un format raisonnable ;
//   · dans l'Union européenne (et à Monaco, rattaché à la TVA française), le
//     numéro de TVA intracommunautaire est OBLIGATOIRE et vérifié dans VIES,
//     le service gratuit et sans clé de la Commission européenne
//     (ec.europa.eu/taxation_customs/vies). Un numéro que VIES dit invalide
//     bloque la signature (VIES_BLOQUANT) ; VIES injoignable ou État membre
//     indisponible → accepté, et le dossier de preuve le dit.
//     VIES renvoie le nom et l'adresse pour certains pays (Belgique, Italie,
//     Portugal…), PAS pour l'Espagne ni l'Allemagne : la page les fait alors
//     saisir par le signataire.
//
// Aucun annuaire étranger n'est interrogé par le nom : il n'en existe pas de
// gratuit couvrant tous les pays. Rien n'est écrit ici : fonctions pures + un
// appel réseau en lecture (VIES).
//
// Facturation (2e livraison, pas encore faite) : un client de l'UE se facture
// hors taxes avec autoliquidation, hors UE avec l'article 259-1 du CGI.
// `eu` et `tvaFrance` (Monaco) sont posés sur la société pour ce jour-là.
// ============================================================================

const VIES_URL = 'https://ec.europa.eu/taxation_customs/vies/rest-api/ms/';
const VIES_TIMEOUT_MS = 8000;
/* Vrai : un numéro de TVA que VIES déclare invalide empêche de signer
   (choix d'Adrien du 01/12/2026). Faux : signature acceptée, invalidité
   inscrite au dossier de preuve. */
const VIES_BLOQUANT = true;

/* ── Clés de contrôle ────────────────────────────────────────────────────── */
function digitsOnly(s) { return String(s || '').replace(/\D/g, ''); }
function alnumUpper(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

/* Espagne : NIF d'une société (ancien CIF), DNI ou NIE d'un autónomo. */
function nifEspagneOk(v) {
  const c = alnumUpper(v);
  const LETTRES_DNI = 'TRWAGMYFPDXBNJZSQVHLCKE';
  let m = /^(\d{8})([A-Z])$/.exec(c);
  if (m) return LETTRES_DNI.charAt(Number(m[1]) % 23) === m[2];
  m = /^([XYZ])(\d{7})([A-Z])$/.exec(c);
  if (m) return LETTRES_DNI.charAt(Number('XYZ'.indexOf(m[1]) + m[2]) % 23) === m[3];
  m = /^([ABCDEFGHJKLMNPQRSUVW])(\d{7})([0-9A-J])$/.exec(c);
  if (!m) return false;
  const d = m[2];
  let somme = 0;
  for (let i = 0; i < 7; i++) {
    let n = Number(d.charAt(i));
    if (i % 2 === 0) { n *= 2; n = Math.floor(n / 10) + (n % 10); }
    somme += n;
  }
  const cle = (10 - (somme % 10)) % 10;
  const lettre = 'JABCDEFGHI'.charAt(cle);
  if (/[KLMNPQRSW]/.test(m[1])) return m[3] === lettre;
  if (/[ABEH]/.test(m[1])) return m[3] === String(cle);
  return m[3] === String(cle) || m[3] === lettre;
}

/* Belgique : numéro BCE à 10 chiffres, clé modulo 97. */
function bceOk(v) {
  const d = digitsOnly(v);
  if (!/^[01]\d{9}$/.test(d)) return false;
  return 97 - (Number(d.slice(0, 8)) % 97) === Number(d.slice(8));
}

/* Suisse : IDE « CHE-123.456.789 », clé modulo 11. */
function ideSuisseOk(v) {
  const d = digitsOnly(v);
  if (d.length !== 9) return false;
  const p = [5, 4, 3, 2, 7, 6, 5, 4];
  let s = 0;
  for (let i = 0; i < 8; i++) s += Number(d.charAt(i)) * p[i];
  let c = 11 - (s % 11);
  if (c === 11) c = 0;
  return c !== 10 && c === Number(d.charAt(8));
}

/* Italie : partita IVA à 11 chiffres. */
function pivaOk(v) {
  const d = digitsOnly(v);
  if (d.length !== 11) return false;
  let s = 0;
  for (let i = 0; i < 10; i++) {
    let n = Number(d.charAt(i));
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    s += n;
  }
  return (10 - (s % 10)) % 10 === Number(d.charAt(10));
}

/* Portugal : NIF / NIPC à 9 chiffres, clé modulo 11. */
function nifPortugalOk(v) {
  const d = digitsOnly(v);
  if (d.length !== 9) return false;
  let s = 0;
  for (let i = 0; i < 8; i++) s += Number(d.charAt(i)) * (9 - i);
  let c = 11 - (s % 11);
  if (c >= 10) c = 0;
  return c === Number(d.charAt(8));
}

const CHECKS = { nifEspagne: nifEspagneOk, bce: bceOk, ideSuisse: ideSuisseOk, piva: pivaOk, nifPortugal: nifPortugalOk };

/* ── Pays ────────────────────────────────────────────────────────────────────
   eu       : membre de l'UE → TVA intracommunautaire obligatoire, VIES
   vat      : format du numéro de TVA APRÈS le préfixe (UE et Monaco)
   vatPrefix: préfixe VIES quand il diffère du code pays (Grèce EL, Monaco FR)
   vatOpt   : hors UE, numéro de TVA local facultatif (libellé)
   id       : identifiant de l'entreprise { label, name, ph, re, check,
              required, fromVat } — fromVat : l'identifiant EST le cœur du
              numéro de TVA (Espagne, Belgique, Italie, Portugal) : un seul
              champ, la TVA s'en déduit
   postal   : format du code postal (absent = libre et facultatif)
   forms    : formes juridiques proposées (simple suggestion)              */
const ID_LIBRE = { label: 'N° d\'immatriculation', name: 'registre du commerce du pays d\'établissement', ph: 'Tel qu\'il figure sur l\'extrait du registre', re: '^[A-Z0-9][A-Z0-9 ./\\-]{2,39}$', required: true };
const ID_LIBRE_UE = { label: 'N° d\'immatriculation', name: 'registre du commerce du pays d\'établissement', ph: 'Facultatif', re: '^[A-Z0-9][A-Z0-9 ./\\-]{2,39}$', required: false };

const PAYS = {
  ES: { label: 'Espagne', drapeau: '🇪🇸', eu: true, vat: '^[A-Z0-9]\\d{7}[A-Z0-9]$', postal: '^\\d{5}$',
    id: { label: 'NIF', name: 'numéro d\'identification fiscale (Agencia Tributaria)', ph: 'B12345678', re: '^[A-Z0-9]\\d{7}[A-Z0-9]$', check: 'nifEspagne', required: true, fromVat: true },
    forms: ['Sociedad Limitada (S.L.)', 'Sociedad Limitada Unipersonal (S.L.U.)', 'Sociedad Anónima (S.A.)', 'Autónomo (entrepreneur individuel)'] },
  BE: { label: 'Belgique', drapeau: '🇧🇪', eu: true, vat: '^[01]\\d{9}$', postal: '^\\d{4}$',
    id: { label: 'BCE', name: 'numéro d\'entreprise (Banque-Carrefour des Entreprises)', ph: '0123.456.789', re: '^[01]\\d{9}$', check: 'bce', required: true, fromVat: true },
    forms: ['SRL', 'SA', 'SC', 'SNC', 'Entreprise individuelle'] },
  IT: { label: 'Italie', drapeau: '🇮🇹', eu: true, vat: '^\\d{11}$', postal: '^\\d{5}$',
    id: { label: 'P. IVA', name: 'partita IVA (Registro delle imprese)', ph: '12345678901', re: '^\\d{11}$', check: 'piva', required: true, fromVat: true },
    forms: ['S.r.l.', 'S.r.l.s.', 'S.p.A.', 'S.a.s.', 'S.n.c.', 'Ditta individuale'] },
  PT: { label: 'Portugal', drapeau: '🇵🇹', eu: true, vat: '^\\d{9}$', postal: '^\\d{4}-?\\d{3}$',
    id: { label: 'NIPC', name: 'numéro d\'identification fiscale (Autoridade Tributária)', ph: '501234567', re: '^\\d{9}$', check: 'nifPortugal', required: true, fromVat: true },
    forms: ['Sociedade por quotas (Lda.)', 'Sociedade unipessoal (Unipessoal Lda.)', 'Sociedade anónima (S.A.)', 'Empresário em nome individual'] },
  LU: { label: 'Luxembourg', drapeau: '🇱🇺', eu: true, vat: '^\\d{8}$', postal: '^(L-?)?\\d{4}$',
    id: { label: 'RCS', name: 'Registre de commerce et des sociétés de Luxembourg', ph: 'B123456', re: '^[A-Z]\\d{1,6}$', required: true },
    forms: ['SARL', 'SARL-S', 'SA', 'SCS', 'Entreprise individuelle'] },
  DE: { label: 'Allemagne', drapeau: '🇩🇪', eu: true, vat: '^\\d{9}$', postal: '^\\d{5}$',
    id: { label: 'Handelsregister', name: 'registre du commerce (Amtsgericht)', ph: 'HRB 12345 — Amtsgericht München (facultatif)', re: '^[A-Z0-9][A-Z0-9 ./\\-]{2,59}$', required: false },
    forms: ['GmbH', 'UG (haftungsbeschränkt)', 'AG', 'GmbH & Co. KG', 'Einzelunternehmen'] },
  NL: { label: 'Pays-Bas', drapeau: '🇳🇱', eu: true, vat: '^\\d{9}B\\d{2}$', postal: '^\\d{4} ?[A-Z]{2}$',
    id: { label: 'KvK', name: 'Chambre de commerce néerlandaise (Kamer van Koophandel)', ph: '12345678', re: '^\\d{8}$', required: true },
    forms: ['B.V.', 'N.V.', 'Eenmanszaak', 'V.O.F.'] },
  AT: { label: 'Autriche', drapeau: '🇦🇹', eu: true, vat: '^U\\d{8}$', postal: '^\\d{4}$',
    id: { label: 'Firmenbuch', name: 'registre du commerce autrichien', ph: 'FN 123456a (facultatif)', re: '^[A-Z0-9][A-Z0-9 ./\\-]{2,39}$', required: false },
    forms: ['GmbH', 'AG', 'Einzelunternehmen'] },
  IE: { label: 'Irlande', drapeau: '🇮🇪', eu: true, vat: '^(\\d{7}[A-W][A-I]?|\\d[A-Z+*]\\d{5}[A-W])$', id: ID_LIBRE_UE, forms: ['Private company limited by shares (LTD)', 'DAC', 'PLC', 'Sole trader'] },
  BG: { label: 'Bulgarie', drapeau: '🇧🇬', eu: true, vat: '^\\d{9,10}$', postal: '^\\d{4}$', id: ID_LIBRE_UE },
  CY: { label: 'Chypre', drapeau: '🇨🇾', eu: true, vat: '^\\d{8}[A-Z]$', postal: '^\\d{4}$', id: ID_LIBRE_UE },
  CZ: { label: 'Tchéquie', drapeau: '🇨🇿', eu: true, vat: '^\\d{8,10}$', postal: '^\\d{3} ?\\d{2}$', id: ID_LIBRE_UE },
  DK: { label: 'Danemark', drapeau: '🇩🇰', eu: true, vat: '^\\d{8}$', postal: '^\\d{4}$', id: ID_LIBRE_UE },
  EE: { label: 'Estonie', drapeau: '🇪🇪', eu: true, vat: '^\\d{9}$', postal: '^\\d{5}$', id: ID_LIBRE_UE },
  FI: { label: 'Finlande', drapeau: '🇫🇮', eu: true, vat: '^\\d{8}$', postal: '^\\d{5}$', id: ID_LIBRE_UE },
  GR: { label: 'Grèce', drapeau: '🇬🇷', eu: true, vatPrefix: 'EL', vat: '^\\d{9}$', postal: '^\\d{3} ?\\d{2}$', id: ID_LIBRE_UE },
  HR: { label: 'Croatie', drapeau: '🇭🇷', eu: true, vat: '^\\d{11}$', postal: '^\\d{5}$', id: ID_LIBRE_UE },
  HU: { label: 'Hongrie', drapeau: '🇭🇺', eu: true, vat: '^\\d{8}$', postal: '^\\d{4}$', id: ID_LIBRE_UE },
  LT: { label: 'Lituanie', drapeau: '🇱🇹', eu: true, vat: '^(\\d{9}|\\d{12})$', postal: '^(LT-?)?\\d{5}$', id: ID_LIBRE_UE },
  LV: { label: 'Lettonie', drapeau: '🇱🇻', eu: true, vat: '^\\d{11}$', postal: '^(LV-?)?\\d{4}$', id: ID_LIBRE_UE },
  MT: { label: 'Malte', drapeau: '🇲🇹', eu: true, vat: '^\\d{8}$', id: ID_LIBRE_UE },
  PL: { label: 'Pologne', drapeau: '🇵🇱', eu: true, vat: '^\\d{10}$', postal: '^\\d{2}-?\\d{3}$', id: ID_LIBRE_UE },
  RO: { label: 'Roumanie', drapeau: '🇷🇴', eu: true, vat: '^\\d{2,10}$', postal: '^\\d{6}$', id: ID_LIBRE_UE },
  SE: { label: 'Suède', drapeau: '🇸🇪', eu: true, vat: '^\\d{12}$', postal: '^\\d{3} ?\\d{2}$', id: ID_LIBRE_UE },
  SI: { label: 'Slovénie', drapeau: '🇸🇮', eu: true, vat: '^\\d{8}$', postal: '^\\d{4}$', id: ID_LIBRE_UE },
  SK: { label: 'Slovaquie', drapeau: '🇸🇰', eu: true, vat: '^\\d{10}$', postal: '^\\d{3} ?\\d{2}$', id: ID_LIBRE_UE },
  /* Monaco : hors UE mais dans le territoire de la TVA française — numéro
     « FR… » vérifié dans VIES, TVA française à la facturation. */
  MC: { label: 'Monaco', drapeau: '🇲🇨', eu: true, tvaFrance: true, vatPrefix: 'FR', vat: '^[A-Z0-9]{2}\\d{9}$', postal: '^980\\d{2}$',
    id: { label: 'RCI', name: 'Répertoire du commerce et de l\'industrie de Monaco', ph: '12S12345', re: '^[A-Z0-9][A-Z0-9 ./\\-]{2,19}$', required: true },
    forms: ['SARL', 'SAM', 'SCS', 'Entreprise individuelle'] },
  CH: { label: 'Suisse', drapeau: '🇨🇭', postal: '^\\d{4}$', vatOpt: 'N° de TVA suisse (CHE-… TVA)',
    id: { label: 'IDE', name: 'numéro d\'identification des entreprises (registre IDE)', ph: 'CHE-123.456.789', re: '^(CHE)?\\d{9}$', check: 'ideSuisse', required: true },
    forms: ['Sàrl (GmbH)', 'SA (AG)', 'Raison individuelle', 'Société en nom collectif'] },
  GB: { label: 'Royaume-Uni', drapeau: '🇬🇧', postal: '^[A-Z0-9]{2,4} ?[A-Z0-9]{3}$', vatOpt: 'N° de TVA britannique (GB…)',
    id: { label: 'Company number', name: 'Companies House (ou UTR pour un sole trader)', ph: '01234567', re: '^[A-Z0-9]{6,10}$', required: true },
    forms: ['Private limited company (Ltd)', 'Public limited company (PLC)', 'Limited liability partnership (LLP)', 'Sole trader'] },
  NO: { label: 'Norvège', drapeau: '🇳🇴', postal: '^\\d{4}$', vatOpt: 'N° de TVA (MVA)',
    id: { label: 'Organisasjonsnummer', name: 'registre des entreprises (Brønnøysund)', ph: '123456789', re: '^\\d{9}$', required: true }, forms: ['AS', 'ASA', 'Enkeltpersonforetak'] },
  AD: { label: 'Andorre', drapeau: '🇦🇩', postal: '^(AD)?\\d{3}$', vatOpt: 'NRT',
    id: { label: 'NRT', name: 'numéro de registre fiscal (Govern d\'Andorra)', ph: 'L-123456-A', re: '^[A-Z]-?\\d{6}-?[A-Z]$', required: true }, forms: ['SL', 'SA', 'Empresa individual'] },
  MA: { label: 'Maroc', drapeau: '🇲🇦', postal: '^\\d{5}$', vatOpt: 'Identifiant fiscal (IF)',
    id: { label: 'ICE', name: 'Identifiant commun de l\'entreprise', ph: '001234567000089', re: '^\\d{15}$', required: true }, forms: ['SARL', 'SARL AU', 'SA', 'SNC', 'Personne physique (auto-entrepreneur)'] },
  TN: { label: 'Tunisie', drapeau: '🇹🇳', postal: '^\\d{4}$', vatOpt: 'Matricule fiscal',
    id: { label: 'Identifiant unique', name: 'Registre national des entreprises (RNE)', ph: '1234567A', re: '^\\d{7}[A-Z]([A-Z0-9/ ]{0,12})$', required: true }, forms: ['SARL', 'SUARL', 'SA', 'Entreprise individuelle'] },
  DZ: { label: 'Algérie', drapeau: '🇩🇿', postal: '^\\d{5}$', vatOpt: 'NIF', id: { label: 'RC', name: 'registre du commerce (CNRC)', ph: '16/00-1234567 B 20', re: ID_LIBRE.re, required: true }, forms: ['SARL', 'EURL', 'SPA', 'Personne physique'] },
  SN: { label: 'Sénégal', drapeau: '🇸🇳', vatOpt: 'NINEA', id: { label: 'RCCM', name: 'registre du commerce et du crédit mobilier', ph: 'SN-DKR-2020-B-12345', re: ID_LIBRE.re, required: true }, forms: ['SARL', 'SUARL', 'SA', 'Entreprise individuelle'] },
  CI: { label: 'Côte d\'Ivoire', drapeau: '🇨🇮', vatOpt: 'Compte contribuable', id: { label: 'RCCM', name: 'registre du commerce et du crédit mobilier', ph: 'CI-ABJ-2020-B-12345', re: ID_LIBRE.re, required: true }, forms: ['SARL', 'SARLU', 'SA', 'Entreprise individuelle'] },
  CM: { label: 'Cameroun', drapeau: '🇨🇲', vatOpt: 'NIU', id: { label: 'RCCM', name: 'registre du commerce et du crédit mobilier', ph: 'RC/DLA/2020/B/1234', re: ID_LIBRE.re, required: true }, forms: ['SARL', 'SA', 'Entreprise individuelle'] },
  MU: { label: 'Maurice', drapeau: '🇲🇺', vatOpt: 'VAT', id: { label: 'BRN', name: 'Business Registration Number', ph: 'C12345678', re: '^[A-Z]\\d{8}$', required: true }, forms: ['Private company (Ltd)', 'Sole trader'] },
  US: { label: 'États-Unis', drapeau: '🇺🇸', postal: '^\\d{5}(-\\d{4})?$',
    id: { label: 'EIN', name: 'Employer Identification Number (IRS)', ph: '12-3456789', re: '^\\d{2}-?\\d{7}$', required: true }, forms: ['LLC', 'Corporation (Inc.)', 'Sole proprietorship'] },
  AE: { label: 'Émirats arabes unis', drapeau: '🇦🇪', vatOpt: 'TRN', id: { label: 'N° de licence', name: 'licence commerciale (Department of Economy / zone franche)', ph: '1234567', re: ID_LIBRE.re, required: true }, forms: ['LLC', 'FZ-LLC', 'FZE', 'Sole establishment'] },
  IL: { label: 'Israël', drapeau: '🇮🇱', id: ID_LIBRE },
  BR: { label: 'Brésil', drapeau: '🇧🇷', id: { label: 'CNPJ', name: 'Cadastro Nacional da Pessoa Jurídica', ph: '12.345.678/0001-90', re: '^\\d{14}$', required: true } },
  MX: { label: 'Mexique', drapeau: '🇲🇽', id: { label: 'RFC', name: 'Registro Federal de Contribuyentes', ph: 'ABC123456XY1', re: '^[A-Z&]{3,4}\\d{6}[A-Z0-9]{3}$', required: true } },
  AU: { label: 'Australie', drapeau: '🇦🇺', postal: '^\\d{4}$', id: { label: 'ABN', name: 'Australian Business Number', ph: '12 345 678 901', re: '^\\d{11}$', required: true } },
  /* Tout autre pays : son nom est saisi par le signataire. */
  XX: { label: 'Autre pays', drapeau: '🌍', autre: true, vatOpt: 'N° fiscal ou de TVA', id: ID_LIBRE },
};

/* Ce que la page de signature reçoit (aucune fonction : des chaînes). */
function paysPourPage() {
  return Object.keys(PAYS).map(function (code) {
    const p = PAYS[code];
    return {
      code: code, label: p.label, drapeau: p.drapeau || '', eu: !!p.eu, autre: !!p.autre,
      vatPrefix: p.eu ? (p.vatPrefix || code) : '', vatRe: p.vat || '', vatOpt: p.vatOpt || '',
      idLabel: p.id.label, idName: p.id.name, idPh: p.id.ph || '', idRe: p.id.re || '', idRequired: !!p.id.required,
      idCheck: p.id.check ? 1 : 0, fromVat: !!p.id.fromVat,
      postalRe: p.postal || '', forms: p.forms || [],
    };
  }).sort(function (a, b) {
    if (a.autre !== b.autre) return a.autre ? 1 : -1;
    return a.label.localeCompare(b.label, 'fr');
  });
}

function isForeign(C) { return !!(C && C.country && C.country !== 'FR' && C.country !== 'CA'); }

/* L'identifiant normalisé (« B12345678 », « 0123456789 », « CHE123456789 »). */
function normId(code, v) {
  const p = PAYS[code];
  if (!p) return '';
  let c = alnumUpper(v);
  if (code === 'CH') c = c.replace(/^CHE/, '');
  if (code === 'BE' && /^\d{9}$/.test(c)) c = '0' + c;
  if (code === 'AD') c = c.replace(/^([A-Z])(\d{6})([A-Z])$/, '$1-$2-$3');
  if (code === 'ES' || code === 'BE' || code === 'IT' || code === 'PT') c = c.replace(new RegExp('^' + code), '');
  return c;
}
/* Forme imprimée de l'identifiant. */
function fmtId(code, n) {
  if (code === 'CH' && /^\d{9}$/.test(n)) return 'CHE-' + n.slice(0, 3) + '.' + n.slice(3, 6) + '.' + n.slice(6);
  if (code === 'BE' && /^\d{10}$/.test(n)) return n.slice(0, 4) + '.' + n.slice(4, 7) + '.' + n.slice(7);
  return n;
}

/* Cœur du numéro de TVA (sans préfixe), ou '' si vide. */
function vatCore(code, v) {
  const p = PAYS[code];
  const prefix = (p && (p.vatPrefix || code)) || code;
  let c = alnumUpper(v);
  if (c.indexOf(prefix) === 0) c = c.slice(prefix.length);
  else if (code === 'GR' && c.indexOf('GR') === 0) c = c.slice(2);
  return c;
}

/* Contrôles sans réseau → { errors, company } ; company.vies absent. */
function foreignCheck(c) {
  c = c || {};
  const errors = [];
  const code = String(c.country || '').toUpperCase();
  const p = PAYS[code];
  if (!p) return { errors: ['Pays de l\'entreprise manquant.'], idErrors: ['Pays de l\'entreprise manquant.'], company: null };
  const countryLabel = p.autre ? String(c.countryName || '').trim().slice(0, 60) : p.label;
  if (p.autre && countryLabel.length < 3) errors.push('Précisez le pays où l\'entreprise est immatriculée.');

  /* Identifiant */
  let regNum = normId(code, c.registryNumber);
  if (p.id.fromVat && !regNum) regNum = normId(code, vatCore(code, c.vatNumber));
  if (regNum) {
    const reOk = new RegExp(p.id.re).test(regNum);
    if (!reOk) errors.push(p.id.label + ' invalide : format attendu ' + (p.id.ph || '') + '.');
    else if (p.id.check && !CHECKS[p.id.check](regNum)) errors.push(p.id.label + ' invalide : la clé de contrôle ne correspond pas. Vérifiez chaque caractère.');
  } else if (p.id.required) errors.push(p.id.label + ' de l\'entreprise manquant (' + p.id.name + ').');

  /* TVA */
  let vatNumber = '';
  let vatPrefix = '';
  let vatC = '';
  if (p.eu) {
    vatPrefix = p.vatPrefix || code;
    vatC = p.id.fromVat ? regNum : vatCore(code, c.vatNumber);
    if (!vatC) errors.push('Numéro de TVA intracommunautaire manquant : il est obligatoire pour une entreprise établie ' + (code === 'MC' ? 'à Monaco' : 'dans l\'Union européenne') + '.');
    else if (p.vat && !new RegExp(p.vat).test(vatC)) errors.push('Numéro de TVA intracommunautaire invalide : format attendu ' + vatPrefix + ' suivi de ' + (code === 'ES' ? '9 caractères' : 'l\'identifiant fiscal') + '.');
    else vatNumber = vatPrefix + vatC;
  } else {
    vatNumber = String(c.vatNumber || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  }

  /* Tout ce qui précède porte sur l'identification (pays, identifiant,
     TVA) : c'est ce que le bouton « Vérifier » de la page affiche. */
  const idErrors = errors.slice();

  /* Adresse */
  const a = c.address || {};
  let postal = String(a.postalCode || '').trim().toUpperCase().replace(/\s+/g, ' ').slice(0, 12);
  if (code === 'LU') postal = postal.replace(/^L-?/, 'L-');
  if (code === 'PT' && /^\d{7}$/.test(postal)) postal = postal.slice(0, 4) + '-' + postal.slice(4);
  const address = {
    line1: String(a.line1 || '').trim().slice(0, 140),
    line2: String(a.line2 || '').trim().slice(0, 140),
    postalCode: postal,
    city: String(a.city || '').trim().slice(0, 80),
    region: '',
    country: countryLabel,
    countryCode: p.autre ? '' : code,
  };
  if (!address.line1 || !address.city) errors.push('Adresse de l\'entreprise incomplète (voie et ville).');
  if (p.postal && !new RegExp(p.postal).test(postal)) errors.push('Code postal invalide pour ' + p.label + '.');

  const name = String(c.name || '').trim().slice(0, 160);
  const legalFormLabel = String(c.legalFormLabel || '').trim().slice(0, 80);
  if (!name) errors.push('Nom de l\'entreprise manquant.');
  if (!legalFormLabel) errors.push('Forme juridique manquante.');

  return {
    errors: errors, idErrors: idErrors,
    vies: p.eu && vatNumber ? { prefix: vatPrefix, core: vatC } : null,
    company: {
      country: code, countryLabel: countryLabel, eu: !!p.eu, tvaFrance: !!p.tvaFrance,
      name: name, legalForm: '', legalFormLabel: legalFormLabel,
      registryLabel: p.id.label, registryName: p.id.name, registryNumber: regNum ? fmtId(code, regNum) : '',
      siret: '', siren: '',
      vatNumber: vatNumber, taxNumbers: vatNumber ? (p.eu ? 'TVA ' + vatNumber : vatNumber) : '',
      nafLabel: '', creationDate: '',
      address: address, addressSource: 'saisie',
    },
  };
}

/* VIES (Commission européenne) → { etat: 'valide'|'invalide'|'indisponible',
   name, address, date, detail }. Ne lève jamais. */
async function viesCheck(prefix, core) {
  const url = VIES_URL + encodeURIComponent(prefix) + '/vat/' + encodeURIComponent(core);
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, VIES_TIMEOUT_MS);
  try {
    const r = await fetch(url, { headers: { 'Accept': 'application/json' }, signal: controller.signal });
    clearTimeout(timer);
    if (!r.ok) return { etat: 'indisponible', detail: 'HTTP ' + r.status };
    const j = await r.json();
    const err = String(j.userError || '').toUpperCase();
    const pub = function (s) { s = String(s || '').trim(); return /^-+$/.test(s) ? '' : s; };
    if (j.isValid === true || j.valid === true) {
      return { etat: 'valide', name: pub(j.name).slice(0, 200), address: pub(j.address).slice(0, 300), date: String(j.requestDate || '').slice(0, 30), detail: err || 'VALID' };
    }
    if (err === 'INVALID' || err === 'INVALID_INPUT' || ((j.isValid === false || j.valid === false) && (!err || err === 'VALID'))) {
      return { etat: 'invalide', date: String(j.requestDate || '').slice(0, 30), detail: err || 'INVALID' };
    }
    return { etat: 'indisponible', detail: err || 'réponse inattendue' };
  } catch (e) {
    clearTimeout(timer);
    return { etat: 'indisponible', detail: e && e.name === 'AbortError' ? 'délai dépassé' : 'injoignable' };
  }
}

/* Adresse VIES (« CALLE MAYOR 1\n28001 MADRID ») → { line1, postalCode, city },
   au mieux : sert seulement à préremplir, le signataire corrige. */
function viesAddressParts(s) {
  const lines = String(s || '').split(/\r?\n|,\s*(?=\S)/).map(function (x) { return x.trim(); }).filter(Boolean);
  if (!lines.length) return null;
  const last = lines[lines.length - 1];
  const m = /^((?:[A-Z]{1,2}-)?\d[\d\s-]{2,8}[A-Z]{0,2})\s+(.+)$/i.exec(last);
  if (m && lines.length >= 2) return { line1: lines.slice(0, -1).join(', '), postalCode: m[1].trim(), city: m[2].trim() };
  return { line1: lines.join(', '), postalCode: '', city: '' };
}

/* Contrôles + VIES (opts.vies) → { errors, company, vies }.
   company.verification : la phrase du dossier de preuve. */
async function foreignCompany(c, today, opts) {
  opts = opts || {};
  const r = foreignCheck(c);
  if (!r.company) return { errors: r.errors, idErrors: r.idErrors, company: null, vies: null };
  const C = r.company;
  let vies = null;
  if (r.vies && !r.idErrors.length && opts.vies !== false) {
    vies = await viesCheck(r.vies.prefix, r.vies.core);
    if (vies.etat === 'invalide' && VIES_BLOQUANT) {
      const msg = ('Le numéro de TVA ' + C.vatNumber + ' n\'est pas reconnu par VIES, le registre européen des numéros de TVA. Vérifiez-le'
        + (C.country === 'ES' ? ' (en Espagne, l\'entreprise doit être inscrite au registre des opérateurs intracommunautaires — ROI)' : '')
        + ', ou contactez votre conseiller.');
      r.errors.push(msg);
      r.idErrors.push(msg);
    }
    C.vies = { etat: vies.etat, date: vies.date || '', name: vies.name || '', address: vies.address || '', detail: vies.detail || '' };
  }
  const idTxt = C.registryNumber ? C.registryLabel + ' ' + C.registryNumber : '';
  let verif = 'Entreprise établie hors de France (' + C.countryLabel + ')' + (idTxt ? ' — ' + idTxt : '') + ' déclaré par le signataire le ' + (today || '');
  if (vies && vies.etat === 'valide') {
    verif += ' ; numéro de TVA ' + C.vatNumber + ' VALIDE dans VIES (Commission européenne)' + (vies.date ? ' le ' + vies.date : '')
      + (vies.name ? ' — nom publié : « ' + vies.name + ' »' : ' — nom et adresse non publiés par cet État membre')
      + (vies.address ? ' — adresse publiée : « ' + vies.address.replace(/\s*\n\s*/g, ', ') + ' »' : '');
  } else if (vies && vies.etat === 'invalide') {
    verif += ' ; numéro de TVA ' + C.vatNumber + ' déclaré INVALIDE par VIES' + (vies.date ? ' le ' + vies.date : '');
  } else if (vies) {
    verif += ' ; VIES (Commission européenne) indisponible au moment de la signature (' + (vies.detail || '') + ') — numéro de TVA ' + C.vatNumber + ' non vérifié en ligne, format contrôlé';
  } else if (C.vatNumber) {
    verif += ' ; numéro fiscal ' + C.vatNumber + ' déclaré, non vérifié';
  }
  verif += ' ; l\'immatriculation n\'a pas été vérifiée dans un registre étranger et doit l\'être sur pièce (extrait du registre : ' + C.registryName + ')';
  C.verification = verif;
  return { errors: r.errors, idErrors: r.idErrors, company: C, vies: vies };
}

module.exports = {
  PAYS, paysPourPage, isForeign, foreignCheck, foreignCompany, viesCheck, viesAddressParts,
  nifEspagneOk, bceOk, ideSuisseOk, pivaOk, nifPortugalOk, VIES_BLOQUANT,
};
