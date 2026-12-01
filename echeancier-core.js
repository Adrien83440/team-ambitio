/* ═══════════════════════════════════════════════════════════════════════
   echeancier-core.js — PAIEMENT FRACTIONNÉ : MONTANTS ET DATES (navigateur ↔ serveur)
   ─────────────────────────────────────────────────────────────────────────
   01/12/2026 (demande d'Adrien) : un paiement fractionné est UN paiement
   global découpé en N prélèvements — l'« Instalment » (échéancier) de
   GoCardless, plus un abonnement. Le 1er prélèvement peut différer des
   suivants : on le fixe, le reste se répartit à parts égales.
     ex. 7 200 € TTC en 6 ; 1er à 600 € → 600 + 5 × 1 320 € (500 € HT + 5 × 1 100 € HT).

   Règles (une seule fois, ici) :
     · tout se calcule en CENTIMES, le total prélevé = le total du paiement,
       au centime ;
     · les mensualités suivantes sont arrondies au centime inférieur, les
       centimes d'écart vont sur le 1er prélèvement (affichés avant création) ;
     · sans 1er prélèvement saisi : parts égales, les centimes d'écart sur le 1er ;
     · au moins 2 prélèvements, 1er > 0 et < total, chaque suivant > 0.
   Dates : une par mois à partir du 1er prélèvement, même quantième ; un mois
   trop court prend son dernier jour (31/01 → 28/02 → 31/03).

   Lu par payments.html (aperçu, enregistrement) et api/gocardless-payment.js
   (création de l'échéancier GoCardless). ES5, aucune dépendance.
   ═══════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Echeancier = factory();
}(this, function () {
  'use strict';

  function cents(eur) { return Math.round((Number(eur) || 0) * 100); }
  function eur(c) { return Math.round(c) / 100; }

  /* → { ok, montants:[€…], centimes:[…], premier, suivant, ecart, erreur }
     total, premier en euros ; premier vide / null = parts égales. */
  function repartir(total, nombre, premier) {
    var T = cents(total);
    var n = Math.floor(Number(nombre) || 0);
    if (!(T > 0)) return { ok: false, erreur: 'Montant total invalide.' };
    if (n < 2) return { ok: false, erreur: 'Il faut au moins 2 prélèvements.' };
    var libre = premier === null || premier === undefined || premier === '' || isNaN(Number(premier));
    var P = libre ? 0 : cents(premier);
    if (!libre && !(P > 0)) return { ok: false, erreur: 'Le 1er prélèvement doit être supérieur à 0 €.' };
    if (!libre && P >= T) return { ok: false, erreur: 'Le 1er prélèvement doit être inférieur au total.' };
    var reste = libre ? T : T - P;
    var parts = libre ? n : n - 1;
    var s = Math.floor(reste / parts);
    if (!(s > 0)) return { ok: false, erreur: 'Montant trop faible pour ' + n + ' prélèvements.' };
    var ecart = reste - s * parts;
    var p1 = libre ? s + ecart : P + ecart;
    var c = [p1];
    for (var i = 1; i < n; i++) c.push(s);
    return {
      ok: true, centimes: c, montants: c.map(eur), premier: eur(p1), suivant: eur(s),
      ecart: eur(ecart), premierSaisi: !libre, total: eur(T), nombre: n,
    };
  }

  /* 'AAAA-MM-JJ' + n mois → 'AAAA-MM-JJ' (même quantième, borné au mois). */
  function ajouterMois(ymd, k) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    if (!m) return '';
    var y = +m[1], mo = +m[2] - 1 + k, d = +m[3];
    y += Math.floor(mo / 12); mo = ((mo % 12) + 12) % 12;
    var fin = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
    var dd = Math.min(d, fin);
    return y + '-' + (mo < 9 ? '0' : '') + (mo + 1) + '-' + (dd < 10 ? '0' : '') + dd;
  }
  function dates(debut, n) {
    var out = [];
    for (var k = 0; k < n; k++) out.push(ajouterMois(debut, k));
    return out;
  }

  /* Échéancier d'un document payments → répartition, ou null si ce n'est
     pas un paiement fractionné. Le 1er prélèvement saisi est
     `firstInstallmentAmount` (absent = parts égales). */
  function duPaiement(p) {
    if (!p || p.type !== 'installments' || !(Number(p.installmentsCount) > 1)) return null;
    var f = p.firstInstallmentAmount;
    return repartir(p.totalAmount, p.installmentsCount, f === undefined || f === null ? '' : f);
  }

  return { cents: cents, eur: eur, repartir: repartir, ajouterMois: ajouterMois, dates: dates, duPaiement: duPaiement };
}));
