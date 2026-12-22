// ============================================================================
// api/_espaceEleve.js — À QUI SONT CES PAIEMENTS ET CES FACTURES ? (22/12/2026)
// ----------------------------------------------------------------------------
// Règle UNIQUE de rapprochement entre un compte Academy et ses finances dans
// Team, pour l'espace élève. Fonctions PURES : aucune lecture, aucune écriture.
//
// Le chemin sûr part du CONTRAT SIGNÉ à l'adresse du compte (ou à une adresse
// précédente) : contrat → paiement (contractRequestId, sinon la fiche lead du
// contrat) → client GoCardless → fiche de facturation → factures.
//
// États :
//   relie        finances trouvées par un contrat signé, sans contradiction
//   relie_email  finances trouvées par la seule adresse e-mail (pas de contrat)
//   ei           client facturé sur l'entreprise individuelle (autre outil)
//   sans_finance connu de Team, mais ni paiement ni facture
//   douteux      au moins une contradiction : ne RIEN afficher
//   introuvable  aucune trace dans Team
//
// Tout doute l'emporte : montrer les factures d'un autre est la seule faute
// grave ici.
// ============================================================================
'use strict';

function norm(e) { return String(e || '').trim().toLowerCase(); }
function ranger(map, cle, v) { if (cle) (map[cle] = map[cle] || []).push(v); }
function uniq(l) { return Array.from(new Set(l.filter(Boolean))); }

function emailsContrat(c) {
  const s = Array.isArray(c.signers) && c.signers[0] && c.signers[0].email;
  /* Le compte Academy est créé sous l'e-mail du 1er signataire (academy-grant). */
  return uniq([norm(s) || norm(c.clientEmail)]);
}
function customersFiche(f) { return uniq([f.gcCustomerId, f.gocardlessCustomerId]); }

/* tables : { contrats, leads, paiements, fiches, factures, eiCustomerIds }
   (documents avec leur `id`). `cle` transforme un e-mail (identité, ou
   empreinte pour le contrôle à blanc). */
function indexer(t, cle) {
  const k = cle || function (e) { return e; };
  const ix = {
    contratsParEmail: {}, contratsParLead: {}, leadsParEmail: {}, paiementsParContrat: {}, paiementsParLead: {},
    paiementsParEmail: {}, paiementsParCustomer: {}, fichesParCustomer: {}, fichesParEmail: {},
    facturesParFiche: {}, facturesParGc: {}, contrats: {}, ei: {},
  };
  (t.contrats || []).forEach(function (c) {
    if (c.status !== 'signed' || c.audience === 'admin') return;
    const x = Object.assign({}, c, { _emails: emailsContrat(c).map(k) });
    ix.contrats[c.id] = x;
    x._emails.forEach(function (e) { ranger(ix.contratsParEmail, e, x); });
    ranger(ix.contratsParLead, c.leadId, x);
  });
  (t.leads || []).forEach(function (l) {
    if (l._merged !== true && norm(l.email)) ranger(ix.leadsParEmail, k(norm(l.email)), l);
  });
  (t.paiements || []).forEach(function (p) {
    ranger(ix.paiementsParContrat, p.contractRequestId, p);
    ranger(ix.paiementsParLead, p.leadId, p);
    ranger(ix.paiementsParCustomer, p.gcCustomerId, p);
    if (norm(p.leadEmail)) ranger(ix.paiementsParEmail, k(norm(p.leadEmail)), p);
  });
  (t.fiches || []).forEach(function (f) {
    customersFiche(f).forEach(function (c) { ranger(ix.fichesParCustomer, c, f); });
    if (norm(f.email)) ranger(ix.fichesParEmail, k(norm(f.email)), f);
  });
  (t.factures || []).forEach(function (i) {
    if (i._archived === true) return;
    ranger(ix.facturesParFiche, i.clientId, i);
    ranger(ix.facturesParGc, i.gcPaymentId, i);
  });
  (t.eiCustomerIds || []).forEach(function (c) { ix.ei[c] = true; });
  return ix;
}

