// ============================================================================
// api/_paiementCarteFermeture.js — ÉCHÉANCE SUIVANTE NON RÉGLÉE : L'ESPACE SE
// FERME APRÈS 7 JOURS, SAUF LA PAGE DE PAIEMENT
// (23/12/2026, décision d'Adrien ; exclu du routing)
// ----------------------------------------------------------------------------
// Le PREMIER prélèvement rejeté ferme déjà l'espace (api/_accesPaiement.js).
// Ici : les suivants. Réglage _config/paiement_carte.fermeture (faux par défaut).
//
//   - Le délai part du jour où l'élève PEUT payer (bouton visible), pas du refus :
//     personne n'est fermé sans avoir eu 7 jours pleins pour régler. Seules sont
//     concernées les échéances ouvertes au paiement par carte : jamais une
//     échéance « Ne pas ouvrir », à décider, contestée, ou d'un client de l'EI.
//   - Une échéance à la fois, comme pour le paiement : la suivante a ses 7 jours
//     une fois la précédente réglée.
//   - Nouvel essai programmé ou parti à la banque : on attend. S'il échoue, 7
//     nouveaux jours.
//   - Un admin a rouvert l'espace depuis (« Ouvrir sans paiement ») : sa décision
//     tient pour cette échéance.
//
// leads/{id}.accesPaiement : { statut:'verrouille', motif:'echeance', echeance,
//   echeanceDate, manuelAvant, … }. Le motif empêche le passage de
//   _accesPaiement de rouvrir au vu des anciens encaissements.
// paiements_carte/{id}.delai : { depuis, vuLe, leve, fermeLe }. `vuLe` = dernier
//   jour où elle était payable ; plus de 2 jours d'écart : le délai repart.
//
// Au moindre doute (GoCardless ou l'Academy ne répond pas), rien ne change.
// ============================================================================
'use strict';

const { db } = require('./_firebaseAdmin');
const C = require('./_paiementCarte');
const F = require('./_espaceFinances');
const Acces = require('./_accesPaiement');
const Core = require('../demarrage-core.js');
const Recouvrement = require('./_recouvrement');

const GC_BASE = process.env.GOCARDLESS_ENVIRONMENT === 'sandbox' ? 'https://api-sandbox.gocardless.com' : 'https://api.gocardless.com';
const HEURE_CONTROLE = 9;
const BUDGET_MS = 30000;

