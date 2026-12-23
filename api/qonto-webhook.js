// ============================================================================
// api/qonto-webhook.js — QONTO PRÉVIENT QU'UN LIEN DE PAIEMENT A BOUGÉ
// (23/12/2026)
// ----------------------------------------------------------------------------
// La signature est contrôlée, puis le paiement est RELU chez Qonto : le contenu
// du message ne décide de rien. Un message perdu est rattrapé par la page de
// l'élève et par api/paiement-carte-cron.js ; reçu deux fois, il ne compte
// qu'une fois.
// ============================================================================
'use strict';

const Q = require('./_qontoLiens');
const A = require('./_paiementCarteActions');

function lireBrut(req) {
  return new Promise(function (ok, ko) {
    const m = [];
    let n = 0;
    req.on('data', function (c) { n += c.length; if (n > 200000) { ko(new Error('trop_long')); return; } m.push(c); });
    req.on('end', function () { ok(Buffer.concat(m).toString('utf8')); });
    req.on('error', ko);
  });
}

const handler = async function (req, res) {
  if (req.method !== 'POST') { res.status(405).end(); return; }
  if (Q.manquantes().length) { res.status(503).json({ error: 'non_configure' }); return; }
  let brut = '';
  try { brut = await lireBrut(req); } catch (e) { res.status(400).end(); return; }
  if (!Q.signatureValide(req.headers['x-qonto-signature'], brut)) { res.status(401).json({ error: 'signature' }); return; }
  try {
    const ev = JSON.parse(brut);
    const id = ev && ev.data && ev.data.payment_link_id;
    if (id) await A.confirmerParLien(String(id));
    res.status(200).json({ ok: true });
  } catch (e) {
    console.error('[qonto-webhook]', e && e.message);
    res.status(500).json({ error: 'erreur' });
  }
};
module.exports = handler;
module.exports.config = { api: { bodyParser: false } };
