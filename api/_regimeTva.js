// ============================================================================
// api/_regimeTva.js — RÉGIME DE TVA À LA VALIDATION D'UNE FACTURE
// ----------------------------------------------------------------------------
// 01/12/2026 (2e livraison « sociétés étrangères », choix d'Adrien) :
//
//   1. completerFicheDepuisContrat : la fiche invoice_clients d'un client
//      étranger naît souvent de la synchro GoCardless (Cloud Function), sans
//      numéro de TVA ni pays fiable. Le contrat signé, lui, porte la société
//      vérifiée (api/_companyForeign.js : pays, n° de TVA validé dans VIES).
//      On recopie sur la fiche ce qui lui MANQUE (jamais d'écrasement), avec
//      une trace `_identiteContrat`.
//
//   2. convertirEnExonere : un brouillon calculé avec la TVA française (la
//      fiche n'était pas encore marquée quand le prélèvement est arrivé) est
//      recalculé SUR CE QUI A ÉTÉ PRÉLEVÉ : HT = ancien TTC, TVA 0. La
//      facture correspond toujours au montant réellement payé. L'état
//      d'avant est gardé dans `_avantRegimeTva`.
//
// Règle du régime : vat-regime-core.js (une seule, partagée avec la page).
// ============================================================================

const VR = require('../vat-regime-core.js');

function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

/* Dernier contrat signé d'un client, par l'e-mail de la fiche, dont la
   société est établie hors de France (Canada compris). */
async function contratEtranger(db, card) {
  const email = String((card && card.email) || '').trim();
  if (!email) return null;
  const emails = email === email.toLowerCase() ? [email] : [email, email.toLowerCase()];
  const snap = await db.collection('signature_requests').where('clientEmail', 'in', emails).get();
  let best = null;
  snap.forEach(function (d) {
    const r = d.data() || {};
    const co = r.company || {};
    if (r.status !== 'signed' || !co.country || co.country === 'FR') return;
    const at = r.signedAtIso || '';
    if (!best || at > best.at) best = { id: d.id, at: at, company: co };
  });
  return best;
}

/* → { card, patch, contrat } ; patch = champs écrits sur la fiche (vide si
   rien ne manquait). N'écrit que des champs absents. */
async function completerFicheDepuisContrat(db, admin, clientRef, card) {
  card = card || {};
  const addr = card.address || {};
  const dejaComplete = !!(String(card.vatNumber || '').trim() && addr.countryCode);
  if (dejaComplete) return { card: card, patch: null, contrat: null };
  let c = null;
  try { c = await contratEtranger(db, card); } catch (e) { console.warn('[regimeTva] contrat', e && e.message); return { card: card, patch: null, contrat: null }; }
  if (!c) return { card: card, patch: null, contrat: null };
  const co = c.company;
  const iso = co.country === 'XX' ? VR.isoPays(co.countryLabel) : co.country;
  const label = co.countryLabel || VR.nomPays(iso) || '';
  /* Pays : on ne contredit jamais un pays déjà saisi. Une fiche vide, ou
     restée sur « France » par défaut sans SIRET ni adresse française
     plausible, prend le pays du contrat. Une fiche qui désigne un autre pays
     (ou une société française avec SIRET) ne reçoit RIEN : la fiche fait foi. */
  const isoFiche = VR.isoPays(addr.country);
  const franceParDefaut = isoFiche === 'FR' && !String(card.siret || '').trim() && !/^\d{5}$/.test(String(addr.postalCode || '').trim());
  const memePays = !addr.country || isoFiche === iso || franceParDefaut;
  if (!iso || !memePays) return { card: card, patch: null, contrat: c };

  const patch = {};
  const champs = [];

  if (!String(card.vatNumber || '').trim() && co.vatNumber && (co.eu || co.country === 'MC')) {
    patch.vatNumber = String(co.vatNumber).toUpperCase().replace(/\s+/g, '');
    champs.push('vatNumber');
  }
  if (!String(card.companyName || '').trim() && co.name) { patch.companyName = co.name; champs.push('companyName'); }
  if (!String(card.companyLegalForm || '').trim() && co.legalFormLabel) { patch.companyLegalForm = co.legalFormLabel; champs.push('companyLegalForm'); }

  if (!addr.countryCode) {
    patch['address.countryCode'] = iso;
    champs.push('address.countryCode');
    if (!addr.country || franceParDefaut) { patch['address.country'] = label; champs.push('address.country'); }
    const ca = co.address || {};
    if (!String(addr.line1 || '').trim() && ca.line1) {
      patch['address.line1'] = ca.line1; patch['address.line2'] = ca.line2 || '';
      patch['address.postalCode'] = ca.postalCode || ''; patch['address.city'] = ca.city || '';
      champs.push('address');
    }
  }
  if (!champs.length) return { card: card, patch: null, contrat: c };

  patch._identiteContrat = { requestId: c.id, champs: champs, at: new Date().toISOString(), source: 'invoice-validate' };
  patch.updatedAt = admin.firestore.FieldValue.serverTimestamp();
  await clientRef.update(patch);

  /* La fiche telle qu'elle est maintenant (les chemins pointés appliqués). */
  const next = Object.assign({}, card, { address: Object.assign({}, addr) });
  Object.keys(patch).forEach(function (k) {
    if (k === 'updatedAt') return;
    if (k.indexOf('address.') === 0) next.address[k.slice(8)] = patch[k];
    else next[k] = patch[k];
  });
  return { card: next, patch: patch, contrat: c };
}

