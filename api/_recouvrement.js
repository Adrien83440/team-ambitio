// ============================================================================
// api/_recouvrement.js — CLIENT EN RECOUVREMENT OU PERDU : LA RÈGLE
// (24/12/2026, demande d'Adrien ; exclu du routing)
// ----------------------------------------------------------------------------
// Une seule source : payments/{id}.recouvrement { status, note, at, by, history[] },
// posée par l'onglet Impayés (api/payments-unpaid.js) ou par Paiements par carte
// (api/paiement-carte-admin.js).
//   transmis, en_cours : chez le cabinet. Plus aucun paiement par carte.
//   abandonne          : client perdu, irrecouvrable. Archivé, rien n'est effacé.
// Un seul paiement marqué vaut pour TOUT le client, échéances à venir comprises.
// a_transmettre et regle ne bloquent rien.
// ============================================================================
'use strict';

const STATUTS = ['', 'a_transmettre', 'transmis', 'en_cours', 'regle', 'abandonne'];
const CABINET = ['transmis', 'en_cours'];
const PERDU = 'abandonne';

function statutDe(p) { return (p && p.recouvrement && p.recouvrement.status) || ''; }

/* PURE. null, ou { etat: 'recouvrement' | 'perdu', note, le, par }. */
function etatDe(paiements) {
  const marques = (paiements || []).filter(function (p) { return CABINET.indexOf(statutDe(p)) >= 0 || statutDe(p) === PERDU; });
  if (!marques.length) return null;
  /* Un dossier encore chez le cabinet l'emporte : le client n'est pas archivé. */
  const p = marques.find(function (x) { return CABINET.indexOf(statutDe(x)) >= 0; }) || marques[0];
  const r = p.recouvrement;
  return { etat: statutDe(p) === PERDU ? 'perdu' : 'recouvrement', note: r.note || '', le: Number(r.at) || null, par: r.by || '' };
}

/* PURE. Le nouveau champ, avec son historique. */
function suivant(avant, status, note, par) {
  const e = { status: status, note: String(note || '').slice(0, 1000), at: Date.now(), by: par };
  return Object.assign({}, e, { history: ((avant && avant.history) || []).concat([e]).slice(-30) });
}

module.exports = { STATUTS, CABINET, PERDU, statutDe, etatDe, suivant };
