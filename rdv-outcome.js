/* ═══════════════════════════════════════════════════════════════════════════
   rdv-outcome.js — MODALE « RÉSULTAT DU RDV » PARTAGÉE (refonte 07/2026)
   ─────────────────────────────────────────────────────────────────────────
   Une seule UI pour statuer un RDV depuis n'importe quelle page :
   sales-rdv.html, sales-leads.html (fiche Leads Live), sales-contact.html
   (fiche CRM), booking-admin.html.

   API :
     RdvOutcome.open(booking, opts)
        booking : doc bookings complet ({id, ...data})
        opts    : { preselect: 'close'|..., typeMap, onDone(result) }
     RdvOutcome.chip(booking)        → HTML badge du résultat (ou à statuer)
     RdvOutcome.openReschedule(booking, opts) → replanification directe
     « Replanifié » propose : nouveau créneau (agenda) OU RDV déjà reposé à
     rattacher (AlteoreFlow.linkReschedule, 14/10/2026).

   Dépend de : alteore-flow.js (AlteoreFlow), firebase compat, nav.js
   (TEAM_MEMBERS_LIST pour les sélecteurs closer/setter).
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var CSS = [
    '#rvoBg{position:fixed;inset:0;background:rgba(3,5,14,.72);backdrop-filter:blur(6px);z-index:99990;display:none;align-items:flex-start;justify-content:center;padding:4vh 16px;overflow-y:auto}',
    '#rvoBg.show{display:flex}',
    '.rvo{background:var(--bg2,#0e111c);border:1px solid var(--border,rgba(148,163,214,.14));border-radius:18px;max-width:560px;width:100%;box-shadow:0 24px 80px rgba(0,0,0,.55);font-family:var(--fb,"Plus Jakarta Sans",system-ui,sans-serif);color:var(--text,#eef0f8);overflow:hidden;animation:rvoIn .18s ease}',
    '@keyframes rvoIn{from{transform:translateY(10px);opacity:0}to{transform:none;opacity:1}}',
    '.rvo-head{padding:18px 20px 14px;border-bottom:1px solid var(--border,rgba(148,163,214,.12));display:flex;align-items:center;gap:12px}',
    '.rvo-head-ico{width:42px;height:42px;border-radius:12px;display:flex;align-items:center;justify-content:center;font-size:20px;background:rgba(91,124,250,.14);border:1px solid rgba(91,124,250,.3);flex:none}',
    '.rvo-head-t{font-size:16px;font-weight:800;font-family:var(--fh,inherit)}',
    '.rvo-head-s{font-size:12px;color:var(--muted,#8f97b2);margin-top:2px;display:flex;gap:6px;flex-wrap:wrap;align-items:center}',
    '.rvo-close{margin-left:auto;background:none;border:none;color:var(--muted,#8f97b2);font-size:20px;cursor:pointer;padding:4px 8px;border-radius:8px}',
    '.rvo-close:hover{color:var(--text,#fff);background:rgba(148,163,214,.1)}',
    '.rvo-sbchip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:10px;font-weight:800;letter-spacing:.4px;text-transform:uppercase}',
    '.rvo-sbchip.sb{background:rgba(251,191,36,.13);color:#fbbf24;border:1px solid rgba(251,191,36,.35)}',
    '.rvo-sbchip.nb{background:rgba(167,139,250,.13);color:#a78bfa;border:1px solid rgba(167,139,250,.35)}',
    '.rvo-body{padding:16px 20px 20px}',
    '.rvo-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:8px;margin-bottom:14px}',
    '.rvo-opt{background:var(--bg3,#151928);border:1px solid var(--border,rgba(148,163,214,.14));border-radius:12px;padding:10px 8px;cursor:pointer;text-align:center;transition:all .13s;font-family:inherit;color:var(--text,#eef0f8)}',
    '.rvo-opt:hover{border-color:var(--rvo-c,rgba(148,163,214,.4));transform:translateY(-1px)}',
    '.rvo-opt.sel{border-color:var(--rvo-c);background:color-mix(in srgb,var(--rvo-c) 12%,transparent);box-shadow:0 0 0 1px var(--rvo-c) inset}',
    '.rvo-opt .i{font-size:19px;display:block}',
    '.rvo-opt .l{font-size:11.5px;font-weight:700;margin-top:4px;display:block}',
    '.rvo-desc{font-size:12px;color:var(--muted,#8f97b2);min-height:16px;margin-bottom:12px}',
    '.rvo-panel{background:var(--bg3,#151928);border:1px solid var(--border,rgba(148,163,214,.12));border-radius:14px;padding:14px;margin-bottom:14px;display:none}',
    '.rvo-panel.show{display:block}',
    '.rvo-frow{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px}',
    '.rvo-frow.single{grid-template-columns:1fr}',
    '.rvo-f label{display:block;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted,#8f97b2);margin-bottom:4px}',
    '.rvo-f input,.rvo-f select,.rvo-f textarea{width:100%;box-sizing:border-box;background:var(--bg,#07080f);border:1px solid var(--border,rgba(148,163,214,.16));border-radius:9px;color:var(--text,#eef0f8);padding:9px 10px;font-size:13px;font-family:inherit;outline:none}',
    '.rvo-f input:focus,.rvo-f select:focus,.rvo-f textarea:focus{border-color:rgba(91,124,250,.55)}',
    '.rvo-f textarea{resize:vertical;min-height:56px}',
    '.rvo-commprev{display:flex;gap:14px;align-items:center;background:rgba(52,211,153,.07);border:1px dashed rgba(52,211,153,.3);border-radius:10px;padding:9px 12px;font-size:12px;margin-top:2px}',
    '.rvo-commprev b{font-family:var(--fm,ui-monospace,monospace);font-size:13px;color:#34d399}',
    '.rvo-radio{display:flex;gap:8px}',
    '.rvo-radio button{flex:1;background:var(--bg,#07080f);border:1px solid var(--border,rgba(148,163,214,.16));color:var(--muted,#8f97b2);border-radius:9px;padding:8px;font-size:12px;font-weight:700;cursor:pointer;font-family:inherit}',
    '.rvo-radio button.sel{border-color:rgba(91,124,250,.6);color:var(--text,#fff);background:rgba(91,124,250,.12)}',
    '.rvo-actions{display:flex;justify-content:flex-end;gap:8px}',
    /* RDV pas encore commencé : avertissement avant un résultat « tenu » (26/10/2026) */
    '.rvo-fwarn{background:rgba(251,191,36,.08);border:1px solid rgba(251,191,36,.35);border-radius:12px;padding:12px 14px;margin-bottom:12px;font-size:12.5px;line-height:1.5;color:var(--text,#eef0f8)}',
    '.rvo-fwarn b{color:#fbbf24}',
    '.rvo-fwarn-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}',
    /* Replanifié : nouveau créneau OU RDV déjà reposé à rattacher (14/10/2026) */
    '.rvo-cand-list{display:flex;flex-direction:column;gap:6px;margin-top:10px;max-height:260px;overflow-y:auto}',
    '.rvo-cand{display:flex;align-items:center;gap:10px;text-align:left;background:var(--bg,#07080f);border:1px solid var(--border,rgba(148,163,214,.16));border-radius:10px;padding:9px 11px;cursor:pointer;font-family:inherit;color:var(--text,#eef0f8);width:100%}',
    '.rvo-cand:hover{border-color:rgba(167,139,250,.45)}',
    '.rvo-cand.sel{border-color:#a78bfa;background:rgba(167,139,250,.12);box-shadow:0 0 0 1px #a78bfa inset}',
    '.rvo-cand-main{flex:1;min-width:0}',
    '.rvo-cand-t{font-size:13px;font-weight:700}',
    '.rvo-cand-s{font-size:11px;color:var(--muted,#8f97b2);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.rvo-cand-empty{font-size:12px;color:var(--muted,#8f97b2);padding:10px 2px}',
    '.rvo-btn{background:var(--bg3,#151928);border:1px solid var(--border,rgba(148,163,214,.16));color:var(--text,#eef0f8);border-radius:10px;padding:10px 16px;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit;transition:all .13s}',
    '.rvo-btn:hover{border-color:rgba(148,163,214,.35)}',
    '.rvo-btn.primary{background:linear-gradient(135deg,rgba(91,124,250,.28),rgba(91,124,250,.14));border-color:rgba(91,124,250,.5);color:#c3cdff}',
    '.rvo-btn.primary:hover{box-shadow:0 6px 18px rgba(91,124,250,.25)}',
    '.rvo-btn:disabled{opacity:.5;cursor:not-allowed}',
    '.rvo-btn.danger{border-color:rgba(239,68,68,.35);color:#fca5a5}',
    '.rvo-btn.danger:hover{background:rgba(239,68,68,.1);border-color:rgba(239,68,68,.55)}',
    '.rvo-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 9px;border-radius:999px;font-size:10.5px;font-weight:800;letter-spacing:.3px;white-space:nowrap;border:1px solid}',
    '#rvoToast{position:fixed;bottom:26px;left:50%;transform:translateX(-50%) translateY(80px);background:var(--bg3,#151928);border:1px solid var(--border,rgba(148,163,214,.25));color:var(--text,#eef0f8);padding:11px 18px;border-radius:12px;font-size:13px;font-weight:600;z-index:99999;opacity:0;transition:all .25s;box-shadow:0 14px 40px rgba(0,0,0,.5);font-family:var(--fb,system-ui)}',
    '#rvoToast.show{opacity:1;transform:translateX(-50%) translateY(0)}',
    /* Iframe replanification */
    '#rvoReschedBg{position:fixed;inset:0;background:rgba(3,5,14,.8);z-index:99995;display:none;align-items:center;justify-content:center;padding:20px}',
    '#rvoReschedBg.show{display:flex}',
    '.rvo-resched{background:var(--bg2,#0e111c);border:1px solid var(--border,rgba(148,163,214,.16));border-radius:16px;width:min(1040px,96vw);height:min(760px,92vh);display:flex;flex-direction:column;overflow:hidden}',
    '.rvo-resched-head{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid var(--border,rgba(148,163,214,.12));font-size:13px;font-weight:700;font-family:var(--fb,system-ui);color:var(--text,#eef0f8)}',
    '.rvo-resched iframe{flex:1;border:none;width:100%;background:#fff}',
    'body.light-theme .rvo,body.light-theme .rvo-panel,body.light-theme .rvo-opt{background:#fff;color:#111827}',
    'body.light-theme .rvo-f input,body.light-theme .rvo-f select,body.light-theme .rvo-f textarea{background:#f8fafc;color:#111827}'
  ].join('\n');

  var state = { booking: null, lead: null, outcome: null, opts: {}, personsMap: null, saving: false, resched: null, futureAck: false };

  function esc(s) { if (s == null) return ''; return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
  function $(id) { return document.getElementById(id); }

  /* Styles injectés dès le chargement : RdvOutcome.chip() est utilisé par
     les listes (RDV, fiches) avant la première ouverture de la modale. */
  function ensureStyles() {
    if (document.getElementById('rvoStyles')) return;
    var st = document.createElement('style');
    st.id = 'rvoStyles';
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }
  ensureStyles();

  function ensureDom() {
    if ($('rvoBg')) return;
    ensureStyles();

    var wrap = document.createElement('div');
    wrap.id = 'rvoBg';
    wrap.innerHTML =
      '<div class="rvo">' +
        '<div class="rvo-head">' +
          '<div class="rvo-head-ico">🎯</div>' +
          '<div><div class="rvo-head-t">Résultat du RDV</div><div class="rvo-head-s" id="rvoSub"></div></div>' +
          '<button class="rvo-close" id="rvoX">✕</button>' +
        '</div>' +
        '<div class="rvo-body">' +
          '<div class="rvo-grid" id="rvoGrid"></div>' +
          '<div class="rvo-desc" id="rvoDesc"></div>' +
          '<div class="rvo-panel" id="rvoPanel"></div>' +
          '<div class="rvo-actions">' +
            '<button class="rvo-btn danger" id="rvoReset" style="display:none" title="Effacer le résultat et remettre le RDV à statuer">↩︎ Réinitialiser</button>' +
            '<div style="flex:1"></div>' +
            '<button class="rvo-btn" id="rvoCancel">Annuler</button>' +
            '<button class="rvo-btn primary" id="rvoOk" disabled>Enregistrer</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);

    var toast = document.createElement('div');
    toast.id = 'rvoToast';
    document.body.appendChild(toast);

    var rb = document.createElement('div');
    rb.id = 'rvoReschedBg';
    rb.innerHTML =
      '<div class="rvo-resched">' +
        '<div class="rvo-resched-head">📅 Replanifier le RDV — choisis un nouveau créneau' +
          '<button class="rvo-close" id="rvoReschedX" style="margin-left:auto">✕</button></div>' +
        '<iframe id="rvoReschedIframe" src="about:blank"></iframe>' +
      '</div>';
    document.body.appendChild(rb);

    wrap.addEventListener('click', function (e) { if (e.target === wrap) close(); });
    $('rvoX').addEventListener('click', close);
    $('rvoCancel').addEventListener('click', close);
    $('rvoOk').addEventListener('click', confirmOutcome);
    $('rvoReset').addEventListener('click', resetOutcome);
    $('rvoReschedX').addEventListener('click', closeResched);
    rb.addEventListener('click', function (e) { if (e.target === rb) closeResched(); });

    /* Roster équipe chargé après ouverture → reconstruit les sélecteurs */
    window.addEventListener('team-members-loaded', function () { refreshSelectsOnly(); });

    /* Confirmation de replanification en provenance de booking.html */
    window.addEventListener('message', function (e) {
      var d = e.data || {};
      if (d.type !== 'booking_confirmed' || !d.rescheduledFromId) return;
      if (!state.booking || d.rescheduledFromId !== state.booking.id) return;
      closeResched();
      toastMsg('📅 RDV replanifié au ' + (d.date ? d.date.split('-').reverse().join('/') : '') + ' à ' + (d.time || ''));
      var cb = state.opts && state.opts.onDone;
      var res = { ok: true, outcome: 'replanifie', rescheduledToId: d.bookingId || null };
      state.booking = null;
      if (typeof cb === 'function') cb(res);
    });
  }

  function toastMsg(msg) {
    var t = $('rvoToast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(window.__rvoToastTo);
    window.__rvoToastTo = setTimeout(function () { t.classList.remove('show'); }, 3500);
  }

  function membersOptions(selected, withNone, noneLabel) {
    /* ÉQUIPE SALES uniquement (setter/closer/closer_setter actifs, membres
       partis exclus) — jamais d'admin, de coach ni de CSM dans les
       commissions. Source unique : AlteoreFlow.salesMembers(). */
    var AF = window.AlteoreFlow;
    var list = AF ? AF.salesMembers() : (window.TEAM_MEMBERS_LIST || []).filter(function (m) { return m && m.slug && m.active !== false; });
    var h = withNone ? '<option value=""' + (!selected ? ' selected' : '') + '>' + esc(noneLabel || '— aucun —') + '</option>' : '';
    list.forEach(function (m) {
      var name = m.shortName || m.displayName || m.slug;
      h += '<option value="' + esc(m.slug) + '"' + (m.slug === selected ? ' selected' : '') + '>' + esc(name) + '</option>';
    });
    if (selected && !list.some(function (m) { return m.slug === selected; })) {
      h += '<option value="' + esc(selected) + '" selected>' + esc(selected) + '</option>';
    }
    return h;
  }

  function bookingName(b) {
    var p = b.prospect || {};
    return ((p.prenom || '') + ' ' + (p.nom || '')).trim() || p.email || (state.lead && state.lead.nom) || 'Prospect';
  }

  /* « · prospect » / « · équipe » sur la puce Annulé — origine normalisée par
     AlteoreFlow.cancellationInfo (bloc cancellation ou champs historiques). */
  function cancelOriginSuffix(b) {
    var AF = window.AlteoreFlow;
    if (!AF || !AF.cancellationInfo || !b || b.rescheduled === true) return '';
    var i = AF.cancellationInfo(b);
    if (!i || !i.origin) return '';
    return i.kind === 'non_honore' ? ' · non honoré équipe' : i.origin === 'equipe' ? ' · équipe' : i.origin === 'prospect' ? ' · prospect' : ' · système';
  }

  function chip(b) {
    var AF = window.AlteoreFlow;
    if (b && b.outcome && AF && AF.OUTCOMES[b.outcome]) {
      var o = AF.OUTCOMES[b.outcome];
      return '<span class="rvo-chip" style="color:' + o.color + ';border-color:' + o.color + '55;background:' + o.color + '1c">' + o.icon + ' ' + o.label + (b.outcome === 'annule' ? cancelOriginSuffix(b) : '') + '</span>';
    }
    if (!b) return '';
    if (b.status === 'cancelled') return '<span class="rvo-chip" style="color:#ef4444;border-color:#ef444455;background:#ef44441c">🔴 Annulé' + cancelOriginSuffix(b) + '</span>';
    if (b.status === 'no_show') return '<span class="rvo-chip" style="color:#fbbf24;border-color:#fbbf2455;background:#fbbf241c">👻 No-show</span>';
    if (b.status === 'completed') return '<span class="rvo-chip" style="color:#34d399;border-color:#34d39955;background:#34d3991c">✅ Tenu</span>';
    var past = isPastBooking(b);
    if (past) return '<span class="rvo-chip" style="color:#fbbf24;border-color:#fbbf2455;background:#fbbf241c">⏳ À statuer</span>';
    return '<span class="rvo-chip" style="color:#8f97b2;border-color:#8f97b255;background:#8f97b21c">🔒 À venir</span>';
  }

  function isPastBooking(b) {
    if (!b || !b.date || !b.time) return false;
    var d = new Date(b.date + 'T' + b.time + ':00');
    if (isNaN(d)) return false;
    return Date.now() > d.getTime() + (b.duration || 30) * 60000;
  }

  /* ── RDV PAS ENCORE COMMENCÉ (26/10/2026) ──
     Incident du 25/10 : 4 RDV d'un bot statués « Disqua » / « Non close »
     avant même leur heure. Ces résultats valent « RDV tenu » (status
     completed) : l'événement Google reste dans l'agenda du closer, les
     rappels SMS / e-mail partent, le RDV compte comme tenu dans les stats.
     Seul « Annulé » libère l'agenda. Avertissement — pas de blocage : un
     RDV avancé de façon informelle reste statuable. */
  var FUTURE_WARN = { non_close: 1, offre: 1, disqualifie: 1, no_show: 1 };

  /* Début du RDV en ms, b.date / b.time lus en heure de Paris quel que soit
     le fuseau de l'appareil (setter à l'étranger). */
  function bookingStartMs(b) {
    if (!b || !b.date || !b.time) return NaN;
    var p = String(b.date).split('-'), t = String(b.time).split(':');
    var guess = Date.UTC(+p[0], +p[1] - 1, +p[2], +t[0], +t[1] || 0);
    if (isNaN(guess)) return NaN;
    var o = {};
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(guess)).forEach(function (x) { o[x.type] = x.value; });
    var asParis = Date.UTC(+o.year, +o.month - 1, +o.day, o.hour === '24' ? 0 : +o.hour, +o.minute);
    return guess - (asParis - guess);
  }
  function isFutureBooking(b) {
    var ms = bookingStartMs(b);
    return !isNaN(ms) && Date.now() < ms;
  }

  function showFutureWarn(k) {
    var AF = window.AlteoreFlow;
    var panel = $('rvoPanel');
    var old = $('rvoFutureWarn');
    if (old) old.parentNode.removeChild(old);
    var lbl = AF.OUTCOMES[k] ? AF.OUTCOMES[k].label : k;
    var box = document.createElement('div');
    box.id = 'rvoFutureWarn';
    box.className = 'rvo-fwarn';
    box.innerHTML =
      '⚠️ <b>Ce RDV n’a pas encore eu lieu.</b> « ' + esc(lbl) + ' » le compte comme tenu : il <b>restera dans l’agenda</b> du closer, '
      + 'les rappels continueront de partir vers le prospect, et il comptera comme RDV tenu dans les stats. '
      + 'Pour le retirer des agendas, il faut l’annuler.'
      + '<div class="rvo-fwarn-acts">'
      + '<button type="button" class="rvo-btn danger" data-fw="cancel">🔴 Annuler le RDV à la place</button>'
      + '<button type="button" class="rvo-btn" data-fw="force">Enregistrer quand même</button>'
      + '</div>';
    box.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-fw]');
      if (!btn) return;
      if (btn.getAttribute('data-fw') === 'force') {
        state.futureAck = true;
        confirmOutcome();
        return;
      }
      /* Bascule sur « Annulé » par l'équipe, en reprenant la note saisie
         comme raison (obligatoire côté équipe). */
      var noteEl = $('rvoNote');
      var note = noteEl ? noteEl.value.trim() : '';
      selectOutcome('annule');
      var eq = document.querySelector('#rvoCancelBy button[data-v="equipe"]');
      if (eq) eq.click();
      var n2 = $('rvoNote');
      if (n2 && note) n2.value = note;
      if (n2) n2.focus();
    });
    panel.insertBefore(box, panel.firstChild);
    panel.className = 'rvo-panel show';
  }

  /* ── Ouverture ── */
  function open(booking, opts) {
    var AF = window.AlteoreFlow;
    if (!AF) { alert('alteore-flow.js manquant'); return; }
    ensureDom();
    /* ── GARDE-FOU PÉRIMÈTRE (validé Adrien 07/2026) ──
       Le résultat d'appel ne s'applique QU'AUX RDV setting/closing.
       Coaching / csm_manual / clientId / skipLeadCreation → refus net :
       pas d'outcome, pas de propagation fiche, pas de commission. */
    if (AF.classifyBooking(booking, (opts && opts.typeMap) || {}) === 'excluded') {
      toastMsg('🎓 RDV coaching / client — hors périmètre Setting & Sales, pas de résultat d\'appel ici.');
      return;
    }
    state.booking = booking;
    state.opts = opts || {};
    state.outcome = null;
    state.lead = null;
    state.saving = false;
    state.resched = null;
    state.futureAck = false;

    var sb = AF.isSB(booking, state.opts.typeMap);
    var dateFr = booking.date ? booking.date.split('-').reverse().join('/') : '';
    $('rvoSub').innerHTML =
      '<strong style="color:var(--text,#fff)">' + esc(bookingName(booking)) + '</strong>' +
      '<span>·</span><span>' + esc(dateFr) + ' à ' + esc(booking.time || '') + '</span>' +
      '<span>·</span><span>' + esc(booking.typeLabel || booking.typeName || booking.type || 'RDV') + '</span>' +
      '<span class="rvo-sbchip ' + (sb ? 'sb' : 'nb') + '">' + (sb ? 'Self Booking' : 'Setting NB') + '</span>';

    /* Réinitialiser n'a de sens que si un résultat existe déjà — et jamais
       sur un RDV replanifié par l'agenda (son remplaçant dépend de la
       chaîne). Un rattachement « déjà reposé » se défait, lui. */
    var resetBtn = $('rvoReset');
    resetBtn.style.display = (booking.outcome && (!booking.rescheduledToId || booking.rescheduleLinked === true)) ? '' : 'none';
    resetBtn.disabled = false;
    resetBtn.textContent = '↩︎ Réinitialiser';

    renderGrid();
    $('rvoPanel').className = 'rvo-panel';
    $('rvoPanel').innerHTML = '';
    $('rvoDesc').textContent = 'Choisis le résultat de l’appel — tout se propage automatiquement (fiche, rapports, tunnel' + (sb ? ', commissions' : ', commissions') + ').';
    $('rvoOk').disabled = true;
    $('rvoBg').classList.add('show');

    /* Charge le lead (setter attribué) + la map des experts en parallèle.
       À l'arrivée : on ne RE-REND PAS le panneau (l'utilisateur peut être en
       train de saisir) — on met seulement à jour les sélecteurs closer/setter
       s'ils sont encore sur leur valeur par défaut. */
    if (booking.leadId) {
      firebase.firestore().collection('leads').doc(booking.leadId).get().then(function (s) {
        if (s.exists) { state.lead = s.data(); state.lead.id = s.id; refreshSelectsOnly(); }
      }).catch(function () {});
    }
    if (!state.personsMap) {
      AF.loadPersonsMap().then(function (map) { state.personsMap = map; refreshSelectsOnly(); });
    }
    /* typeMap absent (ex : booking-admin) → chargé ici pour que SB/NB soit
       juste même sur un vieux booking sans champ source (type isSetterOnly),
       et pour attraper un RDV coaching détectable uniquement via son type. */
    if (!state.opts.typeMap) {
      AF.loadTypeMap().then(function (m) {
        if (!state.booking || state.booking.id !== booking.id) return;
        state.opts.typeMap = m || {};
        if (AF.classifyBooking(state.booking, state.opts.typeMap) === 'excluded') {
          close();
          toastMsg('🎓 RDV coaching / client — hors périmètre Setting & Sales, résultat d\'appel annulé.');
          return;
        }
        var sb2 = AF.isSB(state.booking, state.opts.typeMap);
        var chipEl = document.querySelector('#rvoSub .rvo-sbchip');
        if (chipEl) {
          chipEl.className = 'rvo-sbchip ' + (sb2 ? 'sb' : 'nb');
          chipEl.textContent = sb2 ? 'Self Booking' : 'Setting NB';
        }
        if (state.outcome === 'close') updateCommPrev();
      });
    }

    if (state.opts.preselect && AF.OUTCOMES[state.opts.preselect]) selectOutcome(state.opts.preselect);
  }

  function close() {
    var bg = $('rvoBg');
    if (bg) bg.classList.remove('show');
    state.booking = null;
    state.outcome = null;
    state.resched = null;
  }

  function renderGrid() {
    var AF = window.AlteoreFlow;
    var h = '';
    AF.OUTCOME_ORDER.forEach(function (k) {
      var o = AF.OUTCOMES[k];
      var sel = state.outcome === k;
      var cur = state.booking && state.booking.outcome === k;
      h += '<button type="button" class="rvo-opt' + (sel ? ' sel' : '') + '" style="--rvo-c:' + o.color + '" data-outcome="' + k + '">' +
        '<span class="i">' + o.icon + '</span><span class="l">' + o.label + (cur ? ' ✓' : '') + '</span></button>';
    });
    var grid = $('rvoGrid');
    grid.innerHTML = h;
    grid.querySelectorAll('.rvo-opt').forEach(function (btn) {
      btn.addEventListener('click', function () { selectOutcome(btn.getAttribute('data-outcome')); });
    });
  }

  function selectOutcome(k) {
    var AF = window.AlteoreFlow;
    state.outcome = k;
    state.futureAck = false;
    renderGrid();
    $('rvoDesc').textContent = AF.OUTCOMES[k].desc;

    if (k === 'replanifie') {
      /* Deux chemins (14/10/2026) :
         · nouveau créneau → agenda booking.html?reschedule= (crée le nouveau
           RDV, même source SB/NB, même lead, ancien en `replanifie`) ;
         · déjà reposé → on rattache un RDV existant du prospect
           (AlteoreFlow.linkReschedule). */
      state.resched = { mode: null, list: null, selId: null };
      renderPanel();
      $('rvoOk').disabled = true;
      return;
    }
    if (k === 'close' && window.CloseWizard) {
      /* Refonte 14/07 : le close passe par les CARTES enchaînées (contrat →
         PIF/MENS → SB/NB → encaissé → confirmation). Plus de formulaire ici :
         closer/setter résolus automatiquement, montants = encaissé déclaré,
         la vérité du cash reste le module Paiements. */
      var bk = state.booking, ld = state.lead, cb0 = state.opts.onDone;
      var tm = state.opts.typeMap;
      tm = (tm && Object.keys(tm).length) ? tm : null; /* {} en attente de fetch → le wizard recharge */
      close();
      window.CloseWizard.open({
        booking: bk, typeMap: tm, lead: ld, leadId: bk.leadId || null,
        onDone: function (res) { if (typeof cb0 === 'function') cb0({ ok: true, outcome: 'close', result: res }); }
      });
      return;
    }
    renderPanel();
    $('rvoOk').disabled = false;
  }

  /* Met à jour les sélecteurs closer/setter quand les données asynchrones
     (lead, experts, roster équipe) arrivent — sans re-render le panneau
     (l'utilisateur peut être en train de saisir). Reconstruit les OPTIONS
     depuis le roster en préservant la valeur courante. */
  function refreshSelectsOnly() {
    if (state.outcome !== 'close' || !state.booking) return;
    var selC = $('rvoCloser'), selS = $('rvoSetter');
    if (selS && lockedSetter()) {
      applySetterLock(selS);
    } else if (selS && document.activeElement !== selS) {
      var curS = selS.value;
      selS.innerHTML = membersOptions(curS || prefillSetter(), true, '— aucun (pas de commission setting) —');
    }
    if (selC && document.activeElement !== selC) {
      var curC = selC.dataset.touched ? selC.value : (selC.value || prefillCloser());
      selC.innerHTML = membersOptions(curC || prefillCloser(), true, '— aucun —');
    }
  }

  /* ── Panneaux par résultat ── */
  function prefillCloser() {
    var AF = window.AlteoreFlow;
    var b = state.booking || {};
    if (b.closeData && b.closeData.closerSlug && AF.isSalesMember(b.closeData.closerSlug)) return b.closeData.closerSlug;
    if (state.personsMap && b.personId && state.personsMap[b.personId]) {
      var fu = state.personsMap[b.personId].firebaseUid;
      var m = fu ? AF.memberByFirebaseUid(fu) : null;
      if (m && AF.isSalesMember(m.slug)) return m.slug;
    }
    var meM = AF.me();
    /* Jamais de slug fallback email ni de membre hors équipe sales : une
       commission écrite sous un slug inconnu serait invisible. */
    if (meM && meM.resolved !== false && AF.isSalesMember(meM.slug)) return meM.slug;
    var sales = AF.salesMembers();
    return sales.length === 1 ? sales[0].slug : '';
  }
  /* Setter verrouillé 🔒 de la fiche (18/09/2026) : il prime sur tout — le
     sélecteur est forcé dessus et désactivé, sinon le verrou de la fiche se
     contournerait en un clic au moment du close. */
  function lockedSetter() {
    if (setterGone()) return '';
    return (state.lead && state.lead.setterSlug) ? String(state.lead.setterSlug) : '';
  }
  /* Setter parti (10/10/2026) : fiche settée par un membre parti, ou RDV posé
     par lui → aucune commission Setting. Sélecteur forcé sur « aucun » et
     verrouillé, sinon le repli prefillSetter la donnerait au repreneur. */
  function setterGone() {
    var AF = window.AlteoreFlow;
    return !!(AF && AF.departedSetter && AF.departedSetter(state.lead, state.booking));
  }
  function applySetterLock(sel) {
    if (sel && setterGone()) {
      sel.innerHTML = membersOptions('', true, '— aucun (setter parti : pas de commission setting) —');
      sel.value = '';
      sel.disabled = true;
      sel.title = 'Fiche settée par un membre parti — pas de commission Setting';
      return;
    }
    var ls = lockedSetter();
    if (!sel || !ls) return;
    sel.innerHTML = membersOptions(ls, true, '— aucun (pas de commission setting) —');
    sel.value = ls;
    sel.disabled = true;
    sel.title = 'Setter verrouillé sur la fiche du lead — non modifiable';
  }
  function prefillSetter() {
    var AF = window.AlteoreFlow;
    var b = state.booking || {};
    if (lockedSetter()) return lockedSetter();
    if (setterGone()) return '';
    if (b.closeData && b.closeData.setterSlug && AF.isSalesMember(b.closeData.setterSlug)) return b.closeData.setterSlug;
    if (b.bookedBySlug && AF.isSalesMember(b.bookedBySlug)) return b.bookedBySlug;
    if (state.lead && state.lead.setterSlug && AF.isSalesMember(state.lead.setterSlug)) return state.lead.setterSlug;
    /* 30/11/2026 (décision Adrien) : plus de préremplissage sur le gestionnaire
       de la fiche — sans setter désigné ni poseur du RDV, « aucun ». Le closer
       peut toujours choisir un setter à la main s'il y en a vraiment un. */
    return '';
  }

  function renderPanel() {
    var AF = window.AlteoreFlow;
    var k = state.outcome;
    var panel = $('rvoPanel');
    if (!k) { panel.className = 'rvo-panel'; return; }
    if (k === 'replanifie') { renderReschedPanel(panel); return; }
    var b = state.booking || {};
    var cd = b.closeData || {};
    var h = '';

    if (k === 'close') {
      /* Valeur = clé stockée ('BP 12', 'Elite'…) ; libellé = nomenclature
         du 14/10/2026 (Business Phénix BP / Elite Phénix EP). */
      var OFFRE_LBL = { 'BP 12': 'Business Phénix (BP)', 'Elite': 'Elite Phénix (EP)' };
      var offres = AF.OFFRES.map(function (o) { return '<option value="' + o + '"' + ((cd.offre || 'BP 12') === o ? ' selected' : '') + '>' + (OFFRE_LBL[o] || o) + '</option>'; }).join('');
      var paiements = AF.PAIEMENTS.map(function (p) { return '<option value="' + p.key + '"' + (cd.paiement === p.key ? ' selected' : '') + '>' + p.label + '</option>'; }).join('');
      h +=
        '<div class="rvo-frow">' +
          '<div class="rvo-f"><label>Offre</label><select id="rvoOffre">' + offres + '</select></div>' +
          '<div class="rvo-f"><label>Règlement</label><select id="rvoSubtype">' +
            '<option value="mensualise"' + (cd.subtype !== 'pif' ? ' selected' : '') + '>Mensualisé</option>' +
            '<option value="pif"' + (cd.subtype === 'pif' ? ' selected' : '') + '>PIF (comptant)</option>' +
          '</select></div>' +
        '</div>' +
        '<div class="rvo-frow">' +
          '<div class="rvo-f"><label>Contracté € HT</label><input type="number" id="rvoContracte" min="0" step="1" value="' + (cd.contracte != null ? cd.contracte : 6000) + '"/></div>' +
          '<div class="rvo-f"><label>Collecté € HT</label><input type="number" id="rvoCollecte" min="0" step="0.01" value="' + (cd.collecte != null ? cd.collecte : '') + '" placeholder="0"/></div>' +
        '</div>' +
        '<div class="rvo-frow">' +
          '<div class="rvo-f"><label>Paiement (carte…)</label><select id="rvoPaiement"><option value="">— non précisé —</option>' + paiements + '</select></div>' +
          '<div class="rvo-f"><label>Closer (commission Closing)</label><select id="rvoCloser">' + membersOptions(prefillCloser(), true, '— aucun —') + '</select></div>' +
        '</div>' +
        '<div class="rvo-frow">' +
          '<div class="rvo-f"><label>Setter (commission Setting ' + (AF.isSB(b, state.opts.typeMap) ? 'SB' : 'NB') + ')</label><select id="rvoSetter">' + membersOptions(prefillSetter(), true, '— aucun (pas de commission setting) —') + '</select></div>' +
          '<div class="rvo-f"><label>Note</label><input type="text" id="rvoNote" placeholder="optionnel" value="' + esc(b.outcomeNote || '') + '"/></div>' +
        '</div>' +
        '<div class="rvo-commprev" id="rvoCommPrev"></div>';
    } else if (k === 'annule') {
      h +=
        '<div class="rvo-frow single"><div class="rvo-f"><label>Annulé par</label>' +
          '<div class="rvo-radio" id="rvoCancelBy">' +
            '<button type="button" data-v="prospect"' + (b.cancelledOrigin === 'prospect' ? ' class="sel"' : '') + '>👤 Le prospect</button>' +
            '<button type="button" data-v="equipe"' + (b.cancelledOrigin === 'equipe' && !(b.cancellation && b.cancellation.kind === 'non_honore') ? ' class="sel"' : '') + '>👥 L’équipe</button>' +
            '<button type="button" data-v="non_honore"' + (b.cancellation && b.cancellation.kind === 'non_honore' ? ' class="sel"' : '') + ' title="Personne de l’équipe ne s’est présenté au RDV">🚫 Non honoré (équipe absente)</button>' +
          '</div><div style="font-size:11px;color:var(--muted,#8f97b2);margin-top:4px">Choix obligatoire — aucune présélection : l’origine est une donnée métier.</div></div></div>' +
        '<div class="rvo-frow single"><div class="rvo-f"><label>Raison <span style="font-weight:500;color:var(--muted,#8f97b2)">(obligatoire si l’équipe annule)</span></label><textarea id="rvoNote" placeholder="ex : plus disponible, a demandé à être rappelé…">' + esc(k === b.outcome ? (b.outcomeNote || '') : '') + '</textarea></div></div>' +
        '<div style="font-size:11.5px;color:var(--muted,#8f97b2)">ℹ️ Le lead retombe automatiquement dans le périmètre Setting (à récupérer → taux de récupération).</div>';
    } else {
      var ph = k === 'non_close' ? 'Pourquoi le prospect n’a pas signé ? (objection prix, timing, concurrent…)'
        : k === 'offre' ? 'Détails de l’offre pitchée / prochaine étape (follow-up)…'
        : k === 'disqualifie' ? 'Pourquoi hors cible ?'
        : 'Note (optionnel)…';
      h += '<div class="rvo-frow single"><div class="rvo-f"><label>' + (k === 'non_close' ? 'Raison du non-close' : 'Note') + '</label><textarea id="rvoNote" placeholder="' + esc(ph) + '">' + esc(k === b.outcome ? (b.outcomeNote || '') : '') + '</textarea></div></div>';
      if (k === 'no_show') h += '<div style="font-size:11.5px;color:var(--muted,#8f97b2)">ℹ️ Le lead repasse en Follow Up côté Setting pour être rappelé.</div>';
    }

    panel.innerHTML = h;
    panel.className = 'rvo-panel show';

    if (k === 'close') {
      ['rvoOffre', 'rvoSubtype'].forEach(function (id) { var el = $(id); if (el) el.addEventListener('change', updateCommPrev); });
      var selC = $('rvoCloser');
      if (selC) selC.addEventListener('change', function () { selC.dataset.touched = '1'; });
      updateCommPrev();
    }
    if (k === 'annule') {
      var box = $('rvoCancelBy');
      box.querySelectorAll('button').forEach(function (btn) {
        btn.addEventListener('click', function () {
          box.querySelectorAll('button').forEach(function (x) { x.classList.remove('sel'); });
          btn.classList.add('sel');
        });
      });
    }
  }

  /* ── Replanifié : choix du chemin + liste des RDV déjà reposés ── */
  function renderReschedPanel(panel) {
    var rs = state.resched || (state.resched = { mode: null, list: null, selId: null });
    var h =
      '<div class="rvo-radio" id="rvoReschedMode">' +
        '<button type="button" data-v="new">📅 Choisir un nouveau créneau</button>' +
        '<button type="button" data-v="link"' + (rs.mode === 'link' ? ' class="sel"' : '') + '>✅ Déjà reposé — rattacher</button>' +
      '</div>';
    if (rs.mode === 'link') {
      h += '<div class="rvo-cand-list" id="rvoCandList">' + candListHtml(rs) + '</div>';
      if (rs.list && rs.list.length) {
        h += '<div class="rvo-f" style="margin-top:10px"><label>Note</label><input type="text" id="rvoNote" placeholder="optionnel (ex : décalé à la demande du prospect)"/></div>';
      }
      h += '<div style="font-size:11.5px;color:var(--muted,#8f97b2);margin-top:8px">ℹ️ Le RDV choisi devient le remplaçant de celui-ci : il n’est pas compté comme un nouveau SET. Sa source SB/NB ne change pas.</div>';
    }
    panel.innerHTML = h;
    panel.className = 'rvo-panel show';

    $('rvoReschedMode').addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-v]') : null;
      if (!btn) return;
      if (btn.getAttribute('data-v') === 'new') { openResched(); return; }
      if (rs.mode === 'link') return;
      rs.mode = 'link';
      rs.selId = null;
      renderReschedPanel(panel);
      loadCandidates();
    });
    var list = $('rvoCandList');
    if (list) list.addEventListener('click', function (e) {
      var row = e.target.closest ? e.target.closest('.rvo-cand[data-id]') : null;
      if (!row) return;
      rs.selId = row.getAttribute('data-id');
      list.querySelectorAll('.rvo-cand').forEach(function (x) { x.classList.toggle('sel', x === row); });
      $('rvoOk').disabled = false;
    });
    $('rvoOk').disabled = !(rs.mode === 'link' && rs.selId);
  }

  function candListHtml(rs) {
    if (rs.list === null) return '<div class="rvo-cand-empty">Recherche des RDV du prospect…</div>';
    if (rs.error) return '<div class="rvo-cand-empty">❌ ' + esc(rs.error) + '</div>';
    if (!rs.list.length) return '<div class="rvo-cand-empty">Aucun autre RDV actif trouvé pour ce prospect. Utilise « Choisir un nouveau créneau ».</div>';
    var h = '';
    rs.list.forEach(function (c) {
      var dateFr = c.date ? c.date.split('-').reverse().join('/') : '?';
      var sub = [c.typeLabel || c.typeName || c.type || 'RDV'];
      if (c.personName) sub.push('avec ' + c.personName);
      if (c.bookedByName) sub.push('posé par ' + c.bookedByName);
      if (c.createdAt && c.createdAt.toDate) {
        var cd = c.createdAt.toDate();
        sub.push('le ' + ('0' + cd.getDate()).slice(-2) + '/' + ('0' + (cd.getMonth() + 1)).slice(-2));
      }
      h += '<button type="button" class="rvo-cand' + (rs.selId === c.id ? ' sel' : '') + '" data-id="' + esc(c.id) + '">' +
        '<div class="rvo-cand-main"><div class="rvo-cand-t">' + esc(dateFr) + ' à ' + esc(c.time || '?') + '</div>' +
        '<div class="rvo-cand-s">' + esc(sub.join(' · ')) + '</div></div>' + chip(c) + '</button>';
    });
    return h;
  }

  function loadCandidates() {
    var AF = window.AlteoreFlow;
    var bk = state.booking;
    var rs = state.resched;
    if (!bk || !rs) return;
    AF.rescheduleCandidates(bk, state.opts.typeMap || {}).then(function (list) {
      if (state.booking !== bk || state.resched !== rs) return;
      rs.list = list || [];
      if (rs.list.length === 1) rs.selId = rs.list[0].id;
      renderReschedPanel($('rvoPanel'));
    }).catch(function (e) {
      if (state.booking !== bk || state.resched !== rs) return;
      rs.list = [];
      rs.error = (e && e.message) || 'Erreur de lecture';
      renderReschedPanel($('rvoPanel'));
    });
  }

  function confirmLink() {
    var AF = window.AlteoreFlow;
    var rs = state.resched;
    if (!rs || !rs.selId) { toastMsg('⚠️ Choisis le RDV déjà reposé.'); return; }
    var noteEl = $('rvoNote');
    state.saving = true;
    var okBtn = $('rvoOk');
    okBtn.disabled = true;
    okBtn.textContent = 'Enregistrement…';
    AF.linkReschedule(state.booking, rs.selId, { note: noteEl ? (noteEl.value.trim() || null) : null }).then(function (res) {
      toastMsg('📅 RDV replanifié — rattaché au RDV du ' + (res.whenFr || ''));
      var cb = state.opts.onDone;
      close();
      okBtn.textContent = 'Enregistrer';
      state.saving = false;
      if (typeof cb === 'function') cb({ ok: true, outcome: 'replanifie', rescheduledToId: res.rescheduledToId, linked: true });
    }).catch(function (e) {
      state.saving = false;
      okBtn.disabled = false;
      okBtn.textContent = 'Enregistrer';
      toastMsg('❌ ' + (e && e.message || 'Erreur'));
    });
  }

  function updateCommPrev() {
    var AF = window.AlteoreFlow;
    var prev = $('rvoCommPrev');
    if (!prev) return;
    var offre = $('rvoOffre').value;
    var subtype = $('rvoSubtype').value;
    var sb = AF.isSB(state.booking || {}, state.opts.typeMap);
    var cc = AF.calcClosingComm(offre, subtype);
    var cb = AF.calcClosingBonus(offre, subtype);
    var sc = AF.calcSettingComm(offre, sb);
    prev.innerHTML =
      '<span>Commissions auto :</span>' +
      '<span>Closing <b>' + cc + '€' + (cb ? ' +' + cb + '€ PIF' : '') + '</b></span>' +
      '<span>Setting ' + (sb ? 'SB' : 'NB') + ' <b>' + sc + '€</b></span>';
  }

  /* ── Réinitialisation (clic par erreur) ──
     Efface le résultat et remet la fiche dans son état d'avant. Les
     commissions déjà créées ne sont PAS supprimées : on les liste pour que
     la suppression reste une décision consciente, dans le module dédié. */
  function resetOutcome() {
    var AF = window.AlteoreFlow;
    if (!AF || !AF.clearOutcome || !state.booking || state.saving) return;
    var b = state.booking;
    var label = (AF.OUTCOMES[b.outcome] || {}).label || b.outcome;
    if (!confirm('Effacer le résultat « ' + label + ' » de ce RDV ?\n\n'
      + 'Le RDV repassera « à statuer » et la fiche retrouvera son état d\'avant.\n'
      + 'L\'historique est conservé. Les commissions déjà créées ne sont pas supprimées.')) return;

    var btn = $('rvoReset');
    state.saving = true;
    btn.disabled = true;
    btn.textContent = 'Réinitialisation…';

    AF.clearOutcome(b, {}).then(function (res) {
      var msg = '↩︎ Résultat effacé — RDV à statuer';
      if (!res.restored) msg += ' · fiche non restaurée (résultat antérieur à cette fonction) : vérifie son statut';
      if (res.deals && res.deals.length) {
        var tot = res.deals.reduce(function (s, d) { return s + (Number(d.comm) || 0) + (Number(d.bonus) || 0); }, 0);
        msg += ' · ⚠️ ' + res.deals.length + ' commission(s) (' + tot + '€) restent dans Commissions — à supprimer à la main';
      }
      toastMsg(msg);
      var cb = state.opts.onDone;
      close();
      state.saving = false;
      if (typeof cb === 'function') cb({ ok: true, outcome: null, reset: true, result: res });
    }).catch(function (e) {
      state.saving = false;
      btn.disabled = false;
      btn.textContent = '↩︎ Réinitialiser';
      toastMsg('❌ ' + (e && e.message || 'Erreur'));
    });
  }

  /* ── Confirmation ── */
  function confirmOutcome() {
    var AF = window.AlteoreFlow;
    if (!state.booking || !state.outcome || state.saving) return;
    var k = state.outcome;
    if (k === 'replanifie') { confirmLink(); return; }
    if (FUTURE_WARN[k] && !state.futureAck && isFutureBooking(state.booking)) { showFutureWarn(k); return; }
    var opts = { typeMap: state.opts.typeMap, lead: state.lead };
    var noteEl = $('rvoNote');
    if (noteEl) opts.note = noteEl.value.trim() || null;

    if (k === 'close') {
      opts.closeData = {
        offre: $('rvoOffre').value,
        subtype: $('rvoSubtype').value,
        contracte: parseFloat($('rvoContracte').value) || 0,
        collecte: parseFloat($('rvoCollecte').value) || 0,
        paiement: $('rvoPaiement').value || null,
        closerSlug: $('rvoCloser').value || null,
        setterSlug: lockedSetter() || $('rvoSetter').value || null
      };
    }
    if (k === 'annule') {
      var selBtn = document.querySelector('#rvoCancelBy button.sel');
      if (!selBtn) { toastMsg('⚠️ Indique qui a annulé : le prospect ou l’équipe.'); return; }
      opts.cancelledBy = selBtn.getAttribute('data-v');
      /* « Non honoré » : annulation côté équipe, marquée comme telle (29/10/2026) */
      if (opts.cancelledBy === 'non_honore') { opts.cancelledBy = 'equipe'; opts.cancelKind = 'non_honore'; }
      if (opts.cancelledBy === 'equipe' && !opts.note) { toastMsg('⚠️ La raison est obligatoire quand l’équipe annule ou n’honore pas le RDV.'); return; }
      opts.via = 'outcome_modal';
    }

    state.saving = true;
    var okBtn = $('rvoOk');
    okBtn.disabled = true;
    okBtn.textContent = 'Enregistrement…';

    AF.setOutcome(state.booking, k, opts).then(function (res) {
      var o = AF.OUTCOMES[k];
      var msg = o.icon + ' ' + o.label + ' enregistré';
      if (k === 'close') {
        var jobs = res.deals || [];
        var created = jobs.filter(function (d) { return d && d.created; }).length;
        var errors = jobs.filter(function (d) { return d && d.error; });
        if (errors.length) {
          msg += ' · ⚠️ ' + errors.length + ' commission(s) NON créée(s) : ' + errors[0].error + ' — à saisir manuellement dans Commissions';
        } else if (created) {
          msg += ' · ' + created + ' commission(s) créée(s)';
        } else if (jobs.length) {
          msg += ' · commissions déjà en place';
        }
      }
      toastMsg(msg);
      var cb = state.opts.onDone;
      close();
      okBtn.textContent = 'Enregistrer';
      state.saving = false;
      if (typeof cb === 'function') cb({ ok: true, outcome: k, result: res });
    }).catch(function (e) {
      state.saving = false;
      okBtn.disabled = false;
      okBtn.textContent = 'Enregistrer';
      toastMsg('❌ ' + (e && e.message || 'Erreur'));
    });
  }

  /* ── Replanification (iframe booking.html?reschedule=) ── */
  function openResched() {
    if (!state.booking) return;
    ensureDom();
    $('rvoBg').classList.remove('show');
    $('rvoReschedIframe').src = 'booking.html?embed=1&reschedule=' + encodeURIComponent(state.booking.id);
    $('rvoReschedBg').classList.add('show');
  }
  function closeResched() {
    var bg = $('rvoReschedBg');
    if (!bg) return;
    bg.classList.remove('show');
    setTimeout(function () { var f = $('rvoReschedIframe'); if (f) f.src = 'about:blank'; }, 250);
  }
  function openReschedule(booking, opts) {
    ensureDom();
    state.booking = booking;
    state.opts = opts || {};
    openResched();
  }

  window.RdvOutcome = { open: open, chip: chip, openReschedule: openReschedule, isPastBooking: isPastBooking };
})();
