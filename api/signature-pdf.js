// ============================================================================
// api/signature-pdf.js — TÉLÉCHARGER LE PDF D'UN CONTRAT SIGNÉ (équipe)
// ----------------------------------------------------------------------------
// GET /api/signature-pdf?id=<requestId>      + Bearer (jeton Firebase)
//   → 200 application/pdf (le fichier, en binaire)
//   → 401 / 403 / 404 / 409 / 413 { error }
//
// POURQUOI CET ENDPOINT
// ---------------------
// Le bouton « 📥 PDF » de sales-signatures.html relisait le contrat dans
// Firestore depuis le navigateur, puis le collait dans un lien « data: » de
// plusieurs millions de caractères. Deux fragilités : une lecture refusée ou
// en panne ne disait rien (aucun message, la page « moulinait »), et un lien
// « data: » de cette taille n'est pas téléchargé par tous les navigateurs
// (Safari, iPhone). Ici le serveur recolle le PDF et le renvoie comme un vrai
// fichier : le navigateur le reçoit en binaire et l'enregistre normalement.
//
// DROITS — miroir exact de sigAudienceOk() dans firestore.rules :
//   · admin                 → tous les contrats ;
//   · sales / CSM           → seulement audience « equipe » ;
//   · un contrat « admin » (contrat interne : setter, closer, coach) n'est
//     servi QU'À un admin.
// LECTURE SEULE : rien n'est écrit, le journal de preuve n'est pas touché.
// ============================================================================

const { db } = require('./_firebaseAdmin');
const { requireAuth } = require('./_verifyFirebaseAuth');

/* Vercel refuse une réponse de plus de ~4,5 Mo : au-delà de 4 Mo on le dit
   proprement, et la page retombe sur sa lecture directe. */
const MAX_BYTES = 4 * 1024 * 1024;

function safeFilename(s) {
  return String(s || 'contrat')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9 _-]/g, '')
    .trim().replace(/\s+/g, '_')
    .slice(0, 80) || 'contrat';
}

/* Même lecture que signature-completed.js : en clair sur la demande, sinon
   en morceaux recollés par leur index. */
async function lirePdfSigne(reqRef, R) {
  if (R.signedPdfBase64) return String(R.signedPdfBase64);
  const snap = await reqRef.collection('signed_pdf').orderBy('chunk').get();
  if (snap.empty) return '';
  let b64 = '';
  snap.forEach((d) => { b64 += (d.data() || {}).data || ''; });
  return b64;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'GET') { res.status(405).json({ error: 'Méthode non autorisée.' }); return; }

  const auth = await requireAuth(req, res);
  if (!auth) return;

  const role = auth.role;
  const estAdmin = role === 'admin';
  if (!estAdmin && role !== 'sales' && role !== 'csm') {
    res.status(403).json({ error: 'Accès réservé à l\'équipe.' });
    return;
  }

  const id = String((req.query && req.query.id) || '').trim();
  if (!id || id.indexOf('/') >= 0) { res.status(400).json({ error: 'Identifiant du contrat manquant.' }); return; }

  try {
    const reqRef = db.collection('signature_requests').doc(id);
    const snap = await reqRef.get();
    if (!snap.exists) { res.status(404).json({ error: 'Contrat introuvable.' }); return; }
    const R = snap.data() || {};

    if (!estAdmin && R.audience !== 'equipe') {
      res.status(403).json({ error: 'Ce contrat est réservé aux administrateurs.' });
      return;
    }

    const signe = R.status === 'signed' || (R.status === 'cancelled' && R.cancelledAfterSigning === true);
    if (!signe) { res.status(409).json({ error: 'Ce contrat n\'est pas encore signé.' }); return; }

    const b64 = (await lirePdfSigne(reqRef, R)).replace(/^data:application\/pdf;base64,/, '');
    if (!b64) {
      console.error('[signature-pdf] PDF signé introuvable', id);
      res.status(404).json({ error: 'Le PDF signé est introuvable sur ce contrat.' });
      return;
    }

    const buf = Buffer.from(b64, 'base64');
    if (buf.length > MAX_BYTES) {
      res.status(413).json({ error: 'PDF trop volumineux pour ce chemin.', bytes: buf.length });
      return;
    }

    const fichier = safeFilename((R.templateName || 'Contrat') + ' - ' + (R.clientName || '')) + '_signe.pdf';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="' + fichier + '"');
    res.setHeader('Content-Length', buf.length);
    res.status(200).send(buf);
  } catch (e) {
    console.error('[signature-pdf]', e && e.stack ? e.stack : e);
    res.status(500).json({ error: 'Erreur serveur pendant la lecture du contrat.' });
  }
};
