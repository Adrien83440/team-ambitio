// ============================================================================
// api/academy-espace.js — ESPACE ÉLÈVE : CE QUE L'ACADEMY LIT DANS TEAM
// ----------------------------------------------------------------------------
// L'élève retrouve dans l'Academy ce que Team possède déjà. Aucune copie :
// l'Academy interroge cette route à chaque ouverture de page.
//
//   POST { action: 'seances', emails: [adresse du compte, adresses précédentes] }
//   En-tête x-bridge-key = ACADEMY_BRIDGE_KEY (serveur → serveur uniquement).
//
//   → { ok:true, found:true, seances:[{ id, numero, annee, date, coach, statut,
//       lienReplay }] }
//   → { ok:true, found:false }              aucune fiche coaching
//   → { ok:true, found:false, doute:true }  plusieurs fiches : rien n'est servi
//
//   POST { action: 'finances', emails }        prélèvements, factures, contrats
//   POST { action: 'carte_ouvrir'|'carte_verifier', emails, id }   régler par
//     carte une échéance refusée (23/12/2026). `id` = identifiant opaque servi
//     par « finances ». → { ok:true, etat, url? } ou { ok:false, code }.
//     AUCUN montant n'est accepté : tout est recalculé ici
//     (api/_paiementCarteActions.js). Seule action de ce fichier qui écrit.
//   POST { action: 'facture_pdf'|'contrat_pdf', emails, id }   → le PDF, ou 404
//     (api/_espaceFinances.js ; jamais pour un coach : c'est l'Academy qui le
//     vérifie, elle seule connaît la session)
//
// L'Academy envoie l'adresse de la SESSION de l'élève, jamais celle d'une
// page : cette route fait confiance au pont, pas au navigateur.
//
// LISTE FERMÉE DE CHAMPS. Ni notes du coach (`notes`), ni synthèse non
// partagée : le compte rendu d'une séance reste celui que le coach a envoyé à
// l'Academy (api/academy-seance.js). Hors paiement par carte, N'ÉCRIT RIEN.
// ============================================================================
'use strict';

const { db } = require('./_firebaseAdmin');
const parseBody = require('./_parseBody');
const { ficheParContrat } = require('./academy-client-info');
const { finances, facturePdf, contratPdf } = require('./_espaceFinances');

const ACTIONS = ['seances', 'finances', 'facture_pdf', 'contrat_pdf', 'carte_ouvrir', 'carte_verifier'];
/* Vercel refuse une réponse de plus de ~4,5 Mo. */
const MAX_PDF = 4 * 1024 * 1024;

function lower(e) { return String(e || '').trim().toLowerCase(); }
function dateOk(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v); }
function lienOk(v) { const s = String(v || '').trim(); return /^https:\/\/[^\s"'<>]+$/i.test(s) && s.length <= 600 ? s : ''; }

/* PURE. Mêmes identifiants que api/academy-seance.js : c'est la clé de
   rapprochement avec les séances déjà connues de l'Academy. */
function seancesPourEleve(c, aujourdhui) {
  const brutes = [];
  (Array.isArray(c.years) ? c.years : []).forEach(function (y) {
    ((y && y.sessions) || []).forEach(function (s) { brutes.push({ s: s, annee: String(y.label || y.annee || y.year || '') }); });
  });
  (Array.isArray(c.sessions) ? c.sessions : []).forEach(function (s) { brutes.push({ s: s, annee: '' }); });

  const vus = {}, out = [];
  brutes.forEach(function (x) {
    const s = x.s;
    if (!s || !dateOk(s.date) || !isFinite(Number(s.numero))) return;
    const passee = s.statut === 'fait' || s.statut === 'consommee';
    /* Une séance planifiée dont la date est passée n'a pas eu lieu ce jour-là. */
    if (!passee && s.date < aujourdhui) return;
    const id = 'alteor-' + (x.annee ? x.annee.replace(/\s+/g, '') + '-' : '') + Number(s.numero);
    if (vus[id]) return;
    vus[id] = true;
    out.push({
      id: id, numero: Number(s.numero), annee: x.annee, date: s.date, coach: String(s.coach || '').slice(0, 160),
      statut: s.statut === 'fait' ? 'tenue' : (s.statut === 'consommee' ? 'non_honoree' : ''),
      lienReplay: s.statut === 'fait' ? lienOk(s.visioUrl) : '',
    });
  });
  return out.sort(function (a, b) { return a.date.localeCompare(b.date) || a.numero - b.numero; });
}

/* Les fiches coaching de cet élève : par adresse, sinon par contrat signé. */
async function fichesDe(emails) {
  const parId = {};
  const lus = await Promise.all(emails.map(function (e) { return db.collection('clients').where('email', '==', e).limit(5).get(); }));
  lus.forEach(function (q) { q.docs.forEach(function (d) { parId[d.id] = d; }); });
  if (!Object.keys(parId).length) {
    const par = await Promise.all(emails.map(function (e) { return ficheParContrat(e); }));
    par.forEach(function (d) { if (d) parId[d.id] = d; });
  }
  return Object.keys(parId).map(function (id) { return parId[id].data() || {}; });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'method_not_allowed' }); return; }
  const cle = process.env.ACADEMY_BRIDGE_KEY || '';
  if (!cle || String(req.headers['x-bridge-key'] || '') !== cle) { res.status(401).json({ ok: false, error: 'unauthorized' }); return; }

  const body = parseBody(req) || {};
  const emails = Array.from(new Set((Array.isArray(body.emails) ? body.emails : []).map(lower).filter(Boolean))).slice(0, 10);
  if (ACTIONS.indexOf(body.action) < 0 || !emails.length) { res.status(400).json({ ok: false, error: 'donnees_invalides' }); return; }

  try {
    if (body.action === 'finances') { res.status(200).json(await finances(emails)); return; }
    if (body.action === 'carte_ouvrir' || body.action === 'carte_verifier') {
      const A = require('./_paiementCarteActions'); /* ici : inutile aux lectures */
      const id = String(body.id || '');
      if (!/^[0-9a-f]{32}$/.test(id)) { res.status(400).json({ ok: false, error: 'donnees_invalides' }); return; }
      res.status(200).json(await (body.action === 'carte_ouvrir' ? A.ouvrir : A.verifier)(emails, id));
      return;
    }
    if (body.action !== 'seances') {
      const id = String(body.id || '');
      const pdf = await (body.action === 'facture_pdf' ? facturePdf : contratPdf)(emails, id);
      if (!pdf) { res.status(404).json({ ok: false, error: 'introuvable' }); return; }
      if (pdf.contenu.length > MAX_PDF) { res.status(413).json({ ok: false, error: 'trop_volumineux' }); return; }
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="' + pdf.nom.replace(/[^A-Za-z0-9_-]/g, '') + '.pdf"');
      res.status(200).send(pdf.contenu);
      return;
    }
    const fiches = await fichesDe(emails);
    if (fiches.length !== 1) {
      if (fiches.length > 1) console.warn('[academy-espace] plusieurs fiches coaching pour un élève');
      res.status(200).json(fiches.length ? { ok: true, found: false, doute: true } : { ok: true, found: false });
      return;
    }
    const auj = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
    res.status(200).json({ ok: true, found: true, seances: seancesPourEleve(fiches[0], auj) });
  } catch (e) {
    console.error('[academy-espace]', e && e.message);
    res.status(500).json({ ok: false, error: 'internal' });
  }
};
module.exports.__test = { seancesPourEleve };
