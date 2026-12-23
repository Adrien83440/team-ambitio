// TEMPORAIRE — contrats signés contre prélèvements GoCardless. LECTURE SEULE,
// préversion uniquement, initiales seulement. NE PAS FUSIONNER.
'use strict';
const crypto = require('crypto');
const { db } = require('./_firebaseAdmin');
const R = require('./_contract-render');
const EF = require('./_espaceFinances');
const H = 'e302f96e5666e3ec34e954e2714c3b18f1ed2045d0f3b547a4b163eec4b83432', EXP = 1798031077000;
module.exports = async (req, res) => {
  const h = crypto.createHash('sha256').update(String(req.headers['x-cle'] || '')).digest();
  if (process.env.VERCEL_ENV !== 'preview' || Date.now() > EXP || !crypto.timingSafeEqual(h, Buffer.from(H, 'hex'))) { res.status(404).end(); return; }
  res.setHeader('Cache-Control', 'no-store');
  try {
    const ini = function (s) { return String(s || '').trim().split(/\s+/).map(function (x) { return x[0] || ''; }).join('').toUpperCase(); };
    const low = function (s) { return String(s || '').trim().toLowerCase(); };
    const tous = function (q) { return q.docs.map(function (d) { return Object.assign({}, d.data(), { id: d.id }); }); };
    const [sigs, pays, cfg] = await Promise.all([
      db.collection('signature_requests').where('status', '==', 'signed')
        .select('audience', 'leadId', 'clientEmail', 'clientName', 'signers', 'templateId', 'templateName', 'signedAt', 'prefill', 'webSnapshot', 'fieldValues', 'company').get().then(tous),
      db.collection('payments').get().then(tous),
      db.collection('_config').doc('billing').get(),
    ]);
    const ei = (cfg.data() || {}).eiCustomerIds || [];
    const tpls = {};
    await Promise.all(Array.from(new Set(sigs.map(function (s) { return s.templateId; }).filter(Boolean))).map(async function (id) {
      const d = await db.collection('signature_templates').doc(id).get(); tpls[id] = d.exists ? d.data() : null;
    }));
    const jour = function (t) { const d = t && t.toDate ? t.toDate() : (t ? new Date(t) : null); return d && !isNaN(d) ? d.toISOString().slice(0, 10) : ''; };
    const contrat = function (s) {
      const vars = Object.assign({}, s.fieldValues || {}, s.prefill || {});
      const T = tpls[s.templateId] || {};
      const web = s.webSnapshot || T.web;
      const prix = [];
      ((web && web.sections) || []).forEach(function (sec) {
        R.liveBlocks(sec.blocks, vars).forEach(function (b) {
          if (!/€/.test(b) || /recouvrement|capital/i.test(b)) return;
          prix.push(b.replace(/\{\{(?:var|field):([A-Za-z0-9_]+)\}\}/g, function (m, k) { const d = R.varDef(web, k); return '[' + (R.formatVar(d, vars[k]) || '?') + ']'; }).slice(0, 260));
        });
      });
      const pre = {}; Object.keys(s.prefill || {}).forEach(function (k) { const v = s.prefill[k]; if (v === true || /^[\d\s.,€x]+$/.test(String(v)) || String(v).length < 14) pre[k] = v; });
      return { id: s.id.slice(0, 6), nom: s.templateName, le: jour(s.signedAt), fige: !!s.webSnapshot, prix: prix, pre: pre, pays: (s.company || {}).country || '', cp: String(((s.company || {}).address || {}).postalCode || '').slice(0, 2) };
    };
    const par = {};
    pays.forEach(function (p) { if (p.gcCustomerId) (par[p.gcCustomerId] = par[p.gcCustomerId] || []).push(p); });
    const file = Object.keys(par), out = [];
    const jeton = process.env.GOCARDLESS_ACCESS_TOKEN;
    const gcListe = async function (r, c) {
      for (let essai = 0; essai < 4; essai++) {
        const x = await fetch('https://api.gocardless.com/' + r + '?limit=500&customer=' + c, { headers: { Authorization: 'Bearer ' + jeton, 'GoCardless-Version': '2015-07-06' } });
        if (x.ok) return (await x.json())[r];
        if (x.status !== 429) throw new Error('gc ' + x.status);
        await new Promise(function (k) { setTimeout(k, 3000); });
      }
      throw new Error('gc 429');
    };
    await Promise.all([1, 2, 3, 4, 5].map(async function () {
      while (file.length) {
        const c = file.shift(), l = par[c];
        const ids = l.map(function (p) { return p.contractRequestId; }).filter(Boolean), leads = l.map(function (p) { return p.leadId; }).filter(Boolean), mails = l.map(function (p) { return low(p.leadEmail); }).filter(Boolean);
        const cs = sigs.filter(function (s) { return s.audience !== 'admin' && (ids.indexOf(s.id) >= 0 || leads.indexOf(s.leadId) >= 0 || mails.indexOf(low((s.signers && s.signers[0] && s.signers[0].email) || s.clientEmail)) >= 0); });
        const gc = {}; let err = '';
        try { const r = await Promise.all(['payments', 'subscriptions', 'instalment_schedules'].map(function (k) { return gcListe(k, c); })); gc.payments = r[0]; gc.subscriptions = r[1]; gc.instalment_schedules = r[2]; } catch (e) { err = e.message; }
        const lignes = err ? [] : EF.prelevementsPourEleve(gc, [], l, new Date().toISOString().slice(0, 10));
        out.push({ client: c, qui: ini(l[0].leadName || l[0].clientName || (cs[0] && cs[0].clientName)), ei: ei.indexOf(c) >= 0, err: err || undefined,
          contrats: cs.map(contrat),
          team: l.map(function (p) { return { st: p.status, total: p.totalAmount, type: p.type, n: p.installmentsCount, mens: p.installmentAmount, prem: p.firstInstallmentAmount, desc: p.description, cree: jour(p.createdAt), sub: p.gcSubscriptionId || p.gcInstalmentScheduleId || p.gcPaymentId || '' }; }),
          subs: (gc.subscriptions || []).map(function (s) { return [s.id, s.status, s.amount / 100, s.count, s.start_date, (s.upcoming_payments || []).length]; }),
          plans: (gc.instalment_schedules || []).map(function (s) { return [s.id, s.status, s.total_amount / 100]; }),
          gc: (gc.payments || []).map(function (p) { return [p.charge_date, p.amount / 100, p.status, p.amount_refunded / 100, (p.links.subscription || p.links.instalment_schedule || 'ponctuel').slice(-6)]; }).sort(),
          vu: { total: Math.round(lignes.reduce(function (a, x) { return a + x.montant; }, 0) * 100) / 100, lignes: lignes.map(function (x) { return [x.date, x.montant, x.statut]; }) } });
      }
    }));
    res.status(200).json({ clients: out.length, out: out });
  } catch (e) { res.status(500).json({ erreur: String(e && e.message) }); }
};
