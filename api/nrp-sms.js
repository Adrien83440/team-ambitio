// ============================================================================
// api/nrp-sms.js — SMS AUTOMATIQUES SUR LES « NRP » (05/12/2026, demande d'Adrien)
// ----------------------------------------------------------------------------
// 30 % des leads ne sont jamais joints au téléphone. Quand le setter note
// « pas de réponse », la fiche passe en NRP 1 → NRP 2 → NRP 3 → All NRP, et
// jusqu'ici rien ne partait vers le prospect. Ce module envoie :
//   · étape « nrp1 »  — 1er SMS dès que la fiche est en NRP 1 ou NRP 2 :
//     « j'ai essayé de vous appeler… choisissez un créneau ici : {lien} » ;
//   · étape « final » — dernier SMS (+ e-mail) dès NRP 3 ou All NRP.
// Un SMS par étape et par fiche, jamais deux le même passage.
//
// LIEN = CELUI DU SETTER ASSIGNÉ (décision d'Adrien, 05/12/2026) : lien court
// /r/{jeton} (api/relance-lien.js, `lienRdv: 'setter'` sur le lien) → type de
// RDV attribué au setter (`attributedSetterSlug`), sinon setter de repli de
// _config/relances. Le RDV compte en Setting, commission au setter qui a fait
// les appels. Sans lien setter possible : rien ne part (motif noté).
//
// PAS D'ENVOI VERS LES ANCIENS NRP : les fiches ne portent pas la date de
// passage en NRP. À l'activation (et au passage en production), le module
// PHOTOGRAPHIE les fiches déjà en NRP (`nrp_sms/{leadId}.base` = étape vue) :
// elles ne reçoivent rien tant qu'elles restent à cette étape. Seul un
// passage en NRP survenu APRÈS déclenche un SMS. En plus, une fiche entrée
// (ou revenue par opt-in) il y a plus de `maxAgeJours` est ignorée.
//
// GARDE-FOUS : plage et jours de _config/relances (9 h – 19 h Paris, ni
// dimanche ni férié), exclusions du module Relances (client, faux numéro,
// disqualifié, pas intéressé, STOP SMS, contact bloqué, exclu définitif, RDV
// à venir, séquence de relance en cours), détecteur de prix, plafond par jour.
// Un rappel programmé par le setter N'EMPÊCHE PAS le SMS (c'est le cas normal
// après un NRP), un opt-in récent non plus.
//
// RÉGLAGES `_config/nrp_sms` (Admin SDK seul) : actif (FAUX par défaut),
// modeTest (VRAI par défaut : seul le téléphone de test de _config/relances
// reçoit ; les autres fiches sont notées « à blanc »), plafondJour, maxAgeJours,
// etapes.{nrp1,final}.{actif,texte}, etapes.final.{email,objet,texteEmail}.
// Production = « PRODUCTION » tapé. Page : admin-relances.html, onglet 📞.
//
// DONNÉES (Admin SDK seul, aucune règle Firestore) :
//   nrp_sms/{leadId}             { base, baseAt, envois:{nrp1,final}, aBlanc,
//                                  essais, dernierEnvoiA, dernierMotif }
//   nrp_sms_compteurs/{AAAA-MM-JJ} { envois }
// Sur la fiche : AJOUTS seulement (communications[] `source: 'nrp_sms'`,
// timeline_history[]).
//
// APPELS
//   GET  Bearer <CRON_SECRET>            → passage (cron */10)
//   GET  ?action=etat     (admin)        → réglages, compteurs, derniers envois
//   POST {action:'simuler'}  (admin)     → ce que ferait le passage, rien d'envoyé
//   POST {action:'config', patch, confirmation?} (admin)
//   POST {action:'test', etape}  (admin) → envoie l'étape aux coordonnées de test
// ============================================================================

const { db, admin } = require('./_firebaseAdmin');
const { requireAdmin } = require('./_verifyFirebaseAuth');
const parseBody = require('./_parseBody');
const { phoneNormalized } = require('./_leadLookup');
const R = require('./_relances');

