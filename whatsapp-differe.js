/* ==========================================================================
   whatsapp-differe.js — CORRIGER UN WHATSAPP AVANT ET APRÈS L'ENVOI (03/12/2026)
   --------------------------------------------------------------------------
   Demande d'Adrien après un « ? » parti à la place d'un « . ». L'API de Meta
   (Cloud API) ne sait NI modifier NI supprimer un message parti : la
   modification « 15 minutes » n'existe que dans l'appli du téléphone. Deux
   gestes officiels la remplacent :

   A. DÉLAI D'ANNULATION. Un texte tapé à la main attend 10 s avant de partir,
      dans un bandeau en bas de l'écran : ✏️ Modifier (le texte revient dans le
      champ), ✕ Annuler, Envoyer maintenant. Le bandeau est posé sur <body> :
      il survit aux écrans qui se redessinent et au changement de
      conversation. Page fermée, onglet quitté ou téléphone verrouillé pendant
      le délai → le message part AUSSITÔT (fetch keepalive, jeton pris au
      départ du délai) : il n'est jamais perdu. Un 2e message vers le même
      numéro fait partir le 1er tout de suite (l'ordre est gardé).
      Pièces jointes et modèles : envoi immédiat comme avant (un fichier ne
      tient pas dans un envoi keepalive, et ils ont déjà un aperçu).

   B. ✏️ CORRIGER, 15 min après l'envoi, sur un texte parti à la main
      (contexte.type 'reponse' d'api/whatsapp-send.js). La correction part en
      RÉPONSE CITÉE au message d'origine : « ✏️ Correction : … ». Le serveur
      revérifie tout (api/whatsapp-send.js, champ `corrige`) et accepte
      jusqu'à 20 min pour laisser le temps d'écrire et le délai de 10 s.

   Utilisé par whatsapp-lead.js (fiche Leads Live), whatsapp.html (boîte
   partagée) et inbox-widget.js (panneau de réponse). ES5, aucun Firebase :
   l'écran fournit le jeton.
   ========================================================================== */
