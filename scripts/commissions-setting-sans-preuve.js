// ============================================================================
// scripts/commissions-setting-sans-preuve.js — rattrapage du 30/11/2026
// ----------------------------------------------------------------------------
// Constat d'Adrien : une ligne « Setting Self-Booking » (125 €) chez un closer
// pour une cliente venue seule par le setting écrit Instagram. Cause : au
// close, sans setter désigné ni poseur du RDV, la commission de setting
// retombait sur le GESTIONNAIRE de la fiche (repli retiré le 30/11/2026 dans
// alteore-flow.js, resolveClosingActors).
//
// Ce script liste les lignes de setting AUTOMATIQUES déjà créées dont le
// bénéficiaire n'a NI posé le RDV (bookings.bookedBySlug) NI été désigné
// setter de la fiche (leads.setterSlug).
//   • Self-Booking sans preuve  → À RETIRER (avec --apply).
//   • No-Booking sans preuve    → seulement SIGNALÉ, jamais retiré ici (le
//     setter a pu être choisi à la main par le closer dans la modale du RDV).
//
// Rien n'est effacé sans trace : chaque ligne retirée est d'abord copiée,
// entière, dans commissions_retraits_log/{id} (Admin SDK seul).
//
// Lecture seule par défaut. Écriture uniquement avec --apply, après validation
// de la liste par Adrien (CLAUDE.md, règle 3).
//
//   GOOGLE_APPLICATION_CREDENTIALS=~/.secrets/ambitio-team-sa.json \
//     node scripts/commissions-setting-sans-preuve.js              # à blanc
//   ... node scripts/commissions-setting-sans-preuve.js --apply    # écriture
//   Option : --depuis=2026-10 (mois de départ, défaut 2026-10)
// ============================================================================
'use strict';
const R = require('./_firestore-rest.js');

const APPLY = process.argv.indexOf('--apply') >= 0;
const argDepuis = process.argv.filter(function (a) { return /^--depuis=\d{4}-\d{2}$/.test(a); })[0];
const DEPUIS = argDepuis ? argDepuis.split('=')[1] : '2026-10';

