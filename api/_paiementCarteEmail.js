// ============================================================================
// api/_paiementCarteEmail.js — PRÉVENIR L'ÉLÈVE D'UN PRÉLÈVEMENT REFUSÉ
// (23/12/2026, texte validé par Adrien ; exclu du routing)
// ----------------------------------------------------------------------------
// Réglage _config/paiement_carte.emailEleve (faux par défaut), sous `actif`.
// En mode test, seules les adresses de test reçoivent l'e-mail.
//
//   - UN e-mail par échéance refusée, jamais deux. Deux refus en attente chez le
//     même élève : un seul e-mail pour les deux.
//   - Seulement les prélèvements datés de l'allumage ou après (`emailDepuis`, reposé
//     à chaque allumage) : un ancien refus ne déclenche rien.
//   - Seulement si l'élève trouvera le bouton : l'Academy le confirme pour CE
//     compte, puis Team relit ce que ses adresses lui montrent. Donc jamais pour
//     « Ne pas ouvrir », « À décider », une contestation ou un client de l'EI.
//   - Nouvel essai programmé : on attend. Il échoue, l'e-mail part.
//   - 9 h – 19 h à Paris, ni dimanche ni jour férié. Aucun montant, aucuns frais.
//
// paiements_carte/{id}.email : { etat, le, essais }. etat :
//   envoi     réservé avant l'appel à Gmail. S'il reste là, on ne sait pas si
//             l'e-mail est parti : jamais renvoyé, « à vérifier » dans le suivi.
//   echec     Gmail a refusé : retenté aux passages suivants, 3 fois au plus.
//   envoye    parti.
// ============================================================================
'use strict';

const { admin, db } = require('./_firebaseAdmin');
const C = require('./_paiementCarte');
const F = require('./_espaceFinances');
const Acces = require('./_accesPaiement');
const Fermeture = require('./_paiementCarteFermeture');
const Core = require('../demarrage-core.js');
const { jourOuvre, prenom } = require('../relances-core.js');

const ACADEMY_URL = (process.env.ACADEMY_BRIDGE_URL || 'https://academy.adrienemily.com').replace(/\/$/, '');
const SITE = 'https://academy.adrienemily.com';
const CONTACT = 'contact@adrienemily.com';
const ESSAIS = 3;
const BUDGET_MS = 20000;

function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

/* PURE. */
function composer(o) {
  const bonjour = 'Bonjour' + (o.prenom ? ' ' + o.prenom : '') + ',';
  const corps = 'Votre dernier prélèvement n’a pas abouti. Vous pouvez régulariser en quelques minutes depuis votre espace, rubrique « Mes factures et paiements ».';
  const lien = SITE + (o.page || '/parcours#paiements');
  const signature = 'L’équipe Adrien & Emily';
  const p = '<p style="margin:0 0 18px;font-size:16px;line-height:1.6;color:#16203F">';
  return {
    objet: 'Votre dernier prélèvement n’est pas passé',
    texte: [bonjour, corps, 'Ouvrir mon espace : ' + lien, 'Une question ? Écrivez-nous à ' + CONTACT + '.', signature].join('\n\n'),
    html: '<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>'
      + '<body style="margin:0;background:#EFF2F9;font-family:Inter,Helvetica,Arial,sans-serif">'
      + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EFF2F9"><tr><td align="center" style="padding:28px 14px">'
      + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#FFFFFF;border-radius:16px">'
      + '<tr><td style="background:#0B1230;border-radius:16px 16px 0 0;padding:20px 28px;color:#FFFFFF;font-size:17px;font-weight:600">Adrien &amp; Emily</td></tr>'
      + '<tr><td style="padding:28px 28px 12px">' + p + esc(bonjour) + '</p>' + p + esc(corps) + '</p>'
      + '<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 26px"><tr><td style="background:#1F49D6;border-radius:10px">'
      + '<a href="' + lien + '" style="display:inline-block;padding:14px 24px;color:#FFFFFF;font-size:16px;font-weight:600;text-decoration:none">Ouvrir mon espace</a></td></tr></table>'
      + p + 'Une question ? Écrivez-nous à <a href="mailto:' + CONTACT + '" style="color:#1F49D6">' + CONTACT + '</a>.</p>'
      + p + esc(signature) + '</p></td></tr></table></td></tr></table></body></html>',
  };
}