(function () {
  'use strict';
  if (window.WaDiffere) return;

  var DELAI_MS = 10000;
  var CORRECTION_MS = 15 * 60000;
  var URL_ENVOI = '/api/whatsapp-send';
  var PREFIXE = '\u270F\uFE0F Correction : ';   // ✏️ — même texte qu'api/whatsapp-send.js

  var EN_ATTENTE = {};   /* clé (numéro) → { corps, opts, jeton, finA, timer, el } */
  var MSGS = {};         /* wamid → message, pour Corriger */
  var CORRIGEURS = [];   /* fonctions des écrans : function (m, bouton) → true si pris */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function deux(n) { return (n < 10 ? '0' : '') + n; }
  function heure(ts) { var d = new Date(ts || 0); return deux(d.getHours()) + ':' + deux(d.getMinutes()); }

  function css() {
    if (document.getElementById('wad-css')) return;
    var s = document.createElement('style');
    s.id = 'wad-css';
    s.textContent = [
      '#wad-pile{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:2147483000;',
      'display:flex;flex-direction:column;gap:8px;width:min(560px,calc(100vw - 24px));pointer-events:none}',
      '.wad-t{pointer-events:auto;background:#1f2c33;color:#e9edef;border:1px solid #00a884;border-radius:12px;',
      'box-shadow:0 10px 30px rgba(0,0,0,.45);padding:10px 12px;font:13px/1.45 system-ui,-apple-system,sans-serif}',
      '.wad-h{display:flex;align-items:center;gap:8px;font-weight:700}',
      '.wad-n{margin-left:auto;font-variant-numeric:tabular-nums;color:#00a884}',
      '.wad-x{margin:4px 0 8px;color:#aebac1;white-space:pre-wrap;word-break:break-word;max-height:60px;overflow:hidden}',
      '.wad-a{display:flex;gap:6px;flex-wrap:wrap}',
      '.wad-a button{border:0;border-radius:8px;padding:6px 11px;font:600 12.5px system-ui,sans-serif;cursor:pointer;',
      'background:rgba(255,255,255,.08);color:#e9edef}',
      '.wad-a button.p{background:#00a884;color:#0b141a;margin-left:auto}',
      '.wad-t.ok{border-color:#00a884}.wad-t.ko{border-color:#f15c6d}',
      '.wad-barre{position:absolute;left:0;bottom:0;height:3px;background:#00a884;border-radius:0 0 0 12px}',
      '.wad-t{position:relative;overflow:hidden}',
      '.wad-corr{border:0;background:transparent;color:inherit;opacity:.65;cursor:pointer;',
      'font:600 11px system-ui,sans-serif;padding:2px 0 0;display:block;margin-left:auto}',
      '.wad-corr:hover{opacity:1;text-decoration:underline}',
      '.wad-corrige{font-size:10.5px;opacity:.6;font-style:italic;display:block;text-align:right}',
      '.wad-mode{display:flex;align-items:center;gap:8px;padding:7px 10px;margin:0 0 6px;border-radius:8px;',
      'background:rgba(0,168,132,.12);color:#4fd1b0;font:12px/1.4 system-ui,sans-serif}',
      '.wad-mode span{flex:1;min-width:0}',
      '.wad-mode button{border:0;background:transparent;color:inherit;cursor:pointer;font:700 12px system-ui,sans-serif}'
    ].join('');
    document.head.appendChild(s);
  }

  function pile() {
    var p = document.getElementById('wad-pile');
    if (!p) { p = document.createElement('div'); p.id = 'wad-pile'; document.body.appendChild(p); }
    return p;
  }

  /* ── Envoi réel ─────────────────────────────────────────────────────── */

  function poster(corps, jeton, keepalive) {
    return fetch(URL_ENVOI, {
      method: 'POST',
      keepalive: !!keepalive,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + jeton },
      body: JSON.stringify(corps)
    }).then(function (r) {
      return r.json().catch(function () { return null; });
    }).then(function (d) {
      return d || { ok: false, erreur: 'reponse_illisible' };
    }, function (e) {
      return { ok: false, erreur: (e && e.message) || 'reseau' };
    });
  }

  function retirer(cle) {
    var P = EN_ATTENTE[cle];
    if (!P) return null;
    if (P.timer) clearInterval(P.timer);
    if (P.el && P.el.parentNode) P.el.parentNode.removeChild(P.el);
    delete EN_ATTENTE[cle];
    return P;
  }

  function annoncer(classe, texte) {
    css();
    var el = document.createElement('div');
    el.className = 'wad-t ' + classe;
    el.innerHTML = '<div class="wad-h">' + esc(texte) + '</div>';
    pile().appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, classe === 'ko' ? 7000 : 2200);
  }

  function partir(cle, keepalive) {
    var P = retirer(cle);
    if (!P) return Promise.resolve(null);
    var opts = P.opts || {};
    var lancer = P.jeton ? Promise.resolve(P.jeton) : Promise.resolve(opts.jeton());
    return lancer.then(function (t) { return poster(P.corps, t, keepalive); }, function (e) {
      return { ok: false, erreur: (e && e.message) || 'non_connecte' };
    }).then(function (d) {
      if (keepalive) return d;
      if (d && d.ok) annoncer('ok', '✓ WhatsApp envoyé' + (opts.nom ? ' à ' + opts.nom : ''));
      else annoncer('ko', '✕ Non envoyé : ' + (d && (d.detail || d.erreur) || 'erreur') + ' — le texte est revenu dans le champ.');
      if (opts.surResultat) { try { opts.surResultat(d, P.corps); } catch (e) {} }
      return d;
    });
  }

  /* ── A. Délai d'annulation ──────────────────────────────────────────── */

  /**
   * corps : ce que reçoit api/whatsapp-send.js ({ numero, texte[, corrige] }).
   * opts  : { jeton: function → Promise<string>, nom: 'Alain',
   *           restituer: function (corps) — remettre le texte dans le champ,
   *           surResultat: function (d, corps) — après l'envoi réel }
   */
  function planifier(corps, opts) {
    css();
    opts = opts || {};
    var cle = String(corps.numero || '');
    /* Un message attend déjà pour ce numéro : il part d'abord. */
    if (EN_ATTENTE[cle]) partir(cle, false);

    var P = { corps: corps, opts: opts, jeton: null, finA: Date.now() + DELAI_MS, timer: null, el: null };
    EN_ATTENTE[cle] = P;
    /* Jeton pris tout de suite : c'est lui qui servira si la page se ferme. */
    Promise.resolve().then(function () { return opts.jeton(); })
      .then(function (t) { P.jeton = t; }, function () {});

    var el = document.createElement('div');
    el.className = 'wad-t';
    el.innerHTML = '<div class="wad-h">' + (corps.corrige ? '✏️ Correction' : '🟢 WhatsApp')
      + (opts.nom ? ' à ' + esc(opts.nom) : '') + '<span class="wad-n">10 s</span></div>'
      + '<div class="wad-x">' + esc(corps.texte) + '</div>'
      + '<div class="wad-a"><button data-wad="modifier">✏️ Modifier</button>'
      + '<button data-wad="annuler">✕ Annuler</button>'
      + '<button class="p" data-wad="maintenant">Envoyer maintenant</button></div>'
      + '<div class="wad-barre" style="width:100%"></div>';
    el.addEventListener('click', function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest('[data-wad]') : null;
      if (!b || EN_ATTENTE[cle] !== P) return;
      var quoi = b.getAttribute('data-wad');
      if (quoi === 'maintenant') { partir(cle, false); return; }
      retirer(cle);
      if (quoi === 'modifier' && opts.restituer) { try { opts.restituer(corps); } catch (e) {} }
      if (quoi === 'annuler') annoncer('ok', 'Message annulé, rien n\'est parti.');
    });
    P.el = el;
    pile().appendChild(el);

    P.timer = setInterval(function () {
      var reste = P.finA - Date.now();
      if (reste <= 0) { partir(cle, false); return; }
      var n = el.querySelector('.wad-n');
      if (n) n.textContent = Math.ceil(reste / 1000) + ' s';
      var barre = el.querySelector('.wad-barre');
      if (barre) barre.style.width = Math.max(0, reste / DELAI_MS * 100) + '%';
    }, 200);
  }

  /* Page quittée pendant un délai : tout part, rien ne se perd. */
  function toutEnvoyer() {
    Object.keys(EN_ATTENTE).forEach(function (cle) { partir(cle, true); });
  }
  window.addEventListener('pagehide', toutEnvoyer);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') toutEnvoyer();
  });

  /* ── B. Corriger ────────────────────────────────────────────────────── */

  function texteBrut(m) {
    if (m.texteCorrige != null) return String(m.texteCorrige);
    var t = String(m.texte || '');
    return t.indexOf(PREFIXE) === 0 ? t.slice(PREFIXE.length) : t;
  }

  /* Même règle que le serveur (api/whatsapp-send.js), sauf la marge. */
  function corrigeable(m) {
    if (!m || m.sens !== 'out' || !m.wamid || !m.at) return false;
    if (!m.contexte || m.contexte.type !== 'reponse') return false;
    if (m.media || m.modele || m.corrigePar) return false;
    if (m.statut === 'failed' || m.statut === 'echec') return false;
    if (!String(m.texte || '').trim()) return false;
    return Date.now() - Number(m.at) < CORRECTION_MS;
  }

  /* À poser dans la bulle d'un message sortant. */
  function boutonCorriger(m) {
    if (m && m.corrigePar) return '<span class="wad-corrige">corrigé ↓</span>';
    if (!corrigeable(m)) return '';
    css();
    MSGS[m.wamid] = m;
    return '<button class="wad-corr" data-wad-corriger="' + esc(m.wamid) + '" title="Envoyer une correction en réponse à ce message (15 min)">✏️ Corriger</button>';
  }

  /* Bandeau du composeur en mode correction. */
  function bandeauCorrection(m) {
    if (!m) return '';
    css();
    return '<div class="wad-mode"><span>✏️ Correction du message de ' + esc(heure(m.at))
      + ' — il partira en réponse citée : « ✏️ Correction : … »</span>'
      + '<button data-wad-sortir="1">✕</button></div>';
  }

  function surCorriger(fn) { if (typeof fn === 'function') CORRIGEURS.push(fn); }

  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-wad-corriger]') : null;
    if (!b) return;
    var m = MSGS[b.getAttribute('data-wad-corriger')];
    if (!m) return;
    if (!corrigeable(m)) { annoncer('ko', 'Plus de 15 minutes : écris un nouveau message.'); return; }
    ev.preventDefault();
    for (var i = 0; i < CORRIGEURS.length; i++) {
      try { if (CORRIGEURS[i](m, b) === true) return; } catch (e) {}
    }
  });

  /* Le bouton disparaît à 15 min, même si le fil ne se redessine pas. */
  setInterval(function () {
    var l = document.querySelectorAll('[data-wad-corriger]');
    for (var i = 0; i < l.length; i++) {
      var m = MSGS[l[i].getAttribute('data-wad-corriger')];
      if (!m || !corrigeable(m)) l[i].parentNode.removeChild(l[i]);
    }
  }, 30000);

  /* Messages lisibles par l'utilisateur. */
  function motifCorrection(code) {
    var M = {
      correction_trop_tard: 'Plus de 15 minutes : la correction n\'est plus proposée, écris un nouveau message.',
      correction_introuvable: 'Message d\'origine introuvable.',
      correction_refusee: 'Ce message ne peut pas être corrigé (pièce jointe, modèle, envoi automatique ou déjà corrigé).',
      fenetre_fermee: 'La fenêtre de 24 h est fermée : passe par un modèle approuvé.'
    };
    return M[code] || null;
  }

  window.WaDiffere = {
    DELAI_MS: DELAI_MS, CORRECTION_MS: CORRECTION_MS, PREFIXE: PREFIXE,
    planifier: planifier, corrigeable: corrigeable, boutonCorriger: boutonCorriger,
    bandeauCorrection: bandeauCorrection, surCorriger: surCorriger, texteBrut: texteBrut,
    motifCorrection: motifCorrection, enAttente: function (num) { return !!EN_ATTENTE[String(num || '')]; }
  };
  try { window.dispatchEvent(new Event('wa-differe-pret')); } catch (e) {}
})();