const Core = R.Core;
const FV = admin.firestore.FieldValue;
const JOUR_MS = 86400000;
const MAX_PAR_PASSAGE = 25;
const RESERVATION_MS = 10 * 60000;
const ESSAIS_MAX = 3;

/* Étape de la fiche → étape d'envoi. */
const ETAPE_DE = { nrp1: 'nrp1', nrp2: 'nrp1', nrp3: 'final', all_nrp: 'final' };
const STAGES = Object.keys(ETAPE_DE);

const DEFAUTS = {
  actif: false,
  modeTest: true,
  plafondJour: 60,
  maxAgeJours: 60,
  etapes: {
    nrp1: {
      actif: true,
      texte: 'Bonjour {{prenom}}, c\'est {{setter}}, de l\'équipe d\'Adrien et Emily. J\'ai essayé de vous appeler suite à votre questionnaire, sans réussir à vous joindre. Si c\'est plus simple pour vous, choisissez directement un créneau ici : {{lien_rdv}}',
    },
    final: {
      actif: true,
      texte: 'Bonjour {{prenom}}, {{setter}} à nouveau. Je n\'arrive pas à vous joindre et je ne veux pas insister. Votre appel offert avec un expert reste possible : choisissez simplement un créneau ici : {{lien_rdv}}',
      email: true,
      objet: 'Votre appel offert, {{prenom}}',
      texteEmail: 'Bonjour {{prenom}},\n\nJ\'ai essayé de vous joindre plusieurs fois par téléphone suite à votre questionnaire, sans succès.\n\nJe ne vais pas insister. Si vous souhaitez faire le point sur votre entreprise avec un expert (30 minutes, offert), choisissez le créneau qui vous arrange ici :\n{{lien_rdv}}\n\nBelle journée,\n{{setter}}\nL\'équipe d\'Adrien et Emily',
    },
  },
};

const CHAMPS = ['nom', 'prenom', 'fullName', 'telephone', 'email', 'stage', 'status', 'isClient', 'clientSince',
  'assignedTo', 'createdAt', 'importedCreatedAt', 'dateWebinaire', 'lastOptinAt', 'smsOptedOut', 'smsOptOut',
  '_merged', 'followUps'];

/* ── Réglages ──────────────────────────────────────────────────────────── */
async function config() {
  const s = await db.collection('_config').doc('nrp_sms').get();
  const d = s.exists ? (s.data() || {}) : {};
  const etapes = {};
  ['nrp1', 'final'].forEach(function (k) {
    etapes[k] = Object.assign({}, DEFAUTS.etapes[k], (d.etapes && d.etapes[k]) || {});
  });
  return Object.assign({}, DEFAUTS, d, { etapes: etapes });
}

function checkCron(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const h = req.headers.authorization || '';
  const bearer = h.startsWith('Bearer ') ? h.slice(7).trim() : null;
  return bearer === secret || req.headers['x-api-key'] === secret;
}

