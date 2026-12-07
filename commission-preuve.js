/* ============================================================================
   commission-preuve.js — PREUVE D'UNE LIGNE DE COMMISSION (30/11/2026)
   ----------------------------------------------------------------------------
   Demande d'Adrien : dans Commissions, cliquer sur le nom du client d'une ligne
   Setting ou Closing ouvre une petite fenêtre qui montre SI la personne
   commissionnée a vraiment fait le travail, avec les traces :
     • qui a pris le RDV, quand, et par quel lien (prospect seul, setter, lien
       du setting écrit Instagram / Facebook) ;
     • le setter désigné sur la fiche, le gestionnaire de la fiche ;
     • les échanges de la personne avec le prospect (appels, WhatsApp, SMS,
       e-mails), avant et après la réservation ;
     • le close (RDV porteur, closer, canal répondu).
   En tête, un verdict : prouvé / à vérifier / aucune trace.

   LECTURE SEULE. Aucune écriture. Page hôte : SDK Firebase compat (objet
   global `firebase`). Données : leads/{id}, bookings (par fiche), et
   POST /api/lead-history (appels call_logs, SMS Twilio, WhatsApp).

   La règle du verdict (`evaluer`) est une fonction pure, testable sous Node.
   ES5 strict, clics par délégation (data-*), styles injectés.
   ============================================================================ */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CommissionPreuve = api;
}(typeof window !== 'undefined' ? window : this, function (root) {
  'use strict';

  /* ── Petites aides ───────────────────────────────────────────────────── */
  function esc(t) {
    return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function norm(s) {
    s = String(s || '').toLowerCase();
    if (s.normalize) s = s.normalize('NFD').replace(/[̀-ͯ]/g, '');
    return s.replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').replace(/^ | $/g, '');
  }
  function toMs(v) {
    if (!v) return 0;
    if (typeof v === 'number') return v;
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (v.seconds != null) return v.seconds * 1000;
    if (v._seconds != null) return v._seconds * 1000;
    var t = Date.parse(v);
    return isNaN(t) ? 0 : t;
  }
  /* Début d'un RDV : bookings.date + bookings.time sont des heures de Paris
     (StatsCore.debutMs quand la page l'a chargé). */
  function debutRdv(b) {
    if (root.StatsCore && typeof root.StatsCore.debutMs === 'function') {
      var x = root.StatsCore.debutMs(b);
      if (!isNaN(x)) return x;
    }
    if (!b || !b.date) return 0;
    var t = Date.parse(String(b.date) + 'T' + (b.time || '12:00') + ':00+01:00');
    return isNaN(t) ? 0 : t;
  }
  function fmtDate(ms, avecHeure) {
    if (!ms) return '—';
    try {
      var o = { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', year: 'numeric' };
      if (avecHeure) { o.hour = '2-digit'; o.minute = '2-digit'; }
      return new Date(ms).toLocaleString('fr-FR', o);
    } catch (e) { return new Date(ms).toISOString().slice(0, 16).replace('T', ' '); }
  }
  function fmtDuree(sec) {
    sec = Number(sec) || 0;
    if (!sec) return '';
    var m = Math.floor(sec / 60), s = sec % 60;
    return m ? (m + ' min ' + (s < 10 ? '0' : '') + s + ' s') : (s + ' s');
  }
  function plur(n, un, des) { return n + ' ' + (n > 1 ? des : un); }

  /* Un nom affiché (« Anthony REIGAZA », « anthony ») désigne-t-il ce membre ? */
  function estDe(nomAffiche, membre) {
    var a = norm(nomAffiche);
    if (!a || !membre) return false;
    var cles = [membre.slug, membre.name, membre.fullName].map(norm).filter(function (x) { return !!x; });
    for (var i = 0; i < cles.length; i++) {
      var premier = cles[i].split(' ')[0];
      if (a === cles[i] || a.split(' ')[0] === premier || a.replace(/ /g, '') === cles[i].replace(/ /g, '')) return true;
    }
    return false;
  }

  /* ── Échanges : une seule liste, toutes sources ───────────────────────── */
  var TYPE_LIB = { call: 'Appel', sms: 'SMS', whatsapp: 'WhatsApp', email: 'E-mail' };
  function echangesDe(lead, hist) {
    var out = [];
    (hist && hist.calls || []).forEach(function (c) {
      out.push({ type: 'call', atMs: c.atMs, sens: c.direction, par: c.userName || '', auto: false,
        detail: (c.answered ? 'décroché' : 'sans réponse') + (c.durationSec ? ' · ' + fmtDuree(c.durationSec) : ''),
        reel: !!c.answered });
    });
    (hist && hist.whatsapp || []).forEach(function (w) {
      if (w.bad) return;
      out.push({ type: 'whatsapp', atMs: w.atMs, sens: w.direction, par: w.par || '', auto: !w.par && w.direction === 'out',
        detail: String(w.texte || '').slice(0, 110), reel: true });
    });
    (hist && hist.sms || []).forEach(function (s) {
      if (s.failed) return;
      /* Les SMS Twilio ne portent pas d'auteur : rappels et confirmations
         automatiques pour l'essentiel. Jamais comptés comme preuve. */
      out.push({ type: 'sms', atMs: s.atMs, sens: s.direction, par: '', auto: s.direction === 'out',
        detail: String(s.body || '').slice(0, 110), reel: true });
    });
    /* Fiche : e-mails et messages saisis par l'équipe (les appels, WhatsApp et
       SMS viennent déjà des journaux ci-dessus quand l'historique a répondu). */
    var aHist = !!(hist && hist.ok);
    ((lead && lead.communications) || []).forEach(function (c) {
      if (!c || !c.type) return;
      if (aHist && c.type !== 'email') return;
      if (!TYPE_LIB[c.type]) return;
      out.push({ type: c.type, atMs: toMs(c.date || c.createdAt || c.at),
        sens: (c.direction === 'in' || c.direction === 'inbound' || c.sens === 'in') ? 'in' : 'out',
        par: c.byName || c.by || c.author || c.userName || c.user || c.setter || '',
        auto: c.auto === true,
        detail: String(c.subject || c.objet || c.text || c.body || c.note || '').slice(0, 110),
        reel: c.type !== 'call' || c.answered === true || (Number(c.duration) || 0) >= 30 });
    });
    out = out.filter(function (e) { return e.atMs > 0; });
    out.sort(function (a, b) { return a.atMs - b.atMs; });
    return out;
  }

  /* ── RDV porteur du close ─────────────────────────────────────────────── */
  function rdvPorteur(deal, bookings) {
    var i, list = bookings || [];
    if (deal && deal.bookingId) {
      for (i = 0; i < list.length; i++) if (list[i].id === deal.bookingId) return list[i];
    }
    var vente = list.filter(function (b) { return b && b.isCoaching !== true; });
    for (i = 0; i < vente.length; i++) if (vente[i].outcome === 'close') return vente[i];
    vente = vente.filter(function (b) { return b.status !== 'cancelled' && b.rescheduled !== true; });
    vente.sort(function (a, b) { return debutRdv(b) - debutRdv(a); });
    return vente[0] || null;
  }

  /* Provenance de la réservation, en clair. */
  function provenanceRdv(b) {
    if (!b) return '';
    var att = (b.landing && b.landing.attribution) || {};
    var src = att.utm_source || '', med = att.utm_medium || '', camp = att.utm_campaign || '';
    if (med === 'setting_ecrit' && src === 'sms_nrp') return 'SMS automatique après NRP (Setting IA, aucun setter)';
    if (med === 'setting_ecrit') return 'Lien du setting écrit Instagram / Facebook (agent IA de la société)';
    var bouts = [];
    if (src) bouts.push(src);
    if (med) bouts.push(med);
    if (camp) bouts.push(camp);
    if (bouts.length) return bouts.join(' · ');
    if (b.landing && (b.landing.lp || b.landing.page)) return 'Page ' + (b.landing.lp || b.landing.page);
    return '';
  }

  /* ── LE VERDICT — fonction pure ───────────────────────────────────────────
     ctx = { deal, membre:{slug,name}, lead, rdv (RDV porteur ou null), echanges }
     → { niveau: 'ok' | 'warn' | 'ko', titre, raisons: [texte], nAvant, nApres } */
  function evaluer(ctx) {
    var deal = ctx.deal || {}, m = ctx.membre || {}, lead = ctx.lead || null, rdv = ctx.rdv || null;
    var nom = m.name || m.slug || 'cette personne';
    var poseLe = rdv ? toMs(rdv.createdAt) : 0;
    var debut = rdv ? debutRdv(rdv) : 0;
    var siens = (ctx.echanges || []).filter(function (e) { return !e.auto && e.sens === 'out' && estDe(e.par, m); });
    var nAvant = 0, nEntre = 0, nReelAvant = 0;
    siens.forEach(function (e) {
      if (poseLe && e.atMs < poseLe) { nAvant++; if (e.reel) nReelAvant++; }
      else if (!debut || e.atMs < debut) nEntre++;
    });
    var raisons = [];
    var out = { niveau: 'ko', titre: '', raisons: raisons, nAvant: nAvant, nEntre: nEntre };

    if (deal.type === 'Closing') {
      var cd = (rdv && rdv.closeData) || (lead && lead.closedData) || null;
      if (rdv && rdv.outcome === 'close') {
        if (cd && cd.closerSlug && cd.closerSlug !== m.slug) {
          out.niveau = 'warn';
          out.titre = 'Close enregistré, mais pour un autre closer';
          raisons.push('Le RDV du ' + fmtDate(debut, true) + ' est closé avec « ' + cd.closerSlug + ' » comme closer, pas ' + nom + '.');
        } else {
          out.niveau = 'ok';
          out.titre = 'Close enregistré sur le RDV du ' + fmtDate(debut, true);
          raisons.push('Le RDV porte le résultat « Close »' + (cd && cd.closerSlug === m.slug ? ', closer : ' + nom : '') + '.');
        }
      } else if (lead && lead.closedData) {
        out.niveau = (lead.closedData.closerSlug && lead.closedData.closerSlug !== m.slug) ? 'warn' : 'ok';
        out.titre = out.niveau === 'ok' ? 'Close enregistré sur la fiche' : 'Close enregistré, mais pour un autre closer';
        raisons.push('La fiche porte un close' + (lead.closedData.closerSlug ? ' (closer : ' + lead.closedData.closerSlug + ')' : '') + ', sans RDV statué « Close ».');
      } else {
        out.niveau = deal.auto ? 'warn' : 'ko';
        out.titre = 'Aucun close retrouvé pour cette ligne';
        raisons.push(lead ? 'Ni la fiche ni ses RDV ne portent de close.' : 'Fiche introuvable : rien à rapprocher.');
        if (!deal.auto) raisons.push('Ligne ajoutée à la main (pas créée par un close).');
      }
      return out;
    }

    /* — Ligne Setting — */
    var pose = !!(rdv && rdv.bookedBySlug && rdv.bookedBySlug === m.slug);
    var parLien = !!(pose && rdv.setterLinkSlug);
    var designe = !!(lead && lead.setterSlug && lead.setterSlug === m.slug);
    if (pose) {
      out.niveau = 'ok';
      out.titre = parLien ? 'RDV pris par le lien attribué à ' + nom : 'RDV posé par ' + nom;
      raisons.push(parLien
        ? 'Le prospect a réservé par un lien de prise de RDV attribué à ' + nom + '.'
        : nom + ' a posé ce RDV depuis son compte, le ' + fmtDate(poseLe, true) + '.');
      if (parLien && !nAvant) { out.niveau = 'warn'; raisons.push('Aucun échange de ' + nom + ' avec le prospect n’est tracé avant la réservation.'); }
    } else if (designe) {
      out.niveau = nAvant ? 'ok' : 'warn';
      out.titre = nAvant ? nom + ' est le setter désigné de la fiche' : nom + ' est désigné setter, sans échange tracé avant le RDV';
      raisons.push('La fiche porte ' + nom + ' comme setter' + (lead.setterAt ? ' depuis le ' + fmtDate(toMs(lead.setterAt), true) : '') + '.');
      if (lead.setterSetBy && lead.setterSetBy === m.slug) raisons.push('C\u2019est ' + nom + ' qui s\u2019est désigné setter (choix à la main sur la fiche).');
      if (rdv && rdv.bookedBySlug && rdv.bookedBySlug !== m.slug) {
        out.niveau = 'warn';
        out.titre = 'À vérifier : ' + nom + ' est désigné setter, mais le RDV a été posé par un autre';
        raisons.push('Le RDV a été posé par « ' + (rdv.bookedByName || rdv.bookedBySlug) + ' ».');
      }
    } else {
      out.niveau = 'ko';
      out.titre = 'Aucune trace de setting par ' + nom;
      if (!rdv) raisons.push('Aucun RDV retrouvé pour cette ligne.');
      else if (rdv.bookedBySlug) raisons.push('Le RDV a été posé par « ' + (rdv.bookedByName || rdv.bookedBySlug) + ' », pas par ' + nom + '.');
      else raisons.push('Le prospect a réservé ce RDV lui-même' + (provenanceRdv(rdv) ? ' (' + provenanceRdv(rdv) + ')' : '') + ' : personne ne l’a posé pour lui.');
      if (lead && lead.setterSlug) raisons.push('Le setter désigné de la fiche est « ' + (lead.setterName || lead.setterSlug) + ' ».');
      else if (lead) raisons.push('Aucun setter n’est désigné sur la fiche.');
      if (lead && lead.assignedTo === m.slug) raisons.push(nom + ' est seulement le gestionnaire de la fiche (elle lui est attribuée).');
      if (nReelAvant) {
        out.niveau = 'warn';
        out.titre = 'À vérifier : ' + nom + ' a échangé avec le prospect avant la réservation';
      }
    }
    if (nAvant) raisons.push(plur(nAvant, 'échange', 'échanges') + ' de ' + nom + ' avant la réservation.');
    else if (rdv) raisons.push('Aucun échange de ' + nom + ' avant la réservation.');
    if (nEntre) raisons.push(plur(nEntre, 'échange', 'échanges') + ' de ' + nom + ' entre la réservation et le RDV (confirmation, pas du setting).');
    return out;
  }

  /* ════════════ Tout ce qui suit ne tourne que dans le navigateur ════════ */
  var doc = root.document;
  var etat = { jeton: 0 };

  function styles() {
    if (!doc || doc.getElementById('cp-style')) return;
    var st = doc.createElement('style');
    st.id = 'cp-style';
    st.textContent =
      '.cp-bg{position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(3,5,14,.72);z-index:9996;display:none;align-items:center;justify-content:center;padding:18px}' +
      '.cp-bg.on{display:flex}' +
      '.cp-box{background:var(--bg2,#0e111c);color:var(--text,#eef0f8);border:1px solid var(--border2,rgba(148,163,214,.22));border-radius:18px;width:100%;max-width:640px;max-height:88vh;display:flex;flex-direction:column;box-shadow:0 12px 36px rgba(3,5,14,.55);font-size:13px}' +
      '.cp-head{display:flex;align-items:flex-start;gap:12px;padding:16px 18px 10px}' +
      '.cp-h1{font-size:15px;font-weight:700;line-height:1.3}' +
      '.cp-sub{font-size:11.5px;color:var(--muted,#8f97b2);margin-top:3px}' +
      '.cp-x{margin-left:auto;background:none;border:1px solid var(--border2,rgba(148,163,214,.22));color:inherit;border-radius:9px;padding:4px 10px;font-size:13px;cursor:pointer}' +
      '.cp-body{padding:0 18px 16px;overflow:auto}' +
      '.cp-verdict{border-radius:12px;padding:11px 13px;margin:4px 0 14px;border:1px solid;border-left-width:4px}' +
      '.cp-verdict b{display:block;font-size:13.5px;margin-bottom:4px}' +
      '.cp-verdict ul{margin:0;padding-left:17px;line-height:1.5}' +
      '.cp-ok{border-color:rgba(52,211,153,.5);background:rgba(52,211,153,.08)}' +
      '.cp-warn{border-color:rgba(251,191,36,.55);background:rgba(251,191,36,.08)}' +
      '.cp-ko{border-color:rgba(248,113,113,.55);background:rgba(248,113,113,.08)}' +
      '.cp-sec{font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.6px;color:var(--muted,#8f97b2);margin:14px 0 6px}' +
      '.cp-kv{display:grid;grid-template-columns:150px 1fr;gap:5px 12px;line-height:1.45}' +
      '.cp-kv dt{color:var(--muted,#8f97b2)}.cp-kv dd{margin:0}' +
      '.cp-list{list-style:none;margin:0;padding:0}' +
      '.cp-list li{display:grid;grid-template-columns:118px 76px 1fr;gap:8px;padding:6px 0;border-bottom:1px solid var(--border,rgba(148,163,214,.12));line-height:1.4}' +
      '.cp-list li.cp-sien{font-weight:600}' +
      '.cp-tag{display:inline-block;font-size:9.5px;font-weight:700;border-radius:999px;padding:1px 7px;border:1px solid var(--border2,rgba(148,163,214,.22));margin-left:6px;white-space:nowrap}' +
      '.cp-mut{color:var(--muted,#8f97b2);font-weight:400}' +
      '.cp-foot{padding:10px 18px 14px;display:flex;gap:10px;align-items:center;border-top:1px solid var(--border,rgba(148,163,214,.12))}' +
      '.cp-foot a{color:var(--accent,#7aa2ff);font-weight:600;text-decoration:none}' +
      '.cp-link{background:none;border:0;padding:0;margin:0;font:inherit;color:inherit;cursor:pointer;text-align:left;border-bottom:1px dashed var(--muted,#8f97b2)}' +
      '.cp-link:hover{border-bottom-style:solid}' +
      'body.light-theme .cp-bg{background:rgba(20,24,48,.45);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}' +
      'body.light-theme .cp-box{background:#ffffff;color:#14182f;border-color:rgba(20,24,48,.14);box-shadow:0 24px 60px rgba(20,24,48,.28)}' +
      'body.light-theme .cp-sub,body.light-theme .cp-sec,body.light-theme .cp-kv dt,body.light-theme .cp-mut{color:#5b6180}' +
      'body.light-theme .cp-list li,body.light-theme .cp-foot{border-color:rgba(20,24,48,.1)}' +
      'body.light-theme .cp-x,body.light-theme .cp-tag{border-color:rgba(20,24,48,.2)}' +
      'body.light-theme .cp-foot a{color:#2f55e0}' +
      'body.light-theme .cp-ok{background:#ecfdf5;border-color:#34b98a}' +
      'body.light-theme .cp-warn{background:#fff8e6;border-color:#d08a1c}' +
      'body.light-theme .cp-ko{background:#fef1f1;border-color:#e06a6a}' +
      '@media (max-width:560px){.cp-kv{grid-template-columns:1fr}.cp-list li{grid-template-columns:1fr}}';
    doc.head.appendChild(st);
  }

  function boite() {
    styles();
    var bg = doc.getElementById('cp-bg');
    if (bg) return bg;
    bg = doc.createElement('div');
    bg.id = 'cp-bg';
    bg.className = 'cp-bg';
    bg.innerHTML = '<div class="cp-box" role="dialog" aria-modal="true" aria-label="Preuve de la commission">' +
      '<div class="cp-head"><div><div class="cp-h1" id="cp-h1"></div><div class="cp-sub" id="cp-sub"></div></div>' +
      '<button type="button" class="cp-x" data-cp-close="1" aria-label="Fermer">✕</button></div>' +
      '<div class="cp-body" id="cp-body"></div><div class="cp-foot" id="cp-foot"></div></div>';
    doc.body.appendChild(bg);
    bg.addEventListener('click', function (ev) {
      var t = ev.target;
      if (t === bg || (t.getAttribute && t.getAttribute('data-cp-close'))) fermer();
    });
    doc.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') fermer(); });
    return bg;
  }
  function fermer() {
    etat.jeton++;
    var bg = doc.getElementById('cp-bg');
    if (bg) bg.className = 'cp-bg';
  }

  /* ── Lectures ─────────────────────────────────────────────────────────── */
  function lireFiche(db, deal) {
    function suivre(id, tours) {
      return db.collection('leads').doc(id).get().then(function (s) {
        if (!s.exists) return null;
        var d = s.data() || {};
        if (d._merged === true && d._mergedInto && tours < 3) return suivre(String(d._mergedInto), tours + 1);
        d.id = s.id;
        return d;
      });
    }
    var leadId = deal.leadId || '';
    if (!leadId && deal.dealKey && /^lead_/.test(deal.dealKey)) leadId = String(deal.dealKey).replace(/^lead_/, '').replace(/_(closing|setting)$/, '');
    if (leadId) return suivre(leadId, 0);
    var email = String(deal.email || '').trim().toLowerCase();
    if (!email) return Promise.resolve(null);
    /* Ligne ajoutée à la main : pas d'identifiant, on retrouve la fiche par e-mail. */
    return db.collection('leads').where('email', '==', email).limit(5).get().then(function (snap) {
      var vivant = null;
      snap.forEach(function (s) { var d = s.data() || {}; if (d._merged !== true && !vivant) { d.id = s.id; vivant = d; } });
      return vivant;
    });
  }
  function lireRdv(db, deal, lead) {
    var jobs = [];
    if (lead && lead.id) {
      jobs.push(db.collection('bookings').where('leadId', '==', lead.id).get().then(function (snap) {
        var out = []; snap.forEach(function (s) { var d = s.data() || {}; d.id = s.id; out.push(d); }); return out;
      }));
    }
    if (deal.bookingId) {
      jobs.push(db.collection('bookings').doc(deal.bookingId).get().then(function (s) {
        if (!s.exists) return []; var d = s.data() || {}; d.id = s.id; return [d];
      }));
    }
    return Promise.all(jobs.map(function (p) { return p.catch(function () { return []; }); })).then(function (res) {
      var vus = {}, out = [];
      res.forEach(function (l) { l.forEach(function (b) { if (!vus[b.id]) { vus[b.id] = 1; out.push(b); } }); });
      return out;
    });
  }
  function lireHistorique(leadId) {
    var fb = root.firebase;
    var u = fb && fb.auth && fb.auth().currentUser;
    if (!u || !leadId) return Promise.resolve(null);
    return u.getIdToken().then(function (tok) {
      return root.fetch('/api/lead-history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
        body: JSON.stringify({ leadId: leadId })
      });
    }).then(function (r) { return r.json(); }).catch(function () { return null; });
  }

  /* ── Rendu ────────────────────────────────────────────────────────────── */
  function nomMembre(slug) {
    var t = root.TEAM_MEMBERS || {};
    var m = slug && t[slug];
    return m ? (m.shortName || m.displayName || m.fullName || slug) : (slug || '');
  }
  function rendre(deal, membre, lead, bookings, hist) {
    var rdv = rdvPorteur(deal, bookings);
    var ech = echangesDe(lead, hist);
    var v = evaluer({ deal: deal, membre: membre, lead: lead, rdv: rdv, echanges: ech });
    var h = '';
    h += '<div class="cp-verdict cp-' + v.niveau + '"><b>' + (v.niveau === 'ok' ? '✅ ' : v.niveau === 'warn' ? '⚠️ ' : '❌ ') + esc(v.titre) + '</b><ul>' +
      v.raisons.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul></div>';

    /* Réservation */
    h += '<div class="cp-sec">Le rendez-vous</div>';
    if (!rdv) h += '<div class="cp-mut">Aucun RDV de vente retrouvé pour cette fiche.</div>';
    else {
      var poseLe = toMs(rdv.createdAt);
      var qui = rdv.bookedBySlug
        ? (rdv.bookedByName || nomMembre(rdv.bookedBySlug)) + (rdv.setterLinkSlug ? ' (lien de prise de RDV attribué)' : ' (posé depuis son compte)')
        : 'Le prospect lui-même';
      var prov = provenanceRdv(rdv);
      var cd = rdv.closeData || null;
      h += '<dl class="cp-kv">' +
        '<dt>Date du RDV</dt><dd>' + esc(fmtDate(debutRdv(rdv), true)) + (rdv.typeLabel ? ' <span class="cp-mut">· ' + esc(rdv.typeLabel) + '</span>' : '') + '</dd>' +
        '<dt>Réservé le</dt><dd>' + esc(fmtDate(poseLe, true)) + '</dd>' +
        '<dt>Réservé par</dt><dd>' + esc(qui) + '</dd>' +
        (prov ? '<dt>Provenance</dt><dd>' + esc(prov) + '</dd>' : '') +
        '<dt>Résultat</dt><dd>' + esc(rdv.outcome || 'pas encore statué') +
          (cd ? ' <span class="cp-mut">· closer : ' + esc(nomMembre(cd.closerSlug) || '—') + ' · setter retenu : ' + esc(nomMembre(cd.setterSlug) || 'aucun') +
            ' · canal répondu : ' + (cd.sb ? 'Self Booking' : 'Setting') + '</span>' : '') + '</dd>' +
        '</dl>';
    }

    /* Fiche */
    h += '<div class="cp-sec">La fiche</div>';
    if (!lead) h += '<div class="cp-mut">Fiche introuvable' + (deal.auto ? '' : ' (ligne ajoutée à la main, sans lien vers une fiche)') + '.</div>';
    else {
      h += '<dl class="cp-kv">' +
        '<dt>Entrée</dt><dd>' + esc(fmtDate(toMs(lead.createdAt), true)) + (lead.type ? ' <span class="cp-mut">· ' + esc(lead.type) + '</span>' : '') + '</dd>' +
        '<dt>Setter désigné</dt><dd>' + (lead.setterSlug
          ? esc(lead.setterName || nomMembre(lead.setterSlug)) + (lead.setterAt ? ' <span class="cp-mut">· depuis le ' + esc(fmtDate(toMs(lead.setterAt), true)) + (lead.setterSetBy ? ', posé par ' + esc(nomMembre(lead.setterSetBy)) : '') + '</span>' : '')
          : 'aucun') + '</dd>' +
        '<dt>Gestionnaire</dt><dd>' + esc(nomMembre(lead.assignedTo) || 'personne') + '</dd>' +
        '</dl>';
    }

    /* Échanges */
    var poseMs = rdv ? toMs(rdv.createdAt) : 0, debMs = rdv ? debutRdv(rdv) : 0;
    var avantRdv = ech.filter(function (e) { return !debMs || e.atMs < debMs; });
    h += '<div class="cp-sec">Échanges avec le prospect avant le RDV (' + avantRdv.length + ')</div>';
    if (hist && hist.ok !== true) h += '<div class="cp-mut" style="margin-bottom:6px">Journal des appels et des messages illisible : seuls les échanges notés sur la fiche sont listés.</div>';
    if (!avantRdv.length) h += '<div class="cp-mut">Aucun échange tracé avant le RDV.</div>';
    else {
      h += '<ul class="cp-list">' + avantRdv.map(function (e) {
        var sien = !e.auto && e.sens === 'out' && estDe(e.par, membre);
        var qui2 = e.sens === 'in' ? 'le prospect' : (e.auto ? 'automatique' : (e.par || 'auteur inconnu'));
        var quand = poseMs ? (e.atMs < poseMs ? 'avant la réservation' : 'après la réservation') : '';
        return '<li class="' + (sien ? 'cp-sien' : '') + '"><span>' + esc(fmtDate(e.atMs, true)) + '</span><span>' + esc(TYPE_LIB[e.type] || e.type) +
          '</span><span>' + esc(qui2) + (quand ? '<span class="cp-tag">' + quand + '</span>' : '') +
          (e.detail ? '<div class="cp-mut">' + esc(e.detail) + '</div>' : '') + '</span></li>';
      }).join('') + '</ul>';
      h += '<div class="cp-mut" style="margin-top:6px">En gras : les échanges de ' + esc(membre.name || membre.slug) + '. Les SMS n’ont pas d’auteur (rappels et confirmations automatiques pour la plupart).</div>';
    }
    doc.getElementById('cp-body').innerHTML = h;
    doc.getElementById('cp-foot').innerHTML = lead
      ? '<a href="sales-leads.html?leadId=' + encodeURIComponent(lead.id) + '" target="_blank" rel="noopener">Ouvrir la fiche complète ↗</a><span class="cp-mut">Lecture seule</span>'
      : '<span class="cp-mut">Lecture seule</span>';
  }

  /* ── Entrée publique ──────────────────────────────────────────────────────
     ouvrir({ deal: <ligne de commission>, membre: { slug, name } }) */
  function ouvrir(opts) {
    opts = opts || {};
    var deal = opts.deal || {}, membre = opts.membre || {};
    var bg = boite();
    var jeton = ++etat.jeton;
    doc.getElementById('cp-h1').textContent = (deal.client || 'Client') + ' — ' + (deal.type === 'Closing' ? 'Closing' : 'Setting') + ' de ' + (membre.name || membre.slug || '');
    doc.getElementById('cp-sub').textContent = 'Ce que la base montre du travail fait sur ce client.';
    doc.getElementById('cp-body').innerHTML = '<div class="cp-mut" style="padding:18px 0">Lecture de la fiche, des RDV et des échanges…</div>';
    doc.getElementById('cp-foot').innerHTML = '';
    bg.className = 'cp-bg on';
    var fb = root.firebase;
    if (!fb || !fb.firestore) {
      doc.getElementById('cp-body').innerHTML = '<div class="cp-mut" style="padding:18px 0">Base indisponible : recharge la page.</div>';
      return;
    }
    var db = fb.firestore();
    lireFiche(db, deal).then(function (lead) {
      return Promise.all([lireRdv(db, deal, lead), lireHistorique(lead && lead.id)]).then(function (res) {
        if (jeton !== etat.jeton) return;
        rendre(deal, membre, lead, res[0], res[1]);
      });
    }).catch(function (e) {
      if (jeton !== etat.jeton) return;
      doc.getElementById('cp-body').innerHTML = '<div class="cp-mut" style="padding:18px 0">Lecture impossible : ' + esc((e && e.message) || 'erreur inconnue') + '</div>';
    });
  }

  return { ouvrir: ouvrir, fermer: fermer, evaluer: evaluer, echangesDe: echangesDe, rdvPorteur: rdvPorteur, estDe: estDe };
}));