function rapprocher(emails, ix) {
  const E = {};
  (emails || []).forEach(function (e) { if (e) E[e] = true; });
  const adresses = Object.keys(E);
  const raisons = {};
  function doute(r) { raisons[r] = true; }
  function rassembler(map, cles) {
    const vus = {}, out = [];
    cles.forEach(function (c) { (map[c] || []).forEach(function (x) { if (!vus[x.id]) { vus[x.id] = 1; out.push(x); } }); });
    return out;
  }

  const contrats = rassembler(ix.contratsParEmail, adresses);
  const leads = rassembler(ix.leadsParEmail, adresses);

  /* 1. Paiements : par contrat, puis par la fiche lead du contrat. */
  const paie = {};
  rassembler(ix.paiementsParContrat, contrats.map(function (c) { return c.id; })).forEach(function (p) { paie[p.id] = p; });
  rassembler(ix.paiementsParLead, uniq(contrats.map(function (c) { return c.leadId; }))).forEach(function (p) {
    if (paie[p.id]) return;
    const autre = p.contractRequestId && ix.contrats[p.contractRequestId];
    if (autre) return; /* paiement d'un autre signataire de la même fiche : pas le sien */
    /* Sans contrat noté, la fiche ne suffit que si elle n'a qu'un signataire. */
    const etrangers = (ix.contratsParLead[p.leadId] || []).some(function (c) {
      return !c._emails.some(function (e) { return E[e]; });
    });
    if (etrangers) { doute('fiche_plusieurs_signataires'); return; }
    paie[p.id] = p;
  });
  const parContrat = Object.keys(paie).length > 0;

  /* 2. Repli : même adresse, sans contrat sur le paiement. */
  let parEmail = false;
  rassembler(ix.paiementsParEmail, adresses)
    .concat(rassembler(ix.paiementsParLead, leads.map(function (l) { return l.id; })))
    .forEach(function (p) {
      if (paie[p.id]) return;
      const c = p.contractRequestId && ix.contrats[p.contractRequestId];
      if (c && !c._emails.some(function (e) { return E[e]; })) { doute('paiement_contrat_autre_adresse'); return; }
      paie[p.id] = p; parEmail = true;
    });

  const paiements = Object.keys(paie).map(function (id) { return paie[id]; });
  const customers = uniq(paiements.map(function (p) { return p.gcCustomerId; }));

  /* Le même client GoCardless paie aussi pour quelqu'un d'autre. */
  customers.forEach(function (c) {
    (ix.paiementsParCustomer[c] || []).forEach(function (p) { if (!paie[p.id]) doute('client_gocardless_partage'); });
  });

  /* 3. Fiches de facturation : par client GoCardless, puis par adresse. */
  const fic = {};
  let ficheParCustomer = false;
  rassembler(ix.fichesParCustomer, customers).forEach(function (f) { fic[f.id] = f; ficheParCustomer = true; });
  const parAdresse = rassembler(ix.fichesParEmail, adresses).filter(function (f) { return !fic[f.id]; });
  parAdresse.forEach(function (f) {
    const cs = customersFiche(f);
    const etranger = cs.some(function (c) {
      return customers.indexOf(c) < 0 && (ix.paiementsParCustomer[c] || []).length > 0;
    });
    if (etranger) { doute('fiche_adresse_autre_payeur'); return; }
    fic[f.id] = f;
  });
  const fiches = Object.keys(fic).map(function (id) { return fic[id]; });
  if (!ficheParCustomer && parAdresse.length > 1) doute('plusieurs_fiches_meme_adresse');

  const factures = rassembler(ix.facturesParFiche, fiches.map(function (f) { return f.id; }));

  /* 4. Contre-épreuve : un prélèvement connu dont la facture est ailleurs. */
  paiements.forEach(function (p) {
    const ids = (Array.isArray(p.paymentsHistory) ? p.paymentsHistory : []).map(function (h) { return h && h.gcPaymentId; });
    uniq(ids.concat([p.gcPaymentId])).forEach(function (g) {
      (ix.facturesParGc[g] || []).forEach(function (i) { if (!fic[i.clientId]) doute('facture_sur_autre_fiche'); });
    });
  });

  const ei = fiches.some(function (f) { return f.billingScope === 'ei'; })
    || customers.concat.apply(customers, fiches.map(customersFiche)).some(function (c) { return ix.ei[c]; });

  let etat;
  if (Object.keys(raisons).length) etat = 'douteux';
  else if (ei) etat = 'ei';
  else if (customers.length || factures.length) etat = (parContrat && !parEmail) ? 'relie' : 'relie_email';
  else if (contrats.length || leads.length || fiches.length || paiements.length) etat = 'sans_finance';
  else etat = 'introuvable';

  return { etat: etat, raisons: Object.keys(raisons), contrats: contrats, paiements: paiements, customers: customers, fiches: fiches, factures: factures };
}

/* Deux comptes Academy sur la même fiche ou le même payeur : douteux pour les
   deux. Modifie les résultats reçus et les rend. */
function croiser(resultats) {
  const par = {};
  resultats.forEach(function (r, n) {
    r.customers.forEach(function (c) { ranger(par, 'c:' + c, n); });
    r.fiches.forEach(function (f) { ranger(par, 'f:' + f.id, n); });
  });
  Object.keys(par).forEach(function (k) {
    if (par[k].length < 2) return;
    par[k].forEach(function (n) {
      const r = resultats[n];
      r.etat = 'douteux';
      if (r.raisons.indexOf('partage_entre_eleves') < 0) r.raisons.push('partage_entre_eleves');
    });
  });
  return resultats;
}

module.exports = { indexer, rapprocher, croiser, norm };
