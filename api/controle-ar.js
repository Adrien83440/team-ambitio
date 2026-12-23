// TEMPORAIRE — rattachement d'une fiche paiement. LECTURE SEULE, préversion
// uniquement, noms réduits aux initiales. NE PAS FUSIONNER.
'use strict';
const crypto = require('crypto');
const { db } = require('./_firebaseAdmin');
const H = '5eb713a13c40afb1f2799cdc023b575c7c3aec18419745c09eb12c297c339f3b', EXP = 1798048367000;
const CUS = ['CU01M9JM3NKQ4PT2ND2BVHFYWCDK', 'CU01M9N59DA6M6KJ2EXGSP2XNF1F'];
function ini(s) { return String(s || '').trim().split(/[\s@._-]+/).map(function (x) { return (x[0] || '').toUpperCase(); }).join('.'); }
function propre(v, k, n) {
  if (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean') return v;
  if (v && typeof v.toDate === 'function') return 'T:' + v.toDate().toISOString();
  if (Array.isArray(v)) return n > 4 ? '[' + v.length + ']' : v.slice(0, 12).map(function (x) { return propre(x, k, n + 1); });
  if (typeof v === 'object') {
    if (n > 4) return '{…}';
    const o = {}; Object.keys(v).forEach(function (c) { o[c] = propre(v[c], c, n + 1); }); return o;
  }
  const s = String(v);
  if (/pdf|base64|html|token|secret|iban|signature|quiz|formAnswers|transcript|summary/i.test(k)) return '(' + s.length + ')';
  if (/note|comment|message|text/i.test(k)) return '(texte ' + s.length + ')';
  if (/name|nom|prenom|email|mail|phone|tel|adress|address|line1|city|siret|^client$|^prospect$|company|societe/i.test(k)) return '~' + ini(s);
  return s.replace(/[^\s@]+@[^\s@]+/g, '~mail').replace(/\+?\d[\d .]{8,}\d/g, function (m) { return /^\d{4}-/.test(m) ? m : '~num'; }).slice(0, 160);
}
module.exports = async (req, res) => {
  const h = crypto.createHash('sha256').update(String(req.headers['x-cle'] || '')).digest();
  if (process.env.VERCEL_ENV !== 'preview' || Date.now() > EXP || !crypto.timingSafeEqual(h, Buffer.from(H, 'hex'))) { res.status(404).end(); return; }
  res.setHeader('Cache-Control', 'no-store');
  try {
    const l = function (q) { return q.docs.map(function (d) { return Object.assign({}, d.data(), { _chemin: d.ref.path, id: d.id }); }); };
    const ou = async function (col, champ, vals) { vals = Array.from(new Set(vals.filter(Boolean))).slice(0, 30); return vals.length ? l(await db.collection(col).where(champ, 'in', vals).get()) : []; };
    const uni = function () { const m = {}; [].concat.apply([], arguments).forEach(function (x) { m[x._chemin] = x; }); return Object.values(m); };
    let pays = await ou('payments', 'gcCustomerId', CUS);
    let sigs = await ou('signature_requests', 'leadId', pays.map(function (p) { return p.leadId; }));
    const mails = pays.map(function (p) { return p.leadEmail; });
    sigs = uni(sigs, await ou('signature_requests', 'clientEmail', mails));
    for (const p of pays) if (p.contractRequestId) { const d = await db.collection('signature_requests').doc(p.contractRequestId).get(); if (d.exists) sigs = uni(sigs, [Object.assign({}, d.data(), { _chemin: d.ref.path, id: d.id })]); }
    const fiches = uni(await ou('invoice_clients', 'gcCustomerId', CUS), await ou('invoice_clients', 'gocardlessCustomerId', CUS));
    const inv = await ou('invoices', 'clientId', fiches.map(function (f) { return f.id; }));
    const sigMails = sigs.map(function (s) { return String((s.signers && s.signers[0] && s.signers[0].email) || s.clientEmail || '').toLowerCase(); });
    pays = uni(pays, await ou('payments', 'contractRequestId', sigs.map(function (s) { return s.id; })), await ou('payments', 'leadId', sigs.map(function (s) { return s.leadId; })));
    const lids = Array.from(new Set(pays.map(function (p) { return p.leadId; }).concat(sigs.map(function (s) { return s.leadId; })).filter(Boolean)));
    let leads = uni(await ou('leads', 'email', sigMails.concat(mails, fiches.map(function (f) { return f.email; }))));
    for (const id of lids) { const d = await db.collection('leads').doc(id).get(); if (d.exists) leads = uni(leads, [Object.assign({}, d.data(), { _chemin: d.ref.path, id: d.id })]); }
    const tousLids = leads.map(function (x) { return x.id; });
    const bk = await ou('bookings', 'leadId', tousLids);
    const subs = await ou('subscriptions', 'gcCustomerId', CUS);
    const cl = uni(await ou('clients', '_leadId', tousLids), await ou('clients', 'email', sigMails.concat(mails)));
    const cles = tousLids.concat(bk.map(function (b) { return b.id; }), pays.map(function (p) { return p.id; }), sigs.map(function (s) { return s.id; }));
    const com = [];
    (await db.collectionGroup('mois').get()).docs.forEach(function (d) {
      const lignes = function (v, ch) {
        if (!v || typeof v !== 'object' || typeof v.toDate === 'function') return;
        if (!Array.isArray(v) && Object.keys(v).some(function (k) { return typeof v[k] === 'string' && cles.some(function (c) { return v[k].indexOf(c) >= 0; }); })) { com.push({ ou: d.ref.path, ch: ch, v: propre(v, '', 0) }); return; }
        Object.keys(v).forEach(function (k) { lignes(v[k], ch + '/' + k); });
      };
      lignes(d.data(), '');
    });
    const garde = function (o, re) { const r = { id: o.id }; Object.keys(o).forEach(function (k) { if (re.test(k)) r[k] = propre(o[k], k, 0); }); return r; };
    res.status(200).json({
      paiements: pays.map(function (p) { return propre(p, '', 0); }),
      contrats: sigs.map(function (s) { return Object.assign(garde(s, /^(status|audience|leadId|templateName|signedAt|createdAt|clientName|clientEmail|payment|paiement|prefill|closer|sentBy|createdBy|bookingId)/i), { signataire: ini(s.signers && s.signers[0] && s.signers[0].email) }); }),
      leads: leads.map(function (x) { return garde(x, /^(nom|name|prenom|email|stage|status|_merged|mergedInto|isClient|clientSince|closedData|closePilot|contract|paiement|payment|acces|offre|assignedTo|setterSlug|montant|demarrage)/i); }),
      rdv: bk.map(function (b) { return garde(b, /^(leadId|date|start|status|outcome|result|closeData|typeLabel|closedAt)/i); }),
      commissions: com,
      factures: inv.map(function (i) { return garde(i, /^(clientId|number|status|totalTtc|totalHt|gcPaymentId|gcChargeDate|_archived|items|lines|sourcePaymentId|paymentId)/i); }),
      fiches: fiches.map(function (f) { return propre(f, '', 0); }),
      abos: subs.map(function (s) { return propre(s, '', 0); }),
      clients: cl.map(function (c) { return garde(c, /^(_leadId|nom|name|email|programme|formule|offre|coach|paiement|payment|contract|contrat|quota|dateEntree)/i); }),
    });
  } catch (e) { res.status(500).json({ erreur: String(e && e.message) }); }
};