async function demanderAcademy(email, autres) {
  const r = await fetch(ACADEMY_URL + '/api/bridge/page-paiements', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-bridge-key': process.env.ACADEMY_BRIDGE_KEY || '' },
    body: JSON.stringify({ email: email, autres: autres || [] }), signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(function () { return null; });
  if (!r.ok || !j || j.ok !== true) throw new Error('Academy ' + r.status);
  return j;
}

/* Le compte où CET élève peut régler l'une de ces échéances, ou null. */
async function destinataire(leadId, L, ids) {
  for (const email of Acces.emailsAcademy(L, await Acces.contratsDu(leadId, L))) {
    const compte = await demanderAcademy(email);
    if (!compte.page) continue;
    const vu = await F.lignesCarte(compte.adresses);
    if (!vu.lignes.some(function (l) { return l.carte.etat === 'a_payer'; })) continue;
    const lignes = vu.lignes.filter(function (l) { return l._gc && C.REFUSES.indexOf(l._gc.status) >= 0 && ids.indexOf(C.idDe(l._gc.id)) >= 0; });
    if (!lignes.length) continue;
    if (!(await demanderAcademy(email, F.autresAdresses(vu.dossier, compte.adresses))).page) continue;
    return { email: email, page: compte.page, prelevements: lignes.map(function (l) { return l._gc; }), dossier: vu.dossier };
  }
  return null;
}

function aEcrire(d) { return !d.paye && (!d.email || (d.email.etat === 'echec' && d.email.essais < ESSAIS)); }

/* Prend toutes ces échéances d'un coup, ou aucune : un autre passage est déjà dessus. */
function reserver(cible, lead) {
  const refs = cible.prelevements.map(function (p) { return db.collection('paiements_carte').doc(C.idDe(p.id)); });
  return db.runTransaction(async function (t) {
    const docs = [];
    for (const r of refs) { const s = await t.get(r); docs.push(s.exists ? (s.data() || {}) : {}); }
    if (!docs.every(aEcrire)) return null;
    const essais = Math.max.apply(null, docs.map(function (d) { return (d.email && d.email.essais) || 0; })) + 1;
    cible.prelevements.forEach(function (p, k) {
      t.set(refs[k], Object.assign(Fermeture.identite(p, C.paiementDe(p, cible.dossier.paiements), docs[k], lead, cible.dossier), {
        email: { etat: 'envoi', le: Date.now(), essais: essais },
      }), { merge: true });
    });
    return { refs: refs, essais: essais };
  });
}

async function ecrire(leadId, ids, o, bilan) {
  const s = await db.collection('leads').doc(leadId).get();
  const L = s.exists ? (s.data() || {}) : null;
  if (!L || L._merged === true) return;
  const cible = await destinataire(leadId, L, ids);
  if (!cible) return;
  const pris = await reserver(cible, { id: leadId, data: L });
  if (!pris) return;
  const m = composer({ prenom: prenom(L), page: cible.page });
  const quand = 'le prélèvement du ' + Core.fr(cible.prelevements[0].charge_date);
  try {
    /* Ici : inutile tant que l'e-mail est éteint. */
    await require('./_billing-gmail').sendGmailWithAttachment({ tokenAccount: 'contact', fromName: 'Adrien & Emily', to: [cible.email], subject: m.objet, bodyText: m.texte, bodyHtml: m.html });
  } catch (e) {
    bilan.erreurs++;
    /* Sans réponse, ou erreur interne de Gmail : il est peut-être parti. */
    const nonParti = !!e.status && !/^Gmail send failed \(5/.test(String(e.message));
    console.warn('[paiement-carte] e-mail', leadId, nonParti ? 'refusé' : 'incertain', e.status || '');
    if (nonParti) for (const r of pris.refs) await r.set({ email: { etat: 'echec' } }, { merge: true });
    if (!nonParti || pris.essais >= ESSAIS) {
      await o.alerter(pris.refs[0].id, 'email', nonParti ? 'l\'e-mail qui le prévient pour ' + quand + ' n\'a pas pu partir. Écris-lui toi-même.'
        : 'l\'e-mail qui le prévient pour ' + quand + ' est peut-être parti, sans certitude. Regarde les messages envoyés de ' + CONTACT + '.');
    }
    return;
  }
  bilan.envoyes++;
  for (const r of pris.refs) {
    await r.set({ email: { etat: 'envoye', le: Date.now() }, historique: admin.firestore.FieldValue.arrayUnion({ le: new Date().toISOString(), quoi: 'email_envoye' }) }, { merge: true });
  }
}

/* Appelé toutes les 10 minutes, travaille une fois par heure. Interrompu par le
   temps, il reprend à l'heure suivante là où il en était. */
async function passage(o) {
  const cfg = await C.config(), maintenant = o.maintenant || Date.now(), h = Fermeture.horlogeParis(maintenant);
  const bilan = { envoyes: 0, erreurs: 0 };
  if (!cfg.actif || !cfg.emailEleve || !cfg.emailDepuis) return bilan;
  if (h.minute >= 10 || h.heure < 9 || h.heure >= 19 || !jourOuvre(F.jourParis(new Date(maintenant)))) return bilan;
  const debut = Date.now();
  const refus = (await Fermeture.prelevements(C.REFUSES)).filter(function (p) { return (p.charge_date || '') >= cfg.emailDepuis && C.ouverte(cfg, p); });
  const docs = await Promise.all(refus.map(function (p) { return db.collection('paiements_carte').doc(C.idDe(p.id)).get(); }));
  const reste = refus.filter(function (p, k) { return aEcrire(docs[k].exists ? (docs[k].data() || {}) : {}); });
  if (!reste.length) return bilan;
  const paiements = (await db.collection('payments').select('leadId', 'gcPaymentId', 'gcSubscriptionId', 'gcInstalmentScheduleId', 'gcMandateId', 'paymentsHistory').get())
    .docs.map(function (d) { return d.data() || {}; });
  const parLead = {};
  reste.forEach(function (p) {
    const x = C.paiementDe(p, paiements);
    if (x && x.leadId) (parLead[x.leadId] = parLead[x.leadId] || []).push(C.idDe(p.id));
  });
  for (const id of Object.keys(parLead)) {
    if (Date.now() - debut > BUDGET_MS) break;
    try { await ecrire(id, parLead[id], o, bilan); }
    catch (e) { bilan.erreurs++; console.warn('[paiement-carte] e-mail', id, e && e.message); }
  }
  return bilan;
}

module.exports = { composer, passage };
