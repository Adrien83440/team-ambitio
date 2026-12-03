// ============================================================================
// api/whatsapp-send.js — RÉPONDRE DEPUIS LA BOÎTE PARTAGÉE
// ----------------------------------------------------------------------------
// POST /api/whatsapp-send
//   { numero, texte }                      → message libre
//   { numero, template, langue?, params? } → modèle approuvé
//   → 200 { ok, wamid, erreur }
//   → 409 { erreur: 'fenetre_fermee' }     → seul un modèle peut encore partir
//   { numero, texte, corrige: wamid }      → correction d'un texte parti à la
//                                            main (whatsapp-differe.js, 03/12/2026)
//
// CORRIGER UN MESSAGE
// -------------------
// L'API de Meta ne modifie ni ne supprime un message parti. La correction part
// donc en RÉPONSE CITÉE au message d'origine (« ✏️ Correction : … »). Refusée
// si l'original n'est pas un texte envoyé à la main depuis Team, a échoué, est
// déjà corrigé, ou date de plus de 20 min (15 à l'écran + le temps d'écrire et
// le délai d'annulation de 10 s). Traces : `corrigePar` / `corrigeA` sur
// l'original, `corrige` / `texteCorrige` sur la correction. Rien n'est effacé.
//
// Réservé aux rôles `sales` et `admin`, comme la boîte elle-même.
//
// LA FENÊTRE EST VÉRIFIÉE ICI, PAS SEULEMENT À L'ÉCRAN
// ----------------------------------------------------
// L'interface masque déjà le champ libre quand la fenêtre est fermée. Ça ne
// suffit pas : un onglet resté ouvert affiche un état vieux de trois heures, et
// rien n'empêche d'appeler cet endpoint directement. On relit donc
// `fenetreExpireA` en base avant tout envoi libre.
//
// Le refus est volontairement FERMANT : si la conversation n'existe pas, ou si
// la fenêtre a expiré, on refuse. Un envoi hors fenêtre serait de toute façon
// rejeté par Meta (erreur 131047) — autant refuser avec un message clair plutôt
// que de laisser l'équipe croire que le message est parti.
//
// LA PIÈCE JOINTE EST ARCHIVÉE AVANT DE PARTIR
// -------------------------------------------
// Meta ne rend pas relisible un média SORTANT : l'identifiant rendu par le
// téléversement ne sert qu'une fois, à l'envoi. Sans copie de notre côté, la
// bulle afficherait « 📎 devis.pdf » sans jamais pouvoir rouvrir le fichier —
// impossible de vérifier après coup LEQUEL est parti.
//
// On archive donc dans Firebase Storage avant l'envoi, exactement comme le
// webhook le fait pour les médias entrants. L'archivage ne bloque jamais un
// envoi : s'il échoue, le message part quand même, sans sa copie.
//
// LE DESTINATAIRE VIENT DU CORPS, ET C'EST ASSUMÉ
// Contrairement aux notifications automatiques, ici c'est un humain qui choisit
// à qui il écrit : c'est le principe même d'une messagerie. La restriction de
// rôle est la seule barrière, et elle suffit.
// ============================================================================

const { db } = require('./_firebaseAdmin');
const { verifyFirebaseAuth } = require('./_verifyFirebaseAuth');
const { envoyerTexte, envoyerModele, envoyerMedia, televerserMedia,
        normaliserNumero, archiverMedia, extensionDe, rattacherLead,
        MEDIAS } = require('./_whatsappClient');
const crypto = require('crypto');
const parseBody = require('./_parseBody');

/* Correction : 15 min à l'écran (whatsapp-differe.js), 20 min ici pour le
   temps d'écrire et le délai d'annulation. */
const CORRECTION_MAX_MS = 20 * 60 * 1000;
const PREFIXE_CORRECTION = '✏️ Correction : ';

/* ── LA TRACE SUR LE LEAD ──────────────────────────────────────────────────
   Le feed de Leads Live ne lit que `leads` : sans marqueur posé ici, savoir
   qu'un WhatsApp est parti imposerait d'ouvrir chaque fiche, ou de charger
   toutes les conversations dans le navigateur pour les croiser par numéro.
   Une écriture au moment de l'envoi coûte infiniment moins.

   Seuls les envois HUMAINS passent par ce fichier — les rappels automatiques
   et la notification coach ont leurs propres endpoints, et n'ont rien à
   marquer sur un lead : ils ne s'adressent pas à lui.

   Ne lance jamais : un message parti ne doit pas être signalé en échec parce
   que sa trace n'a pas pu s'écrire. */