/* Tous les prélèvements GoCardless dans ces états. */
async function prelevements(etats) {
  const out = [];
  for (const st of etats) {
    let apres = null;
    do {
      const r = await fetch(GC_BASE + '/payments?limit=500&status=' + st + (apres ? '&after=' + encodeURIComponent(apres) : ''), {
        headers: { Authorization: 'Bearer ' + process.env.GOCARDLESS_ACCESS_TOKEN, 'GoCardless-Version': '2015-07-06', Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) throw new Error('GoCardless ' + r.status);
      const j = await r.json();
      out.push.apply(out, j.payments || []);
      apres = j.meta && j.meta.cursors && j.meta.cursors.after;
    } while (apres);
  }
  return out;
}

function horlogeParis(ms) {
  const h = {};
  new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).forEach(function (p) { h[p.type] = parseInt(p.value, 10); });
  return { heure: h.hour, minute: h.minute };
}

/* Ce que l'élève voit, avec les adresses de son compte Academy. */
async function vueDuLead(leadId, L) {
  return F.lignesCarte(Acces.emailsAcademy(L, await Acces.contratsDu(leadId, L)));
}
function fermePourEcheance(L) {
  const ap = L.accesPaiement;
  return !!ap && ap.statut === 'verrouille' && ap.motif === 'echeance';
}

/* ── Rouvrir ── */
/* L'échéance qui a fermé l'espace n'est plus due (carte, nouvel essai encaissé,
   virement pointé sur la facture, « Ne pas ouvrir »), ou la règle est éteinte. */
async function rouvrir(leadId, L, cfg, par) {
  const ap = L.accesPaiement;
  if (cfg.actif && cfg.fermeture) {
    const vu = await vueDuLead(leadId, L);
    /* Plus payable par carte, mais toujours dû : l'espace reste fermé. */
    if (Recouvrement.etatDe(vu.dossier.paiements)) return { ok: false, raison: 'recouvrement' };
    const due = vu.lignes.some(function (l) { return l._gc && C.idDe(l._gc.id) === ap.echeance; });
    if (due) return { ok: false, raison: 'toujours_due' };
  }
  const r = await Acces.ouvrir({ id: leadId, data: L }, par, ap.manuelAvant === true);
  if (r.ok) await db.collection('paiements_carte').doc(ap.echeance).set({ delai: null }, { merge: true });
  return r;
}
/* Juste après un paiement par carte. Rend true quand il n'y a plus rien à faire. */
async function apresPaiement(leadId) {
  if (!leadId) return true;
  const s = await db.collection('leads').doc(leadId).get();
  const L = s.exists ? (s.data() || {}) : {};
  if (fermePourEcheance(L)) return !!(await rouvrir(leadId, L, await C.config(), 'paiement-carte')).ok;
  const r = await Acces.ouvrirSiPaye(leadId, 'paiement-carte');
  return !!r.ok || ['pas_verrouille', 'lead_introuvable', 'pas_de_lead'].indexOf(r.raison) >= 0;
}
async function rouvrirCeQuiEstRegle(cfg, bilan) {
  const q = await db.collection('leads').where('accesPaiement.motif', '==', 'echeance').get();
  for (const d of q.docs) {
    const L = d.data() || {};
    if (L._merged === true || !fermePourEcheance(L)) continue;
    try {
      const r = await rouvrir(d.id, L, cfg, 'paiement-carte');
      if (r.ok) bilan.rouverts++;
      else if (r.error) { bilan.erreurs++; console.warn('[paiement-carte] réouverture', d.id, r.error); }
    } catch (e) { bilan.erreurs++; console.warn('[paiement-carte] réouverture', d.id, e && e.message); }
  }
}

/* ── Fermer ── */
async function candidats(cfg) {
  const lus = await Promise.all([
    prelevements(C.REFUSES),
    db.collection('payments').select('leadId', 'gcPaymentId', 'gcSubscriptionId', 'gcInstalmentScheduleId', 'gcMandateId', 'paymentsHistory').get(),
    /* Nouvel essai annulé pour payer par carte, puis abandonné : GoCardless dit « cancelled ». */
    db.collection('paiements_carte').where('essaiAnnule', '==', true).get(),
  ]);
  const paiements = lus[1].docs.map(function (d) { return d.data() || {}; });
  const leads = {};
  lus[0].forEach(function (p) {
    if (!C.ouverte(cfg, p)) return;
    const x = C.paiementDe(p, paiements);
    if (x && x.leadId) leads[x.leadId] = true;
  });
  lus[2].docs.forEach(function (d) { const x = d.data() || {}; if (!x.paye && x.leadId) leads[x.leadId] = true; });
  return Object.keys(leads);
}

/* Ce que tout suivi d'une échéance porte dans paiements_carte/{id}. */
function identite(p, paiement, d, lead, dossier) {
  return {
    gcPaymentId: p.id, gcCustomerId: d.gcCustomerId || paiement.gcCustomerId || dossier.customers[0], paymentId: paiement.id, leadId: lead.id,
    nom: d.nom || lead.data.nom || '', date: p.charge_date || '', echeanceCentimes: p.amount, majLe: Date.now(),
  };
}

async function suivre(leadId, jour, alerter, bilan) {
  const s = await db.collection('leads').doc(leadId).get();
  const L = s.exists ? (s.data() || {}) : null;
  if (!L || L._merged === true) return;
  const ap = L.accesPaiement || {};
  if (ap.statut === 'verrouille') return;
  const vu = await vueDuLead(leadId, L);
  const ligne = vu.lignes.find(function (l) { return l.carte.etat === 'a_payer' || l.carte.etat === 'en_cours'; });
  if (!ligne) return;
  const p = ligne._gc;
  if (C.REFUSES.indexOf(p.status) < 0 && p.status !== 'cancelled') return;

  const ref = db.collection('paiements_carte').doc(ligne.carte.id);
  const paiement = C.paiementDe(p, vu.dossier.paiements);
  const lu = await ref.get();
  const d = lu.exists ? (lu.data() || {}) : {};
  const suivi = C.delaiSuivi(d, jour);
  const depuis = suivi ? d.delai.depuis : jour;
  const leve = ap.statut === 'ouvert' && ap.manuel === true && F.jourParis(new Date(Number(ap.ouvertLe) || 0)) >= depuis;
  const maj = Object.assign(identite(p, paiement, d, { id: leadId, data: L }, vu.dossier), {
    delai: { depuis: depuis, vuLe: jour, leve: leve, fermeLe: suivi ? (d.delai.fermeLe || null) : null },
  });
  if (!suivi) maj.alertes = { espace_ferme: null };
  await ref.set(maj, { merge: true });
  bilan.suivis++;
  if (leve || ligne.carte.etat === 'en_cours' || jour <= C.limiteDe(maj.delai)) return;

  const r = await Acces.verrouiller({ id: leadId, data: L }, 'paiement-carte', {
    motif: 'echeance', echeance: ligne.carte.id, echeanceDate: p.charge_date || '', manuelAvant: ap.manuel === true,
  });
  if (!r.ok) throw new Error('Academy : ' + r.error);
  await ref.set({ delai: { fermeLe: Date.now() } }, { merge: true });
  bilan.fermes++;
  await alerter(ligne.carte.id, 'espace_ferme', 'l\'échéance du ' + Core.fr(p.charge_date) + ' n\'est pas réglée après ' + C.JOURS_FERMETURE
    + ' jours. Son espace Academy est fermé, sauf la page de paiement. Il se rouvre dès qu\'elle est réglée.');
}

/* Une fois par jour, à partir de 9 h. Interrompu par le temps, il reprend au
   passage suivant là où il en était. */
async function controleDuJour(cfg, maintenant, alerter, bilan) {
  const jour = F.jourParis(new Date(maintenant));
  const marque = db.collection('paiements_carte_controles').doc('fermetures-' + jour);
  if ((await marque.get()).exists) return;
  const debut = Date.now();
  const leads = await candidats(cfg);
  const faits = {};
  (await db.collection('paiements_carte').where('delai.vuLe', '==', jour).get()).docs.forEach(function (d) { faits[(d.data() || {}).leadId] = true; });
  for (const id of leads.filter(function (x) { return !faits[x]; })) {
    if (Date.now() - debut > BUDGET_MS) return;
    try { await suivre(id, jour, alerter, bilan); }
    catch (e) { bilan.erreurs++; console.warn('[paiement-carte] délai', id, e && e.message); }
  }
  await marque.set({ le: Date.now(), suivis: bilan.suivis, fermes: bilan.fermes, erreurs: bilan.erreurs });
}

/* Appelé toutes les 10 minutes par _paiementCarteActions.passage. */
async function passage(o) {
  const cfg = await C.config(), maintenant = o.maintenant || Date.now(), h = horlogeParis(maintenant);
  const bilan = { suivis: 0, fermes: 0, rouverts: 0, erreurs: 0 };
  const allumee = cfg.actif && cfg.fermeture;
  /* Le paiement par carte rouvre aussitôt ; les autres règlements, dans l'heure. */
  if (!allumee || h.minute < 10) await rouvrirCeQuiEstRegle(cfg, bilan);
  if (allumee && h.heure >= HEURE_CONTROLE) await controleDuJour(cfg, maintenant, o.alerter, bilan);
  return bilan;
}

module.exports = { prelevements, horlogeParis, identite, apresPaiement, passage };
