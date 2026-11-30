/* ============================================================================
   commissions-controle.js — CONTRÔLE DES CLOSINGS ET DES SETTINGS (30/11/2026)
   ----------------------------------------------------------------------------
   Demande d'Adrien : UN endroit, réservé aux admins, où pointer tous les
   closes du mois, voir à qui le closing et le setting sont attribués (ligne de
   commission), repérer ce qui n'est attribué à personne, et corriger sur place.

   • Les closes viennent de LA liste unique : FunnelCore.loadCloses (jamais
     recodée ici).
   • Les lignes viennent de commissions/{slug}/mois/{AAAA-MM} (mois affiché et
     mois voisins : une ligne de setting peut être rangée sur un autre mois).
   • Rapprochement par dealKey : {bookingId}_closing | {bookingId}_setting,
     ou lead_{leadId}_… pour un close sans RDV.
   • La règle de lecture (`analyser`) est une fonction pure, testable sous Node.

   CORRIGER = choisir un autre membre (ou « aucun ») dans la liste d'une ligne :
     – la ligne de commission est déplacée / créée / retirée (montant recalculé
       au barème du contrat du nouveau bénéficiaire) ;
     – le close lui-même est mis d'accord (bookings.closeData.closerSlug /
       setterSlug, et leads.closedData quand il existe) pour que Set NB,
       Close SB et le Stats funnel disent la même chose ; l'ancienne valeur est
       gardée (`attributionAvant`) ;
     – une trace part dans audit_log (type `commission_reattribution`).
   Rien d'autre n'est écrit. Admin seul (les règles Firestore le rappellent
   pour audit_log).

   Page hôte : sales-commissions.html (SDK compat). ES5, clics par délégation.
   ============================================================================ */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CommissionsControle = api;
}(typeof window !== 'undefined' ? window : this, function (root) {
  'use strict';

  function esc(t) {
    return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function euro(n) { n = Number(n) || 0; return (Math.round(n * 100) / 100).toLocaleString('fr-FR') + ' €'; }
  function moisVoisin(mk, delta) {
    var y = Number(mk.slice(0, 4)), m = Number(mk.slice(5, 7)) + delta;
    while (m < 1) { m += 12; y--; }
    while (m > 12) { m -= 12; y++; }
    return y + '-' + (m < 10 ? '0' : '') + m;
  }
  function dateFr(day) { var p = String(day || '').split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : ''; }

  /* ── LA RÈGLE DE LECTURE — fonction pure ──────────────────────────────────
     closes  : lignes de FunnelCore.loadCloses (rows)
     lignes  : [{ slug, mk, deal }] toutes les lignes de commission lues
     rdvs    : { bookingId: rdv } (RDV porteurs)
     membres : { slug: nom }
     → { closes: [ { cle, client, day, leadId, bookingId, sb, ecrit, offre,
                     closing: côté, setting: côté, alerte } ], orphelines: [ligne] }
     côté = { ligne | null, slug, attendu, etat: 'ok'|'warn'|'ko'|'neutre', texte } */
  function analyser(closes, lignes, rdvs, membres) {
    membres = membres || {};
    var parCle = {}, prises = {};
    (lignes || []).forEach(function (l) {
      if (l && l.deal && l.deal.dealKey) (parCle[l.deal.dealKey] = parCle[l.deal.dealKey] || []).push(l);
    });
    function nom(s) { return membres[s] || s || ''; }
    function trouver(base, suffixe) {
      var k = base + '_' + suffixe, l = parCle[k];
      if (!l || !l.length) return null;
      prises[k] = 1;
      return l;
    }
    var out = [];
    (closes || []).forEach(function (r) {
      if (!r) return;
      var rdv = (r.bookingId && rdvs && rdvs[r.bookingId]) || null;
      var lead = r.lead || null;
      var base = r.bookingId || (r.leadId ? 'lead_' + r.leadId : null);
      var cd = (rdv && rdv.closeData) || (lead && lead.closedData) || {};
      var att = (rdv && rdv.landing && rdv.landing.attribution) || {};
      var ecrit = att.utm_medium === 'setting_ecrit';
      var lc = base ? trouver(base, 'closing') : null;
      var ls = base ? trouver(base, 'setting') : null;

      /* — Closing — */
      var cl = { ligne: lc ? lc[0] : null, doublons: lc && lc.length > 1 ? lc.length : 0, slug: lc ? lc[0].slug : '', attendu: r.closer || '', etat: 'ok', texte: '' };
      if (!cl.ligne) {
        cl.etat = 'ko';
        cl.texte = cl.attendu ? 'Aucune ligne de closing (closer du close : ' + nom(cl.attendu) + ')' : 'Aucune ligne de closing, closer inconnu';
      } else if (cl.doublons) { cl.etat = 'warn'; cl.texte = cl.doublons + ' lignes de closing pour ce close'; }
      else if (cl.attendu && cl.attendu !== cl.slug) { cl.etat = 'warn'; cl.texte = 'Le close dit « ' + nom(cl.attendu) + ' »'; }

      /* — Setting — */
      var poseur = (rdv && rdv.bookedBySlug) || '';
      var designe = (lead && lead.setterSlug) || '';
      var st = { ligne: ls ? ls[0] : null, doublons: ls && ls.length > 1 ? ls.length : 0, slug: ls ? ls[0].slug : '', attendu: designe || poseur || '', etat: 'ok', texte: '', poseur: poseur, designe: designe };
      if (st.ligne) {
        if (st.doublons) { st.etat = 'warn'; st.texte = st.doublons + ' lignes de setting pour ce close'; }
        else if (st.slug === poseur) st.texte = 'a posé le RDV';
        else if (st.slug === designe) {
          st.texte = 'setter désigné de la fiche';
          if (poseur && poseur !== st.slug) { st.etat = 'warn'; st.texte = 'désigné setter, mais RDV posé par ' + nom(poseur); }
        } else {
          st.etat = 'warn';
          st.texte = ecrit ? 'sans preuve : RDV venu du setting écrit (IA)'
            : (poseur ? 'sans preuve : RDV posé par ' + nom(poseur)
              : (designe ? 'sans preuve : setter de la fiche = ' + nom(designe) : 'sans preuve : le prospect a réservé seul'));
        }
      } else if (st.attendu) {
        st.etat = 'ko';
        st.texte = 'Ligne manquante : ' + (poseur ? 'RDV posé par ' + nom(poseur) : 'setter désigné = ' + nom(designe));
      } else if (ecrit) { st.etat = 'neutre'; st.texte = 'Setting écrit (IA) : pas de commission'; }
      else if (r.sb) { st.etat = 'neutre'; st.texte = 'Prospect venu seul : pas de commission'; }
      else { st.etat = 'ko'; st.texte = 'Non attribué : close répondu « Setting », mais ni poseur du RDV ni setter désigné'; }
      /* Le close garde un setter que rien ne paie (ancien repli) : à nettoyer. */
      if (!st.ligne && cd.setterSlug && st.etat === 'neutre') { st.etat = 'warn'; st.texte += ' · le close porte encore « ' + nom(cd.setterSlug) + ' » comme setter'; st.fantome = cd.setterSlug; }

      out.push({
        cle: r.key || base, base: base, client: r.name || 'Client', day: r.day || '', lead: lead, leadId: r.leadId || null, bookingId: r.bookingId || null,
        sb: !!r.sb, ecrit: ecrit, offre: cd.offre || '', subtype: cd.subtype || '', annule: !!(r.rv && r.rv.cancelled),
        closing: cl, setting: st, alerte: cl.etat === 'ko' || cl.etat === 'warn' || st.etat === 'ko' || st.etat === 'warn'
      });
    });
    var orphelines = [];
    Object.keys(parCle).forEach(function (k) { if (!prises[k]) parCle[k].forEach(function (l) { orphelines.push(l); }); });
    (lignes || []).forEach(function (l) { if (l && l.deal && !l.deal.dealKey) orphelines.push(l); });
    return { closes: out, orphelines: orphelines };
  }

  /* ════════════════════ Navigateur ════════════════════ */
  var doc = root.document;
  var S = { host: null, mk: '', gen: 0, data: null, filtre: 'tous', erreur: null, occupe: false };

  function styles() {
    if (!doc || doc.getElementById('cc-style')) return;
    var st = doc.createElement('style');
    st.id = 'cc-style';
    st.textContent =
      '.cc-wrap{border:1px solid var(--border,rgba(148,163,214,.14));border-radius:16px;background:var(--bg2,#0e111c);margin-bottom:22px;overflow:hidden}' +
      '.cc-head{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:14px 16px;border-bottom:1px solid var(--border,rgba(148,163,214,.14))}' +
      '.cc-title{font-weight:700;font-size:14px}' +
      '.cc-sub{font-size:11.5px;color:var(--muted,#8f97b2);flex-basis:100%}' +
      '.cc-btn{background:none;border:1px solid var(--border2,rgba(148,163,214,.22));color:inherit;border-radius:9px;padding:4px 11px;font-size:12px;cursor:pointer;font-weight:600}' +
      '.cc-btn.on{background:var(--accent,#5b7cfa);border-color:var(--accent,#5b7cfa);color:#fff}' +
      '.cc-scroll{overflow-x:auto}' +
      '.cc-table{width:100%;border-collapse:collapse;font-size:12.5px;min-width:820px}' +
      '.cc-table th{text-align:left;font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.5px;color:var(--muted,#8f97b2);padding:9px 12px;border-bottom:1px solid var(--border,rgba(148,163,214,.14));white-space:nowrap}' +
      '.cc-table td{padding:10px 12px;border-bottom:1px solid var(--border,rgba(148,163,214,.1));vertical-align:top;line-height:1.4}' +
      '.cc-mut{color:var(--muted,#8f97b2);font-size:11px}' +
      '.cc-sel{background:transparent;color:inherit;border:1px solid var(--border2,rgba(148,163,214,.22));border-radius:8px;padding:3px 6px;font-size:12px;max-width:150px}' +
      '.cc-sel option{color:#14182f}' +
      '.cc-pill{display:inline-block;font-size:10.5px;font-weight:700;border-radius:999px;padding:1px 8px;border:1px solid;margin-top:4px}' +
      '.cc-ok{color:#34d399;border-color:rgba(52,211,153,.45)}' +
      '.cc-warn{color:#fbbf24;border-color:rgba(251,191,36,.5)}' +
      '.cc-ko{color:#f87171;border-color:rgba(248,113,113,.55)}' +
      '.cc-neutre{color:var(--muted,#8f97b2);border-color:var(--border2,rgba(148,163,214,.22))}' +
      '.cc-link{background:none;border:0;padding:0;font:inherit;color:inherit;cursor:pointer;font-weight:600;border-bottom:1px dashed var(--muted,#8f97b2)}' +
      '.cc-sec{padding:12px 16px 6px;font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.6px;color:var(--muted,#8f97b2)}' +
      '.cc-msg{padding:14px 16px;font-size:12.5px;color:var(--muted,#8f97b2)}' +
      '.cc-err{margin:10px 16px;padding:9px 12px;border-radius:10px;border:1px solid rgba(248,113,113,.5);font-size:12px}' +
      'body.light-theme .cc-wrap{background:#ffffff;border-color:rgba(20,24,48,.12)}' +
      'body.light-theme .cc-head,body.light-theme .cc-table th,body.light-theme .cc-table td{border-color:rgba(20,24,48,.1)}' +
      'body.light-theme .cc-sub,body.light-theme .cc-mut,body.light-theme .cc-table th,body.light-theme .cc-sec,body.light-theme .cc-msg{color:#5b6180}' +
      'body.light-theme .cc-btn,body.light-theme .cc-sel{border-color:rgba(20,24,48,.2)}' +
      'body.light-theme .cc-ok{color:#0f8a5f;border-color:#34b98a}' +
      'body.light-theme .cc-warn{color:#a05a00;border-color:#d08a1c}' +
      'body.light-theme .cc-ko{color:#c53030;border-color:#e06a6a}' +
      'body.light-theme .cc-neutre{color:#5b6180;border-color:rgba(20,24,48,.2)}';
    doc.head.appendChild(st);
  }

  function boite() { return doc.getElementById(S.host.conteneur); }
  function nomDe(slug) { return (S.host.noms && S.host.noms[slug]) || slug || ''; }

  /* ── Lectures ─────────────────────────────────────────────────────────── */
  function lireLignes(db, mk) {
    var moisLus = [moisVoisin(mk, -1), mk, moisVoisin(mk, 1), moisVoisin(mk, 2)];
    var jobs = [], erreurs = [];
    Object.keys(S.host.noms || {}).forEach(function (slug) {
      moisLus.forEach(function (m) {
        jobs.push(db.collection('commissions').doc(slug).collection('mois').doc(m).get().then(function (snap) {
          var deals = (snap.exists && snap.data().deals) || [];
          return deals.map(function (d) { return { slug: slug, mk: m, deal: d }; });
        }).catch(function (e) { erreurs.push(nomDe(slug) + ' ' + m + ' : ' + ((e && e.message) || 'lecture impossible')); return []; }));
      });
    });
    return Promise.all(jobs).then(function (res) {
      var out = [];
      res.forEach(function (l) { l.forEach(function (x) { out.push(x); }); });
      out._erreurs = erreurs;
      return out;
    });
  }
  function lireRdvs(db, ids) {
    var out = {};
    return Promise.all(ids.map(function (id) {
      return db.collection('bookings').doc(id).get().then(function (s) { if (s.exists) { var d = s.data() || {}; d.id = s.id; out[id] = d; } }).catch(function () {});
    })).then(function () { return out; });
  }
  function rosterComplet() {
    var seen = {}, out = [];
    function add(m) { var k = m && (m.slug || m.firebaseUid); if (k && !seen[k]) { seen[k] = 1; out.push(m); } }
    (root.TEAM_MEMBERS_LIST || []).forEach(add);
    var map = root.TEAM_MEMBERS || {};
    Object.keys(map).forEach(function (k) {
      var m = map[k];
      if (m && !m.slug) { var c = { slug: k }; Object.keys(m).forEach(function (f) { c[f] = m[f]; }); m = c; }
      add(m);
    });
    return out;
  }

  function charger() {
    var FC = root.FunnelCore, SC = root.StatsCore, db = S.host.db();
    var gen = ++S.gen, mk = S.mk;
    S.data = null; S.erreur = null;
    peindre();
    if (!FC || !SC || !db) { S.erreur = 'Modules de calcul indisponibles : recharge la page.'; peindre(); return; }
    var y = Number(mk.slice(0, 4)), m = Number(mk.slice(5, 7));
    var dernier = new Date(Date.UTC(y, m, 0)).getUTCDate();
    var start = SC.debutJourParis(mk + '-01'), end = SC.finJourParis(mk + '-' + (dernier < 10 ? '0' : '') + dernier);
    var D = {};
    Promise.all([FC.loadTypeMap(db), FC.loadPersons(db, D)]).then(function (r) {
      return Promise.all([
        FC.loadCloses(db, { start: start, end: end, typeMap: r[0] || {}, resoudrePersonne: FC.resoudreAvec(D.persons || {}, rosterComplet()) }),
        lireLignes(db, mk)
      ]);
    }).then(function (r) {
      if (gen !== S.gen) return null;
      var cres = r[0] || {}, lignes = r[1] || [];
      var closes = (cres.rows || []).concat(cres.annules || []);
      var ids = {};
      closes.forEach(function (c) { if (c && c.bookingId) ids[c.bookingId] = 1; });
      return lireRdvs(db, Object.keys(ids)).then(function (rdvs) {
        if (gen !== S.gen) return;
        /* Seules les lignes rapprochées d'un close du mois, ou rangées sur le
           mois affiché, comptent : les mois voisins ne servent qu'à retrouver
           une ligne de setting décalée. */
        var a = analyser(closes, lignes, rdvs, S.host.noms);
        a.orphelines = a.orphelines.filter(function (l) { return l.mk === mk; });
        var errs = [];
        if (cres.erreur) errs.push(cres.erreur);
        if (cres.tronque) errs.push('liste des fiches gagnées tronquée');
        if (D.personsError) errs.push('fiches d’agenda : ' + D.personsError);
        if (lignes._erreurs && lignes._erreurs.length) errs.push('commissions : ' + lignes._erreurs.join(', '));
        S.data = a; S.rdvs = rdvs;
        S.erreur = errs.length ? 'Lecture incomplète — ' + errs.join(' · ') : null;
        peindre();
      });
    }).catch(function (e) {
      if (gen !== S.gen) return;
      S.erreur = 'Lecture impossible : ' + ((e && e.message) || 'erreur inconnue');
      S.data = { closes: [], orphelines: [] };
      peindre();
    });
  }

  /* ── Rendu ────────────────────────────────────────────────────────────── */
  function options(sel, avecAucun) {
    var h = avecAucun ? '<option value=""' + (sel ? '' : ' selected') + '>— aucun —</option>' : (sel ? '' : '<option value="" selected>— à choisir —</option>');
    var noms = S.host.noms || {}, vu = false;
    (S.host.choix || Object.keys(noms)).forEach(function (s) {
      if (s === sel) vu = true;
      h += '<option value="' + esc(s) + '"' + (s === sel ? ' selected' : '') + '>' + esc(nomDe(s)) + '</option>';
    });
    if (sel && !vu) h += '<option value="' + esc(sel) + '" selected>' + esc(nomDe(sel)) + '</option>';
    return h;
  }
  function cote(c, i, quoi) {
    var x = c[quoi], l = x.ligne;
    var h = '<select class="cc-sel" data-cc-sel="' + i + '" data-cc-quoi="' + quoi + '"' + (S.occupe || c.annule ? ' disabled' : '') + '>' + options(x.slug, quoi === 'setting') + '</select>';
    if (l) {
      h += '<div>' + esc(euro((Number(l.deal.comm) || 0) + (Number(l.deal.bonus) || 0))) + ' <span class="cc-mut">· ' + (l.deal.ok ? 'validée' : 'en attente') +
        (l.mk !== S.mk ? ' · rangée sur ' + esc(l.mk) : '') + (l.deal.auto ? '' : ' · saisie à la main') + '</span></div>';
    }
    var lib = x.texte || (x.etat === 'ok' ? 'ligne en place' : '');
    if (lib) h += '<div class="cc-pill cc-' + x.etat + '">' + (x.etat === 'ok' ? '✓ ' : x.etat === 'warn' ? '⚠ ' : x.etat === 'ko' ? '✕ ' : '') + esc(lib) + '</div>';
    if (x.fantome && !S.occupe) h += '<div><button type="button" class="cc-btn" style="margin-top:5px" data-cc-fantome="' + i + '">Retirer ce setter du close</button></div>';
    return h;
  }
  function peindre() {
    var el = boite();
    if (!el) return;
    styles();
    var d = S.data;
    var h = '<div class="cc-wrap"><div class="cc-head"><span class="cc-title">🔎 Contrôle des closings et des settings</span>';
    if (d) {
      var nA = d.closes.filter(function (c) { return c.alerte; }).length;
      h += '<button type="button" class="cc-btn' + (S.filtre === 'tous' ? ' on' : '') + '" data-cc-filtre="tous">Tous (' + d.closes.length + ')</button>' +
        '<button type="button" class="cc-btn' + (S.filtre === 'alerte' ? ' on' : '') + '" data-cc-filtre="alerte">À vérifier (' + nA + ')</button>';
    }
    h += '<button type="button" class="cc-btn" data-cc-act="recharger" style="margin-left:auto">↻ Actualiser</button>' +
      '<div class="cc-sub">Un close par ligne, daté du jour où le client est gagné. Change le nom dans une liste pour corriger : la ligne de commission suit (montant recalculé au barème de la personne), et le close aussi. Visible des admins seulement.</div></div>';
    if (S.erreur) h += '<div class="cc-err">⚠️ ' + esc(S.erreur) + '</div>';
    if (!d) h += '<div class="cc-msg">Lecture des closes, des RDV et des lignes de commission…</div>';
    else {
      var liste = d.closes.map(function (c, i) { return { c: c, i: i }; }).filter(function (x) { return S.filtre === 'tous' || x.c.alerte; });
      if (!liste.length) h += '<div class="cc-msg">' + (d.closes.length ? 'Rien à vérifier sur ce mois.' : 'Aucun close sur ce mois.') + '</div>';
      else {
        h += '<div class="cc-scroll"><table class="cc-table"><thead><tr><th>Date</th><th>Client</th><th>Canal</th><th>Closing</th><th>Setting</th></tr></thead><tbody>' +
          liste.map(function (x) {
            var c = x.c;
            return '<tr><td>' + esc(dateFr(c.day)) + '</td>' +
              '<td><button type="button" class="cc-link" data-cc-preuve="' + x.i + '" title="Voir les traces">' + esc(c.client) + '</button>' +
                (c.offre ? '<div class="cc-mut">' + esc(c.offre) + (c.subtype ? ' · ' + esc(c.subtype === 'pif' ? 'PIF' : 'mensualisé') : '') + '</div>' : '') +
                (c.annule ? '<div class="cc-pill cc-neutre">close annulé</div>' : '') + '</td>' +
              '<td>' + (c.sb ? 'Self Booking' : 'Setting') + (c.ecrit ? '<div class="cc-mut">setting écrit (IA)</div>' : '') + '</td>' +
              '<td>' + cote(c, x.i, 'closing') + '</td><td>' + cote(c, x.i, 'setting') + '</td></tr>';
          }).join('') + '</tbody></table></div>';
      }
      if (d.orphelines.length) {
        h += '<div class="cc-sec">Lignes de commission de ce mois sans close retrouvé (' + d.orphelines.length + ')</div><div class="cc-scroll"><table class="cc-table"><tbody>' +
          d.orphelines.map(function (l) {
            var dl = l.deal;
            return '<tr><td>' + esc(dl.date || '') + '</td><td>' + esc(dl.client || '') + '<div class="cc-mut">' + esc(dl.offre || '') + '</div></td><td>' + esc(dl.type || '') + '</td>' +
              '<td>' + esc(nomDe(l.slug)) + '</td><td>' + esc(euro((Number(dl.comm) || 0) + (Number(dl.bonus) || 0))) + ' <span class="cc-mut">· ' + (dl.ok ? 'validée' : 'en attente') +
              (dl.auto ? (dl.closeMonth && dl.closeMonth !== S.mk ? ' · close de ' + esc(dl.closeMonth) : '') : ' · saisie à la main') + '</span></td></tr>';
          }).join('') + '</tbody></table></div>' +
          '<div class="cc-msg">Normal pour un close d’un autre mois ou une ligne saisie à la main ; à regarder sinon. Ces lignes se corrigent depuis la fiche de la personne.</div>';
      }
    }
    h += '</div>';
    el.innerHTML = h;
  }

  /* ── Écritures ────────────────────────────────────────────────────────── */
  function refMois(db, slug, mk) { return db.collection('commissions').doc(slug).collection('mois').doc(mk); }

  /* quoi = 'closing' | 'setting' ; vers = slug ou '' (aucun, setting seulement) */
  function corriger(c, quoi, vers) {
    var db = S.host.db(), fb = root.firebase;
    var x = c[quoi], l = x.ligne, de = x.slug || '';
    var type = quoi === 'closing' ? 'Closing' : 'Setting';
    var rdv = (c.bookingId && S.rdvs && S.rdvs[c.bookingId]) || null;
    var cd = (rdv && rdv.closeData) || {};
    var offre = (l && l.deal.offre) || c.offre || cd.offre || 'BP 12';
    var subtype = quoi === 'closing' ? ((l && l.deal.subtype) || c.subtype || 'mensualise') : (c.sb ? 'selfBooking' : 'noBooking');
    var comm = vers ? S.host.comm(offre, type, subtype, vers) : 0;
    var bonus = vers ? S.host.bonus(offre, type, subtype, vers) : 0;
    var mkCible = l ? l.mk : S.mk;
    var moi = S.host.moi() || {};
    var maintenant = new Date().toISOString();

    var phrase = !vers
      ? 'Retirer la ligne de setting de ' + nomDe(de) + ' pour « ' + c.client + ' » (' + euro(Number(l.deal.comm) || 0) + ') ?\n\nPlus personne ne touchera de commission de setting sur ce close.'
      : (l ? 'Passer le ' + quoi + ' de « ' + c.client + ' » de ' + nomDe(de) + ' à ' + nomDe(vers) + ' ?'
           : 'Créer la ligne de ' + quoi + ' de « ' + c.client + ' » pour ' + nomDe(vers) + ' ?') +
        '\n\nMontant au barème de ' + nomDe(vers) + ' : ' + euro(comm + bonus) + (l ? ' (avant : ' + euro((Number(l.deal.comm) || 0) + (Number(l.deal.bonus) || 0)) + ')' : '') +
        '\nLa ligne repart « en attente » : à valider de nouveau.';
    if (!root.confirm(phrase + '\n\nLe close sera mis d’accord (Set NB, Close SB, Stats funnel).')) { peindre(); return; }

    var cle = (l && l.deal.dealKey) || (c.base + '_' + quoi);
    var trace = { de: de || null, a: vers || null, at: maintenant, par: moi.slug || moi.name || null };
    var nouvelle = vers ? (l
      ? Object.assign({}, l.deal, { comm: comm, bonus: bonus, ok: false, reattribue: trace })
      : { client: c.client, email: (rdv && rdv.prospect && rdv.prospect.email) || (c.lead && c.lead.email) || '', offre: offre, type: type, subtype: subtype,
          date: dateFr(c.day), contracteHT: 0, collecteHT: 0, comm: comm, bonus: bonus,
          notes: 'Créée depuis le contrôle des commissions (' + (quoi === 'closing' ? 'closing' : 'setting ' + (c.sb ? 'Self Booking' : 'No-Booking')) + ')',
          ok: false, auto: true, closeMonth: S.mk, shifted: false, bookingId: c.bookingId || null, leadId: c.leadId || null, dealKey: cle, reattribue: trace }) : null;
    if (nouvelle && quoi === 'closing' && !l) {
      nouvelle.contracteHT = Number(cd.contracte) || 0;
      nouvelle.collecteHT = Number(cd.collecte) || 0;
    }

    S.occupe = true; peindre();
    /* 1. La cible d'abord : en cas d'échec au milieu, la ligne est en double
          (visible ici, « 2 lignes pour ce close »), jamais perdue. */
    var p = Promise.resolve();
    if (vers) {
      p = db.runTransaction(function (tx) {
        var ref = refMois(db, vers, mkCible);
        return tx.get(ref).then(function (snap) {
          var deals = (snap.exists && snap.data().deals) || [];
          if (deals.some(function (d) { return d && d.dealKey === cle; })) throw new Error(nomDe(vers) + ' a déjà cette ligne sur ' + mkCible);
          deals.push(nouvelle);
          tx.set(ref, { deals: deals }, { merge: true });
        });
      });
    }
    p.then(function () {
      if (!l) return null;
      return db.runTransaction(function (tx) {
        var ref = refMois(db, de, l.mk);
        return tx.get(ref).then(function (snap) {
          var deals = (snap.exists && snap.data().deals) || [];
          var reste = deals.filter(function (d) { return !(d && d.dealKey === cle); });
          tx.set(ref, { deals: reste }, { merge: true });
        });
      });
    }).then(function () {
      /* 2. Trace (admin seul). */
      return db.collection('audit_log').add({
        type: 'commission_reattribution', quoi: quoi, client: c.client, dealKey: cle, bookingId: c.bookingId || null, leadId: c.leadId || null,
        de: de || null, a: vers || null, mois: mkCible, avant: l ? l.deal : null, apres: nouvelle,
        par: moi.slug || null, parNom: moi.name || null, at: fb.firestore.FieldValue.serverTimestamp()
      }).catch(function (e) { console.warn('[contrôle] trace non écrite :', e && e.message); });
    }).then(function () {
      /* 3. Le close est mis d'accord — l'ancienne valeur est gardée. */
      var champ = quoi === 'closing' ? 'closerSlug' : 'setterSlug';
      var jobs = [];
      if (rdv && rdv.closeData) {
        var up = {};
        up['closeData.' + champ] = vers || null;
        up['closeData.attributionAvant.' + champ] = rdv.closeData[champ] || null;
        up['closeData.attributionCorrigee'] = { par: moi.slug || null, at: maintenant };
        jobs.push(db.collection('bookings').doc(rdv.id).update(up));
      }
      if (c.leadId && c.lead && c.lead.closedData) {
        var ul = {};
        ul['closedData.' + champ] = vers || null;
        ul['closedData.attributionAvant.' + champ] = c.lead.closedData[champ] || null;
        ul['closedData.attributionCorrigee'] = { par: moi.slug || null, at: maintenant };
        jobs.push(db.collection('leads').doc(c.leadId).update(ul));
      }
      return Promise.all(jobs).catch(function (e) {
        root.alert('La ligne de commission est corrigée, mais le close n’a pas pu être mis d’accord : ' + ((e && e.message) || 'erreur') + '\nLes écrans de statistiques garderont l’ancien nom.');
      });
    }).then(function () {
      S.occupe = false;
      if (S.host.apresEcriture) S.host.apresEcriture();
      charger();
    }).catch(function (e) {
      S.occupe = false;
      root.alert('Correction non faite : ' + ((e && e.message) || 'erreur inconnue'));
      charger();
    });
  }

  /* Le close porte un setter que plus aucune ligne ne paie : on le retire du close. */
  function nettoyerFantome(c) {
    var db = S.host.db(), moi = S.host.moi() || {}, maintenant = new Date().toISOString();
    var rdv = (c.bookingId && S.rdvs && S.rdvs[c.bookingId]) || null;
    var jobs = [];
    if (rdv && rdv.closeData && rdv.closeData.setterSlug) {
      jobs.push(db.collection('bookings').doc(rdv.id).update({
        'closeData.setterSlug': null, 'closeData.attributionAvant.setterSlug': rdv.closeData.setterSlug,
        'closeData.attributionCorrigee': { par: moi.slug || null, at: maintenant }
      }));
    }
    if (c.leadId && c.lead && c.lead.closedData && c.lead.closedData.setterSlug) {
      jobs.push(db.collection('leads').doc(c.leadId).update({
        'closedData.setterSlug': null, 'closedData.attributionAvant.setterSlug': c.lead.closedData.setterSlug,
        'closedData.attributionCorrigee': { par: moi.slug || null, at: maintenant }
      }));
    }
    return Promise.all(jobs);
  }

  function surChange(ev) {
    var t = ev.target;
    if (!t || !t.getAttribute || t.getAttribute('data-cc-sel') == null || !S.data) return;
    var c = S.data.closes[Number(t.getAttribute('data-cc-sel'))];
    var quoi = t.getAttribute('data-cc-quoi');
    if (!c) return;
    var vers = t.value || '';
    if (vers === (c[quoi].slug || '')) return;
    if (!vers && !c[quoi].ligne) { peindre(); return; }
    if (!vers && quoi === 'closing') { root.alert('Un close a toujours un closer : choisis un nom.'); peindre(); return; }
    corriger(c, quoi, vers);
  }
  function surClic(ev) {
    var t = ev.target;
    if (!t || !t.closest) return;
    var b = t.closest('[data-cc-filtre]');
    if (b) { S.filtre = b.getAttribute('data-cc-filtre'); peindre(); return; }
    if (t.closest('[data-cc-act="recharger"]')) { charger(); return; }
    b = t.closest('[data-cc-fantome]');
    if (b && S.data) {
      var cf = S.data.closes[Number(b.getAttribute('data-cc-fantome'))];
      if (!cf) return;
      if (!root.confirm('Retirer « ' + nomDe(cf.setting.fantome) + ' » comme setter du close de « ' + cf.client + ' » ?\n\nAucune ligne de commission ne change : seuls Set NB, Close SB et le Stats funnel cessent de lui attribuer ce setting. L\u2019ancienne valeur est gardée.')) return;
      S.occupe = true; peindre();
      nettoyerFantome(cf).then(function () { S.occupe = false; charger(); })
        .catch(function (e) { S.occupe = false; root.alert('Non fait : ' + ((e && e.message) || 'erreur')); charger(); });
      return;
    }
    b = t.closest('[data-cc-preuve]');
    if (b && S.data && root.CommissionPreuve) {
      var c = S.data.closes[Number(b.getAttribute('data-cc-preuve'))];
      if (!c) return;
      var cote2 = c.setting.ligne ? c.setting : c.closing;
      var slug = cote2.slug || c.setting.attendu || c.closing.attendu || '';
      root.CommissionPreuve.ouvrir({
        deal: (cote2.ligne && cote2.ligne.deal) || { client: c.client, type: 'Setting', auto: true, leadId: c.leadId, bookingId: c.bookingId },
        membre: { slug: slug, name: nomDe(slug) }
      });
    }
  }

  /* host = { conteneur, db(), noms:{slug:nom}, choix:[slug] (bénéficiaires
             proposés), comm(offre,type,subtype,slug), bonus(…), moi(),
             apresEcriture() } ;  mk = 'AAAA-MM' */
  function afficher(host, mk) {
    S.host = host;
    var el = boite();
    if (!el) return;
    if (!el._ccBranche) {
      el._ccBranche = true;
      el.addEventListener('change', surChange);
      el.addEventListener('click', surClic);
    }
    if (S.mk === mk && S.data && !S.aRecharger) { peindre(); return; }
    S.mk = mk; S.aRecharger = false;
    charger();
  }
  function invalider() { S.aRecharger = true; }

  return { afficher: afficher, invalider: invalider, analyser: analyser, nettoyerFantome: nettoyerFantome };
}));
