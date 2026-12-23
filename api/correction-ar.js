// TEMPORAIRE — correction d'une fiche paiement et d'un contrat mal rattachés,
// validée par Adrien le 23/12/2026. Préversion uniquement, à blanc par défaut.
// NE PAS FUSIONNER.
'use strict';
const crypto = require('crypto');
const { admin, db } = require('./_firebaseAdmin');
const H = '718db0c88668d5923ff1e6080774c9ba9627257dacc285764265f0dee32136f5', EXP = 1798048977000;
const PR = 'payments/TX5Vqphr84CIDNdpI1v7', PG = 'payments/SHyJCcnIfqoYqeorzzra';
const LR = 'leads/7uY6Fp5Zhixff1sTZCdl', LG = 'leads/stFoVCMfZwogvRprWEYE';
const CE = 'signature_requests/DRlB2t7HbcrGyC0OroEp', CB = 'signature_requests/u36faeNgSQdmv0DYUD0L';
const ID = function (p) { return p.split('/')[1]; };
function iso(v) { return v && typeof v.toDate === 'function' ? v.toDate().toISOString() : v; }
function clair(v) { return JSON.parse(JSON.stringify(v === undefined ? null : v, function (k) { return iso(this[k]); })); }
function exiger(c, m) { if (!c) { const e = new Error('ecart : ' + m); e.ecart = true; throw e; } }

function plan(d) {
  const r = d[PR], g = d[PG], l = d[LR], e = d[CE], b = d[CB];
  const mail = function (s) { return String((s.signers && s.signers[0] && s.signers[0].email) || s.clientEmail || '').trim().toLowerCase(); };
  const bas = function (s) { return String(s || '').trim().toLowerCase(); };
  const a = function (h, id) { return (h || []).some(function (x) { return x && x.gcPaymentId === id; }); };
  const P4R = 'PM01XYRMVC84G32NCQ8Q1S4VMTVH', P4G = 'PM01XYV5YF6ND87AQ3P2HAVGRCDA';
  exiger(r.leadId === ID(LR) && r.gcSubscriptionId === 'SB01KZ433SNR6TECDQK0SB9XK7VG', 'identité paiement R');
  exiger(r.totalAmount === 15600 && r.installmentAmount === 3900 && r.installmentsCount === 4 && r.description === 'Elite Phenix' && r.status === 'completed', 'montants paiement R');
  exiger(r.paidCount === 3 && r.paidAmount === 5400 && r.paymentsHistory.length === 3 && !a(r.paymentsHistory, P4R), 'compteurs paiement R');
  exiger(g.leadId === ID(LG) && g.gcSubscriptionId === 'SB01KZ6MJH5F49VG7B8Z44GHEBV6' && g.totalAmount === 15600 && g.status === 'completed', 'identité paiement G');
  exiger(g.paidCount === 3 && g.paidAmount === 11700 && g.paymentsHistory.length === 3 && !a(g.paymentsHistory, P4G), 'compteurs paiement G');
  exiger(e.leadId === ID(LR) && e.status === 'signed' && mail(e) && mail(e) === bas(d[LG].email), 'contrat Elite = adresse de G');
  exiger(b.leadId === ID(LR) && b.status === 'signed' && b.signedAt && b.templateName && mail(b) === bas(l.email), 'contrat Business = adresse de R');
  exiger(l.contractSignatureRequestId === ID(CE) && l.contractTemplateName === e.templateName, 'fiche prospect R');
  const signe = typeof b.signedAt.toDate === 'function' ? b.signedAt : admin.firestore.Timestamp.fromDate(new Date(b.signedAt));
  const m = {};
  /* Historique rangé du plus récent au plus ancien, comme les lignes en place. */
  m[PR] = { totalAmount: 7200, installmentAmount: 1800, description: 'Business Phénix', paidCount: 4, paidAmount: 7200,
    paymentsHistory: [{ gcPaymentId: P4R, amount: 1800, date: '2026-11-05', status: 'paid_out' }].concat(r.paymentsHistory) };
  m[PG] = { paidCount: 4, paidAmount: 15600,
    paymentsHistory: [{ gcPaymentId: P4G, amount: 3900, date: '2026-11-06', status: 'paid_out' }].concat(g.paymentsHistory) };
  m[LR] = { contractTemplateName: b.templateName, contractSignatureRequestId: ID(CB), contractSignedAt: signe };
  m[CE] = { leadId: ID(LG) };
  return m;
}
function avantDe(d, m) { const o = {}; Object.keys(m).forEach(function (p) { o[p] = {}; Object.keys(m[p]).forEach(function (k) { o[p][k] = d[p][k] === undefined ? null : d[p][k]; }); }); return o; }

module.exports = async (req, res) => {
  const h = crypto.createHash('sha256').update(String(req.headers['x-cle'] || '')).digest();
  if (process.env.VERCEL_ENV !== 'preview' || Date.now() > EXP || !crypto.timingSafeEqual(h, Buffer.from(H, 'hex'))) { res.status(404).end(); return; }
  res.setHeader('Cache-Control', 'no-store');
  const chemins = [PR, PG, LR, LG, CE, CB], refs = chemins.map(function (p) { return db.doc(p); });
  const lire = function (snaps) { const d = {}; snaps.forEach(function (s, i) { exiger(s.exists, 'absent ' + chemins[i]); d[chemins[i]] = s.data(); }); return d; };
  const mode = String(req.headers['x-mode'] || 'blanc');
  try {
    if (mode === 'relire') {
      const d = lire(await db.getAll.apply(db, refs)), o = {};
      [[PR, ['totalAmount', 'installmentAmount', 'installmentsCount', 'description', 'status', 'paidCount', 'paidAmount', 'paymentsHistory']],
        [PG, ['totalAmount', 'status', 'paidCount', 'paidAmount', 'paymentsHistory']],
        [LR, ['contractTemplateName', 'contractSignatureRequestId', 'contractSignedAt', 'clientSince', 'stage']], [CE, ['leadId', 'status', 'templateName']]]
        .forEach(function (x) { o[x[0]] = {}; x[1].forEach(function (k) { o[x[0]][k] = clair(d[x[0]][k]); }); });
      res.status(200).json(o); return;
    }
    if (mode === 'appliquer' && req.method === 'POST') {
      const trace = db.collection('audit_log').doc();
      await db.runTransaction(async function (t) {
        const d = lire(await t.getAll.apply(t, refs)), m = plan(d);
        Object.keys(m).forEach(function (p) { t.update(db.doc(p), m[p]); });
        t.set(trace, { action: 'correction_paiement_contrat', type: 'correction_paiement_contrat', at: admin.firestore.FieldValue.serverTimestamp(),
          by: 'agent (validé par Adrien le 23/12/2026)', motif: 'Contrat Elite créé depuis la fiche prospect d\'un autre client',
          avant: Object.keys(m).map(function (p) { return { doc: p, champs: avantDe(d, m)[p] }; }),
          apres: Object.keys(m).map(function (p) { return { doc: p, champs: m[p] }; }) });
      });
      res.status(200).json({ ecrit: true, trace: trace.path }); return;
    }
    const d = lire(await db.getAll.apply(db, refs)), m = plan(d);
    res.status(200).json({ aBlanc: true, avant: clair(avantDe(d, m)), apres: clair(m),
      clesContrat: Object.keys(d[CE]).filter(function (k) { return /lead|booking|person|client/i.test(k); }) });
  } catch (e) { res.status(e.ecart ? 409 : 500).json({ erreur: String(e && e.message) }); }
};