function moisJusquA(depuis) {
  const out = [];
  const now = new Date();
  let y = Number(depuis.slice(0, 4)), m = Number(depuis.slice(5, 7));
  const yFin = now.getUTCFullYear(), mFin = now.getUTCMonth() + 2;      // mois suivant compris (règle M+1)
  while (y < yFin || (y === yFin && m <= mFin)) {
    out.push(y + '-' + (m < 10 ? '0' : '') + m);
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

async function ficheVivante(id) {
  let doc = id ? await R.getDoc('leads/' + id) : null;
  for (let i = 0; i < 3 && doc && doc.data && doc.data._merged === true && doc.data._mergedInto; i++) {
    doc = await R.getDoc('leads/' + doc.data._mergedInto);
  }
  return doc && doc.data ? doc.data : null;
}

(async function main() {
  console.log(APPLY ? '=== APPLY — écriture ===' : '=== À BLANC — aucune écriture ===');
  const tm = await R.getDoc('_meta/team_members');
  const raw = (tm && tm.data && tm.data.members) || [];
  const members = Array.isArray(raw) ? raw : Object.keys(raw).map(function (k) { return raw[k]; });
  const slugs = members.filter(function (m) { return m && m.slug; }).map(function (m) { return m.slug; });
  const mois = moisJusquA(DEPUIS);
  console.log('Membres : ' + slugs.length + ' · mois : ' + mois.join(', ') + '\n');

  let nRetirer = 0, eurRetirer = 0, eurValide = 0, nSignale = 0, nProuve = 0;
  for (const slug of slugs) {
    for (const mk of mois) {
      const path = 'commissions/' + slug + '/mois/' + mk;
      const doc = await R.getDoc(path);
      const deals = (doc && doc.data && doc.data.deals) || [];
      const cibles = deals.filter(function (d) { return d && d.type === 'Setting' && d.auto === true; });
      if (!cibles.length) continue;
      const aRetirer = [];
      for (const d of cibles) {
        const bk = d.bookingId ? await R.getDoc('bookings/' + d.bookingId) : null;
        const b = (bk && bk.data) || null;
        const lead = await ficheVivante(d.leadId || (b && b.leadId));
        const pose = !!(b && b.bookedBySlug === slug);
        const designe = !!(lead && lead.setterSlug === slug);
        if (pose || designe) {
          nProuve++;
          /* Prouvé, mais à regarder : setter désigné PAR LUI-MÊME alors que le
             RDV a été posé par quelqu'un d'autre. Jamais retiré ici. */
          if (!pose && lead && lead.setterSetBy === slug && b && b.bookedBySlug && b.bookedBySlug !== slug) {
            console.log('  👁 À REGARDER (non retiré)  ' + slug + ' · ' + mk + ' · ' + (d.client || '?') + ' · ' + (Number(d.comm) || 0) + ' € · ' +
              (d.subtype === 'selfBooking' ? 'Self-Booking' : 'No-Booking') + ' : s\u2019est désigné setter lui-même, RDV posé par ' + b.bookedBySlug + ' · ' + d.dealKey);
          }
          continue;
        }
        const att = (b && b.landing && b.landing.attribution) || {};
        const detail = slug + ' · ' + mk + ' · ' + (d.client || '?') + ' · ' + (d.offre || '?') + ' · ' + (Number(d.comm) || 0) + ' € · ' +
          (d.ok ? 'VALIDÉE' : 'en attente') + ' · ' + (d.subtype === 'selfBooking' ? 'Self-Booking' : 'No-Booking') +
          '\n      RDV : ' + (b ? ('posé par ' + (b.bookedBySlug || 'le prospect lui-même') + (att.utm_medium ? ' · utm_medium=' + att.utm_medium : '') + (att.utm_source ? ' · utm_source=' + att.utm_source : '')) : 'introuvable') +
          ' · fiche : setter=' + ((lead && lead.setterSlug) || 'aucun') + ', gestionnaire=' + ((lead && lead.assignedTo) || 'personne') +
          ' · ' + d.dealKey;
        if (d.subtype === 'selfBooking') {
          console.log('  ✂ À RETIRER  ' + detail);
          aRetirer.push(d);
          nRetirer++; eurRetirer += Number(d.comm) || 0; if (d.ok) eurValide += Number(d.comm) || 0;
        } else {
          console.log('  ⚠ SIGNALÉ (No-Booking, non retiré)  ' + detail);
          nSignale++;
        }
      }
      if (!aRetirer.length || !APPLY) continue;
      const cles = {};
      aRetirer.forEach(function (d) { cles[d.dealKey] = 1; });
      const restant = deals.filter(function (d) { return !(d && d.dealKey && cles[d.dealKey] && d.type === 'Setting' && d.auto === true); });
      const logId = 'ret_' + new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15) + 'Z_' + slug + '_' + mk;
      // Trace d'abord : en cas d'échec au milieu, la ligne est tracée ET encore là, jamais perdue.
      await R.createDoc('commissions_retraits_log/' + logId, {
        slug: slug, mois: mk, at: new Date(),
        motif: 'Setting Self-Booking sans setter prouvé (ni poseur du RDV, ni setter désigné) — décision Adrien 30/11/2026',
        lignes: aRetirer, avant: deals.length, apres: restant.length
      });
      await R.patchDoc(path, { deals: restant }, ['deals']);
      console.log('    → ' + path + ' : ' + deals.length + ' → ' + restant.length + ' ligne(s), trace ' + logId);
    }
  }
  console.log('\n' + nProuve + ' ligne(s) de setting avec preuve (non touchées).');
  console.log(nSignale + ' ligne(s) No-Booking sans preuve, signalée(s) seulement.');
  console.log(nRetirer + ' ligne(s) Self-Booking sans preuve = ' + eurRetirer + ' € (dont ' + eurValide + ' € déjà validés)' +
    (APPLY ? ' — RETIRÉES, tracées.' : ' — à blanc, rien écrit.'));
})().catch(function (e) { console.error('ERREUR', e && e.message); process.exit(1); });