function estBloque(l, blocs) {
  const n = phoneNormalized(l.telephone);
  if (n && blocs['phone:' + n.replace(/\//g, '_')]) return true;
  const e = String(l.email || '').trim().toLowerCase();
  return !!(e && blocs['email:' + e.replace(/\//g, '_')]);
}

/* Motif d'exclusion, ou null. Règles du module Relances, sauf « rappel
   programmé » et « opt-in récent », normaux après un NRP. */
function motifExclusion(l, ctx, now) {
  if (estBloque(l, ctx.blocs)) return 'bloque';
  const m = Core.exclusion(l, { exclus: ctx.exclus, rdvAVenir: ctx.rdvAVenir, enSequence: ctx.enSequence, now: now, optinRecentJours: 0 });
  if (m && m !== 'rappel_prevu' && m !== 'optin_recent' && m !== 'sans_coordonnees') return m;
  if (!Core.telephoneE164(l.telephone)) return 'sans_telephone';
  return null;
}

function cle(k, v) { const o = {}; o[k] = v; return o; }
function premierMot(s) { return String(s || '').trim().split(/\s+/)[0] || ''; }

function texteVersHtml(t) {
  const esc = String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#1f2937">'
    + esc.replace(/(https:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br>') + '</div>';
}

async function envoyerEmail(objet, texte, email, compte) {
  if (!email || !/@/.test(email)) return { ok: false, erreur: 'email_invalide' };
  if (Core.contientPrix(objet + ' ' + texte)) return { ok: false, erreur: 'texte_contient_un_prix' };
  try {
    const { sendEmailFromAccount } = require('./_gmailSend');
    const r = await sendEmailFromAccount({ accountKey: compte || 'strategie', to: email, subject: objet,
      bodyHtml: texteVersHtml(texte), bodyText: texte });
    if (!r || !r.ok) return { ok: false, erreur: (r && r.error) || 'echec_gmail' };
    return { ok: true, id: r.messageId || null };
  } catch (err) {
    return { ok: false, erreur: (err && err.message) || 'echec_gmail' };
  }
}

/* Lien court du setter : le setter est relu AU CLIC (réattribution prise en
   compte), le type de RDV est celui du setter, jamais le lien public. */
async function lienSetter(leadId, test) {
  const t = await R.creerLien({ type: 'rdv', leadId: leadId, test: !!test, lienRdv: 'setter', source: 'nrp_sms' });
  return R.urlLien(t);
}

/* ── Photographie des fiches déjà en NRP ───────────────────────────────── */
async function photographier(cfg) {
  const snap = await db.collection('leads').where('stage', 'in', STAGES).select('stage').get();
  const now = Date.now();
  let batch = db.batch(), n = 0, total = 0;
  for (const d of snap.docs) {
    batch.set(db.collection('nrp_sms').doc(d.id), { base: (d.data() || {}).stage || null, baseAt: now }, { merge: true });
    n++; total++;
    if (n >= 400) { await batch.commit(); batch = db.batch(); n = 0; }
  }
  if (n) await batch.commit();
  await db.collection('_config').doc('nrp_sms').set({ baselineAt: now, baselineNb: total }, { merge: true });
  return total;
}

/* ── Un passage ────────────────────────────────────────────────────────── */
async function passage(opts) {
  const dry = !!(opts && opts.dry);
  const cfg = await config();
  const relCfg = await R.config();
  const now = Date.now();
  const res = { ok: true, actif: cfg.actif === true, modeTest: cfg.modeTest !== false, ouvert: Core.ouvert(now, relCfg),
    envoyes: [], aBlanc: [], ecartes: {}, examines: 0 };

  if (!cfg.actif && !dry) { res.saute = 'inactif'; return res; }
  if (!cfg.baselineAt) {
    if (dry) { res.saute = 'photographie_a_faire'; return res; }
    res.photographies = await photographier(cfg);
    res.saute = 'photographie_faite';
    return res;
  }
  if (!res.ouvert && !dry) { res.saute = 'hors_plage'; return res; }

  const jour = Core.aujourdhui(now);
  const cRef = db.collection('nrp_sms_compteurs').doc(jour);
  const cSnap = await cRef.get();
  let envoisJour = cSnap.exists ? (+(cSnap.data() || {}).envois || 0) : 0;
  const plafond = Math.max(1, +cfg.plafondJour || DEFAUTS.plafondJour);
  const testTel = Core.telephoneE164(relCfg.testTelephone);

  const [snap, ctx, types, liste] = await Promise.all([
    (function () { const q = db.collection('leads').where('stage', 'in', STAGES); return q.select.apply(q, CHAMPS).get(); })(),
    R.contexteExclusions(),
    R.typesRdv(),
    R.membres(),
  ]);
  const ageMax = Math.max(1, +cfg.maxAgeJours || DEFAUTS.maxAgeJours) * JOUR_MS;

  function ecarter(motif) { res.ecartes[motif] = (res.ecartes[motif] || 0) + 1; }

  /* 1. Filtre sans lecture supplémentaire. */
  const candidats = [];
  snap.forEach(function (d) {
    const l = Object.assign({ id: d.id }, d.data() || {});
    res.examines++;
    const etape = ETAPE_DE[l.stage];
    if (!etape || !cfg.etapes[etape] || cfg.etapes[etape].actif === false) { ecarter('etape_desactivee'); return; }
    const recent = Math.max(Core.dateEntree(l), Core.msDe(l.lastOptinAt));
    if (!recent || recent < now - ageMax) { ecarter('trop_ancien'); return; }
    const m = motifExclusion(l, ctx, now);
    if (m) { ecarter(m); return; }
    candidats.push({ l: l, etape: etape });
  });

  /* 2. État d'envoi de chaque candidat. */
  const refs = candidats.map(function (c) { return db.collection('nrp_sms').doc(c.l.id); });
  const etats = {};
  for (let i = 0; i < refs.length; i += 300) {
    const part = refs.slice(i, i + 300);
    if (!part.length) continue;
    const docs = await db.getAll.apply(db, part);
    docs.forEach(function (s) { etats[s.id] = s.exists ? (s.data() || {}) : null; });
  }

  const aTraiter = [];
  candidats.forEach(function (c) {
    const e = etats[c.l.id];
    if (e && e.base === c.l.stage) { ecarter('deja_en_nrp_a_l_activation'); return; }
    const envois = (e && e.envois) || {};
    if (envois.final) { ecarter('deja_fait'); return; }
    const deja = envois[c.etape];
    if (deja && (deja.etat === 'envoye' || (deja.etat === 'reserve' && now - (+deja.at || 0) < RESERVATION_MS))) { ecarter('deja_fait'); return; }
    if (e && (+e.essais || 0) >= ESSAIS_MAX) { ecarter('echecs_repetes'); return; }
    const choix = R.typePourSetter(types, c.l.assignedTo, relCfg.setterRepli);
    const m = choix ? R.membre(liste, choix.setter) : null;
    if (!choix || !m) { ecarter('sans_lien_setter'); return; }
    aTraiter.push({ l: c.l, etape: c.etape, setter: premierMot(m.nom), setterSlug: choix.setter, etat: e });
  });
  res.dus = aTraiter.length;

  for (let i = 0; i < aTraiter.length && i < MAX_PAR_PASSAGE; i++) {
    const a = aTraiter[i];
    const tel = Core.telephoneE164(a.l.telephone);
    const estTest = res.modeTest && !(testTel && tel === testTel);
    const ligne = { leadId: a.l.id, nom: a.l.nom || '', etape: a.etape, setter: a.setter };
    if (dry) { (estTest ? res.aBlanc : res.envoyes).push(ligne); continue; }
    if (envoisJour >= plafond) { res.plafondAtteint = true; break; }

    const ref = db.collection('nrp_sms').doc(a.l.id);
    if (estTest) {
      await ref.set({ aBlanc: cle(a.etape, now), dernierMotif: 'mode_test' }, { merge: true });
      res.aBlanc.push(ligne);
      continue;
    }
    /* Réservation : deux passages simultanés n'envoient jamais deux fois. */
    const pris = await db.runTransaction(async function (tx) {
      const s = await tx.get(ref);
      const d = s.exists ? (s.data() || {}) : {};
      const ev = (d.envois || {})[a.etape];
      if (ev && (ev.etat === 'envoye' || (ev.etat === 'reserve' && now - (+ev.at || 0) < RESERVATION_MS))) return false;
      tx.set(ref, { envois: cle(a.etape, { etat: 'reserve', at: now }) }, { merge: true });
      return true;
    });
    if (!pris) { ecarter('deja_fait'); continue; }

    const r = await envoyerEtape(a.l, a.etape, a.setter, cfg, relCfg, false);
    if (r.sms.ok) {
      envoisJour++;
      await ref.set({
        envois: cle(a.etape, { etat: 'envoye', at: Date.now(), sid: r.sms.id || null, setter: a.setterSlug,
          email: r.email ? (r.email.ok ? 'envoye' : r.email.erreur) : null, lien: r.lien }),
        dernierEnvoiA: Date.now(), dernierMotif: null, nom: a.l.nom || '',
      }, { merge: true });
      await tracer(a.l.id, a.etape, r);
      res.envoyes.push(ligne);
    } else {
      await ref.set({ envois: cle(a.etape, FV.delete()), essais: FV.increment(1), dernierMotif: r.sms.erreur || 'echec' }, { merge: true });
      ligne.erreur = r.sms.erreur;
      (res.echecs = res.echecs || []).push(ligne);
    }
  }
  if (!dry && res.envoyes.length) await cRef.set({ envois: FV.increment(res.envoyes.length) }, { merge: true });
  return res;
}

/* Envoie une étape (SMS, + e-mail pour la dernière). */
async function envoyerEtape(lead, etape, setterNom, cfg, relCfg, test, vers) {
  const e = cfg.etapes[etape];
  const lien = await lienSetter(lead.id || null, test);
  const v = { prenom: Core.prenom(lead), setter: setterNom, lien_rdv: lien };
  const texte = Core.remplir(e.texte, v);
  const out = { lien: lien, texte: texte };
  out.sms = await R.envoyerSms(texte, (vers && vers.tel) || Core.telephoneE164(lead.telephone), { source: 'nrp_sms' });
  if (etape === 'final' && e.email !== false && out.sms.ok) {
    const email = (vers && vers.email) || lead.email;
    if (email) out.email = await envoyerEmail(Core.remplir(e.objet, v), Core.remplir(e.texteEmail, v), email, relCfg.emailCompte);
  }
  return out;
}

async function tracer(leadId, etape, r) {
  const iso = new Date().toISOString();
  const comms = [{
    type: 'sms', direction: 'outbound', content: String(r.texte || '').slice(0, 2000), source: 'nrp_sms', auto: true,
    date: iso, createdAt: iso, providerMessageSid: r.sms.id || null, ownerName: 'SMS NRP auto',
  }];
  if (r.email && r.email.ok) {
    comms.push({ type: 'email', direction: 'outbound', content: 'E-mail « dernier essai » (NRP)', source: 'nrp_sms', auto: true,
      date: iso, createdAt: iso, ownerName: 'SMS NRP auto' });
  }
  try {
    await db.collection('leads').doc(leadId).update({
      communications: FV.arrayUnion.apply(FV, comms),
      timeline_history: FV.arrayUnion({
        text: '📞 SMS automatique après NRP — ' + (etape === 'final' ? 'dernier essai' + (r.email && r.email.ok ? ' (+ e-mail)' : '') : '1er SMS')
          + ' avec le lien de réservation du setter',
        date: R.dateFr(), color: '#a78bfa',
      }),
    });
  } catch (e) {
    console.warn('[nrp-sms] trace lead', leadId, e && e.message);
  }
}

/* ── Page admin ────────────────────────────────────────────────────────── */
async function etat() {
  const cfg = await config();
  const relCfg = await R.config();
  const jour = Core.aujourdhui();
  const [c, derniers] = await Promise.all([
    db.collection('nrp_sms_compteurs').doc(jour).get(),
    db.collection('nrp_sms').orderBy('dernierEnvoiA', 'desc').limit(40).get().catch(function () { return null; }),
  ]);
  const liste = [];
  if (derniers) derniers.forEach(function (d) {
    const x = d.data() || {};
    const ev = x.envois || {};
    liste.push({ leadId: d.id, nom: x.nom || '', nrp1: ev.nrp1 ? ev.nrp1.at : null, final: ev.final ? ev.final.at : null,
      email: ev.final ? ev.final.email : null, at: x.dernierEnvoiA || null });
  });
  return { ok: true, config: cfg, defauts: DEFAUTS, envoisAujourdhui: c.exists ? (+(c.data() || {}).envois || 0) : 0,
    testTelephone: relCfg.testTelephone || '', testEmail: relCfg.testEmail || '', plage: { debut: relCfg.heureDebut, fin: relCfg.heureFin },
    derniers: liste };
}

async function majConfig(b, auth) {
  const p = (b && b.patch) || {};
  const cfg = await config();
  const patch = {};
  if (typeof p.actif === 'boolean') {
    patch.actif = p.actif;
    if (p.actif && !cfg.actif) patch.baselineAt = FV.delete(); /* nouvelle photographie */
  }
  if (typeof p.modeTest === 'boolean') {
    if (p.modeTest === false && cfg.modeTest !== false) {
      if (b.confirmation !== 'PRODUCTION') return { ok: false, code: 400, error: 'Tape PRODUCTION pour confirmer.' };
      patch.productionA = Date.now();
      patch.productionPar = auth.email || auth.uid || null;
      patch.baselineAt = FV.delete(); /* les fiches vues à blanc ne reçoivent rien après coup */
    }
    patch.modeTest = p.modeTest;
  }
  if (p.plafondJour != null && isFinite(+p.plafondJour) && +p.plafondJour >= 1) patch.plafondJour = Math.min(500, Math.round(+p.plafondJour));
  if (p.maxAgeJours != null && isFinite(+p.maxAgeJours) && +p.maxAgeJours >= 1) patch.maxAgeJours = Math.min(365, Math.round(+p.maxAgeJours));
  if (p.etapes && typeof p.etapes === 'object') {
    const erreurs = [];
    const et = {};
    ['nrp1', 'final'].forEach(function (k) {
      const x = p.etapes[k];
      if (!x || typeof x !== 'object') return;
      const o = {};
      if (typeof x.actif === 'boolean') o.actif = x.actif;
      ['texte', 'objet', 'texteEmail'].forEach(function (f) {
        if (typeof x[f] !== 'string') return;
        const t = x[f].trim();
        if (!t) return;
        if (Core.contientPrix(t)) erreurs.push('Le texte ' + f + ' (' + k + ') contient un prix.');
        if (f !== 'objet' && f !== 'texteEmail' && t.indexOf('{{lien_rdv}}') < 0) erreurs.push('Le SMS ' + k + ' doit contenir {{lien_rdv}}.');
        o[f] = t.slice(0, 2000);
      });
      if (k === 'final' && typeof x.email === 'boolean') o.email = x.email;
      et[k] = Object.assign({}, cfg.etapes[k], o);
    });
    if (erreurs.length) return { ok: false, code: 400, error: erreurs.join(' ') };
    if (Object.keys(et).length) patch.etapes = Object.assign({}, cfg.etapes, et);
  }
  patch.majA = Date.now();
  patch.majPar = auth.email || auth.uid || null;
  await db.collection('_config').doc('nrp_sms').set(patch, { merge: true });
  await db.collection('audit_log').add({ type: 'nrp_sms_config', par: patch.majPar, at: FV.serverTimestamp(),
    changes: Object.keys(patch).filter(function (k) { return k !== 'majA' && k !== 'majPar'; }) }).catch(function () {});
  return { ok: true };
}

async function test(b, auth) {
  const etape = b && b.etape === 'final' ? 'final' : 'nrp1';
  const cfg = await config();
  const relCfg = await R.config();
  const tel = Core.telephoneE164(relCfg.testTelephone);
  if (!tel) return { ok: false, code: 400, error: 'Renseigne ton portable de test dans Relances → Réglages.' };
  const lead = { id: null, prenom: 'Julie', nom: 'Julie Test', telephone: tel, email: relCfg.testEmail || '' };
  const r = await envoyerEtape(lead, etape, premierMot(auth.name || auth.email || 'Anthony'), cfg, relCfg, true,
    { tel: tel, email: relCfg.testEmail || '' });
  return { ok: r.sms.ok, error: r.sms.ok ? null : r.sms.erreur, texte: r.texte, email: r.email || null };
}

module.exports = async (req, res) => {
  try {
    if (req.method === 'GET' && checkCron(req)) {
      const r = await passage({ dry: false });
      res.status(200).json(r);
      return;
    }
    const auth = await requireAdmin(req, res);
    if (!auth) return;
    if (req.method === 'GET') { res.status(200).json(await etat()); return; }
    if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'Méthode non autorisée' }); return; }
    const b = parseBody(req) || {};
    let r;
    if (b.action === 'simuler') r = await passage({ dry: true });
    else if (b.action === 'config') r = await majConfig(b, auth);
    else if (b.action === 'test') r = await test(b, auth);
    else r = { ok: false, code: 400, error: 'Action inconnue' };
    res.status(r.code || 200).json(r);
  } catch (e) {
    console.error('[nrp-sms]', e && e.stack || e);
    res.status(500).json({ ok: false, error: (e && e.message) || 'Erreur serveur' });
  }
};

module.exports._test = { ETAPE_DE, DEFAUTS, motifExclusion, config };
