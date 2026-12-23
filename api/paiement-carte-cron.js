// ============================================================================
// api/paiement-carte-cron.js — ÉCHÉANCES RÉGLÉES PAR CARTE, PASSAGE RÉGULIER
// (23/12/2026, toutes les 10 minutes)
// ----------------------------------------------------------------------------
// Confirme ce que ni la page de l'élève ni Qonto n'ont signalé, ferme les liens
// de plus de 2 h, reprend les suites en échec, contrôle une fois par jour.
// Sans paiement par carte en cours, trois lectures vides. GET Bearer CRON_SECRET.
// ============================================================================
'use strict';

const { passage } = require('./_paiementCarteActions');

module.exports = async function (req, res) {
  const s = process.env.CRON_SECRET;
  if (!s || req.headers.authorization !== 'Bearer ' + s) { res.status(401).json({ ok: false }); return; }
  try { res.status(200).json(Object.assign({ ok: true }, await passage())); }
  catch (e) { console.error('[paiement-carte-cron]', e && e.message); res.status(500).json({ ok: false }); }
};