async function marquerLead(numero, infos) {
  try {
    /* Le rattachement au lead a déjà été fait par majConversation à la
       création de la conversation : on le relit plutôt que de relancer une
       requête sur `telephone`. */
    const conv = await db.collection('whatsapp_conversations').doc(numero).get();
    let leadId = conv.exists ? (conv.data() || {}).leadId : null;

    /* Le rattachement n'a lieu qu'à la CRÉATION de la conversation : une
       conversation née avant que rattacherLead ne sache chercher sur
       `phoneNormalized` n'a pas de leadId, et n'en aura jamais. On retente
       ici, et on répare l'index au passage — sinon la boîte partagée
       continuerait d'afficher un numéro nu à la place du nom. */
    if (!leadId) {
      const lead = await rattacherLead(numero);
      if (!lead) return;
      leadId = lead.leadId;
      await db.collection('whatsapp_conversations').doc(numero)
        .set({ leadId: leadId, nomLead: lead.nom || null }, { merge: true })
        .catch((e) => console.warn('[whatsapp-send] réparation index:', e && e.message));
    }

    const ref = db.collection('leads').doc(String(leadId));
    const lead = await ref.get();
    const actuel = (lead.exists ? (lead.data() || {}) : {}).whatsappEnvoye || {};

    const trace = { at: Date.now(), modele: infos.modele || null, par: infos.par || null };
    /* Le tout premier envoi date la prise de contact : il ne s'écrase jamais,
       alors que `at` suit le dernier message parti. */
    if (!actuel.premierAt) trace.premierAt = trace.at;

    await ref.set({ whatsappEnvoye: trace }, { merge: true });
  } catch (e) {
    console.warn('[whatsapp-send] trace lead:', e && e.message);
  }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'method_not_allowed' }); return; }

  let auth = null;
  try {
    auth = await verifyFirebaseAuth(req);
  } catch (e) {
    res.status(401).json({ ok: false, erreur: 'unauthorized' });
    return;
  }
  const role = (auth && auth.role) || '';
  if (role !== 'sales' && role !== 'admin') {
    res.status(403).json({ ok: false, erreur: 'role_non_autorise' });
    return;
  }

  const body = parseBody(req) || {};
  const numero = normaliserNumero(body.numero);
  const texte = String(body.texte == null ? '' : body.texte).trim();
  const template = String(body.template || '').trim();
  const params = Array.isArray(body.params) ? body.params : [];
  const media64 = String(body.mediaBase64 || '');
  const mime = String(body.mime || '');

  if (!numero) { res.status(400).json({ ok: false, erreur: 'numero_invalide' }); return; }
  /* Une correction est un texte seul : jamais un fichier ni un modèle. */
  if (body.corrige && (template || media64)) {
    res.status(400).json({ ok: false, erreur: 'correction_refusee' }); return;
  }
  if (!texte && !template && !media64) {
    res.status(400).json({ ok: false, erreur: 'texte_media_ou_template_requis' });
    return;
  }

  const par = (auth && auth.email) || 'equipe';
  const contexte = { type: 'reponse', par: par, uid: (auth && auth.uid) || null };

  try {
    /* ── Modèle : autorisé à tout moment, c'est justement son rôle ── */
    if (template) {
      const envoi = await envoyerModele({
        to: numero, template: template,
        langue: body.langue || 'fr', params: params, contexte: contexte,
      });
      /* Écrit AVANT la réponse : Vercel tue la fonction dès qu'elle part, et
         une écriture non attendue serait perdue. */
      if (envoi.ok) await marquerLead(numero, { modele: template, par: par });
      res.status(200).json({ ok: envoi.ok, wamid: envoi.wamid, erreur: envoi.erreur });
      return;
    }

    /* ── Texte libre : la fenêtre décide ── */
    const snap = await db.collection('whatsapp_conversations').doc(numero).get();
    const c = snap.exists ? (snap.data() || {}) : {};
    const fin = Number(c.fenetreExpireA || 0);
    if (!fin || fin <= Date.now()) {
      res.status(409).json({
        ok: false,
        erreur: 'fenetre_fermee',
        detail: 'Le contact n\'a pas écrit depuis plus de 24 h. Seul un modèle approuvé peut encore partir.',
        fenetreExpireA: fin || null,
      });
      return;
    }

    /* ── Média : même fenêtre, deux temps (téléversement puis envoi) ── */
    if (media64) {
      if (!MEDIAS[mime]) {
        res.status(400).json({ ok: false, erreur: 'type_non_supporte',
          detail: 'Images JPEG/PNG/WebP et PDF uniquement.' });
        return;
      }
      let buf;
      try { buf = Buffer.from(media64, 'base64'); }
      catch (e) { res.status(400).json({ ok: false, erreur: 'fichier_illisible' }); return; }
      /* Vercel plafonne le corps d'une requête : au-delà, la fonction n'est
         même pas appelée. On refuse avant, avec un message compréhensible,
         plutôt que de laisser un échec réseau sans explication. */
      if (buf.length > 3500000) {
        res.status(400).json({ ok: false, erreur: 'fichier_trop_lourd',
          detail: 'Maximum 3,5 Mo. Au-delà, la requête n\'atteint même pas le serveur.' });
        return;
      }

      const up = await televerserMedia(buf, mime, body.nom || 'fichier');
      if (!up.ok) {
        res.status(200).json({ ok: false, erreur: up.erreur || 'televersement_echoue' });
        return;
      }

      /* La copie pour le fil. Nom aléatoire plutôt que le nom d'origine : deux
         « photo.jpg » envoyés à la même personne s'écraseraient l'un l'autre,
         et la première bulle pointerait alors sur le fichier de la seconde.
         Le wamid ferait un meilleur nom, mais il n'existe qu'après l'envoi —
         et l'envoi écrit déjà la bulle. */
      let mediaUrl = null;
      try {
        mediaUrl = await archiverMedia(
          buf,
          'whatsapp_media/' + numero + '/out-' + crypto.randomUUID() + '.' + extensionDe(mime),
          mime
        );
      } catch (e) {
        console.warn('[whatsapp-send] archivage sortant:', e && e.message);
      }

      const envoiM = await envoyerMedia({
        to: numero, mediaId: up.id, mime: mime,
        nom: body.nom || 'fichier', legende: texte, contexte: contexte,
        mediaUrl: mediaUrl,
      });
      if (envoiM.ok) await marquerLead(numero, { modele: null, par: par });
      res.status(200).json({ ok: envoiM.ok, wamid: envoiM.wamid, erreur: envoiM.erreur });
      return;
    }

    /* ── Correction d'un message parti (réponse citée) ── */
    const corrige = String(body.corrige || '').trim();
    if (corrige) {
      if (!texte) { res.status(400).json({ ok: false, erreur: 'texte_requis' }); return; }
      const refO = db.collection('whatsapp_conversations').doc(numero).collection('messages').doc(corrige);
      const so = await refO.get();
      if (!so.exists) { res.status(404).json({ ok: false, erreur: 'correction_introuvable' }); return; }
      const o = so.data() || {};
      const okOrigine = o.sens === 'out' && (o.contexte || {}).type === 'reponse'
        && !o.media && !o.modele && !o.corrigePar && o.statut !== 'failed' && o.statut !== 'echec';
      if (!okOrigine) { res.status(409).json({ ok: false, erreur: 'correction_refusee' }); return; }
      if (!o.at || Date.now() - Number(o.at) > CORRECTION_MAX_MS) {
        res.status(409).json({ ok: false, erreur: 'correction_trop_tard' }); return;
      }
      const envoiC = await envoyerTexte({ to: numero, texte: PREFIXE_CORRECTION + texte,
        repondreA: corrige, contexte: Object.assign({}, contexte, { corrige: corrige }) });
      if (envoiC.ok && envoiC.wamid) {
        const maintenant = Date.now();
        await Promise.all([
          refO.set({ corrigePar: envoiC.wamid, corrigeA: maintenant }, { merge: true }),
          db.collection('whatsapp_conversations').doc(numero).collection('messages').doc(envoiC.wamid)
            .set({ corrige: corrige, texteCorrige: texte }, { merge: true }),
        ]).catch((e) => console.warn('[whatsapp-send] trace correction:', e && e.message));
        await marquerLead(numero, { modele: null, par: par });
      }
      res.status(200).json({ ok: envoiC.ok, wamid: envoiC.wamid, erreur: envoiC.erreur });
      return;
    }

    const envoi = await envoyerTexte({ to: numero, texte: texte, contexte: contexte });
    if (envoi.ok) await marquerLead(numero, { modele: null, par: par });
    res.status(200).json({ ok: envoi.ok, wamid: envoi.wamid, erreur: envoi.erreur });
  } catch (e) {
    console.error('[whatsapp-send]', e && e.stack ? e.stack : e);
    res.status(500).json({ ok: false, erreur: 'server_error' });
  }
};