/* Lignes et totaux d'un brouillon recalculés sans TVA, au montant prélevé.
   → { ok, invoice } ou { ok:false, raison }. Fonction pure. */
function convertirEnExonere(invoice) {
  const lines = Array.isArray(invoice.lines) ? invoice.lines : [];
  if (!lines.some(function (l) { return Number(l && l.vatRate) > 0; })) return { ok: true, invoice: null };
  const out = [];
  let totalGross = 0, totalDisc = 0, totalHt = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = Object.assign({}, lines[i]);
    const qty = Number(l.qty) || 0;
    const disc = Number(l.discountPct) || 0;
    const rate = Number(l.vatRate) || 0;
    if (rate > 0 && disc > 0) return { ok: false, raison: 'Ligne ' + (i + 1) + ' : remise et TVA sur la même ligne — recalcule ce brouillon à la main (client exonéré de TVA).' };
    if (rate > 0) {
      const ttc = round2(qty * Number(l.unitPriceHt) * (1 + rate / 100));
      l.unitPriceHt = round2(ttc / qty);
      l.vatRate = 0;
    }
    const gross = round2(qty * Number(l.unitPriceHt));
    const discAmount = round2(gross * disc / 100);
    const ht = round2(gross - discAmount);
    l.lineHtBeforeDiscount = gross; l.discountAmount = discAmount; l.lineHtAfterDiscount = ht;
    l.lineVat = 0; l.lineTtc = ht;
    totalGross += gross; totalDisc += discAmount; totalHt += ht;
    out.push(l);
  }
  totalHt = round2(totalHt);
  const before = round2(invoice.totalTtc);
  if (Math.abs(totalHt - before) > 0.01 * lines.length) {
    return { ok: false, raison: 'Recalcul sans TVA : ' + totalHt + ' € au lieu de ' + before + ' € prélevés — vérifie ce brouillon à la main.' };
  }
  return {
    ok: true,
    invoice: {
      lines: out, totalGrossHt: round2(totalGross), totalDiscount: round2(totalDisc), totalHt: totalHt,
      totalVat: 0, totalTtc: totalHt, vatBreakdown: [{ rate: 0, base: totalHt, vat: 0 }],
    },
  };
}

module.exports = { VR, contratEtranger, completerFicheDepuisContrat, convertirEnExonere };
