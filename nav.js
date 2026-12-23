/**
 * nav.js — Ambitio Corp Sidebar Navigation
 * Rôles : coach / sales / admin
 * Mis à jour : inclut les pages coaching séparées (dashboard, analyse, agenda)
 */

(function () {

  // Thème clair : classe `light-theme` + attribut `data-al-page` (scope des
  // surcharges de theme-light-pages.css) posés au plus tôt pour éviter tout
  // flash. nav.js peut être chargé dans <head> (defer) : body absent → DOMReady.
  const AL_PAGE_NAME = (window.location.pathname.split('/').pop() || 'index.html').replace(/\.html$/, '');

  /* LECTEUR FUNNEL (19/11/2026) — rôle `funnel_viewer` (média buyeuse) :
     Stats funnel en lecture seule, RIEN d'autre. Toute autre page interne le
     renvoie au funnel. La vraie barrière reste les règles Firestore (lecture
     des seules collections du module, aucune écriture) ; ceci évite juste
     qu'il tombe sur une page cassée. */
  (function funnelViewerGuard() {
    if (localStorage.getItem('ambitio_role') !== 'funnel_viewer') return;
    if (AL_PAGE_NAME !== 'sales-funnel' && AL_PAGE_NAME !== 'login' && AL_PAGE_NAME !== 'set-password') {
      window.location.replace('sales-funnel.html');
    }
  })();
  function applyBodyThemeMarkers() {
    document.body.setAttribute('data-al-page', AL_PAGE_NAME);
    if (localStorage.getItem('ambitio_theme') === 'light') document.body.classList.add('light-theme');
  }
  if (document.body) applyBodyThemeMarkers();
  else document.addEventListener('DOMContentLoaded', applyBodyThemeMarkers);

  /* ─── Permission keys ─── */
  const PERM_KEYS = [
    'coaching_clients','coaching_dashboard','coaching_communication',
    'sales_crm','sales_dashboard','sales_saisie','sales_dialer','sales_whatsapp',
    'sales_equipe','sales_commissions','sales_projections','booking',
    'csm_dashboard','csm_clients'
  ];

  const ROLE_DEFAULTS = {
    admin: { coaching_clients:'edit',coaching_dashboard:'edit',coaching_communication:'edit',
             sales_crm:'edit',sales_dashboard:'edit',sales_saisie:'edit',sales_dialer:'edit',sales_whatsapp:'edit',
             sales_equipe:'edit',sales_commissions:'edit',sales_projections:'edit',booking:'edit',
             csm_dashboard:'edit',csm_clients:'edit' },
    coach: { coaching_clients:'edit',coaching_dashboard:'edit',coaching_communication:'edit',
             sales_crm:'none',sales_dashboard:'none',sales_saisie:'none',sales_dialer:'none',sales_whatsapp:'none',
             sales_equipe:'none',sales_commissions:'none',sales_projections:'none',booking:'none',
             csm_dashboard:'none',csm_clients:'none' },
    sales: { coaching_clients:'none',coaching_dashboard:'none',coaching_communication:'none',
             sales_crm:'edit',sales_dashboard:'edit',sales_saisie:'edit',sales_dialer:'edit',sales_whatsapp:'edit',
             sales_equipe:'edit',sales_commissions:'edit',sales_projections:'edit',booking:'edit',
             csm_dashboard:'none',csm_clients:'none' },
    // ─── CSM (Customer Success Manager) ───
    // Voit son dashboard CSM, les clients (coaching + sales-clients), la
    // communication coaching, le coaching dashboard. Les flags signaturesAccess
    // et l'accès paiements sont gérés ailleurs (rule Firestore + flag user).
    csm:   { coaching_clients:'edit',coaching_dashboard:'edit',coaching_communication:'edit',
             sales_crm:'none',sales_dashboard:'none',sales_saisie:'none',sales_dialer:'none',sales_whatsapp:'none',
             sales_equipe:'none',sales_commissions:'none',sales_projections:'none',booking:'none',
             csm_dashboard:'edit',csm_clients:'edit' },
    // ─── Lecteur funnel (19/11/2026) : Stats funnel seulement, voir canSee() ───
    funnel_viewer: { coaching_clients:'none',coaching_dashboard:'none',coaching_communication:'none',
             sales_crm:'none',sales_dashboard:'none',sales_saisie:'none',sales_dialer:'none',sales_whatsapp:'none',
             sales_equipe:'none',sales_commissions:'none',sales_projections:'none',booking:'none',
             csm_dashboard:'none',csm_clients:'none' },
  };

  const PERM_LABELS = {
    coaching_clients:'Clients (Coaching)',coaching_dashboard:'Dashboard (Coaching)',coaching_communication:'Communication',
    sales_crm:'CRM',sales_dashboard:'Dashboard (Sales)',sales_saisie:'Set NB / Close SB / EOD',
    sales_dialer:'Dialer',
    sales_whatsapp:'WhatsApp',
    sales_equipe:'Équipe',sales_commissions:'Commissions',sales_projections:'Projections',booking:'Agenda',alteoforms:'AlteoForms',
    csm_dashboard:'Dashboard CSM',csm_clients:'Clients (CSM)'
  };

  /* ─── Menu (réorganisé le 17/10/2026) ──────────────────────────────────
     5 grands groupes (section), chacun fait de liens directs et de
     sous-menus (children). Chaque entrée, enfant compris, porte sa propre
     permission (perm) — mêmes règles qu'avant le rangement, voir canSee()
     dans buildSidebar(). Un sous-menu dont aucun enfant n'est visible
     disparaît ; s'il n'en reste qu'un, il s'affiche en lien direct.
     `adminAlways` : enfant toujours visible pour un admin, quelle que soit
     sa grille de modules (comportement historique des sous-menus).
     Masquer un item ne protège pas l'URL : chaque page a son propre garde. */
  const ALL_MODULES = [
    // ═══ COMMERCIAL ═══
    { id: 'sales-dashboard',   icon: '📊', label: 'Dashboard',         href: 'sales-dashboard.html',   section: 'Commercial', perm: 'sales_dashboard' },
    { id: 'sales-crm', icon: '🧩', label: 'CRM', section: 'Commercial', children: [
      { id: 'sales-leads_live',  icon: '🔔', label: 'Leads Live',    href: 'sales-leads.html',       perm: 'sales_crm' },
      { id: 'sales-pipeline',    icon: '▥',  label: 'Pipeline',      href: 'sales-crm.html',         perm: 'sales_crm' },
      { id: 'sales-retargeting', icon: '🔄', label: 'Retargeting',   href: 'sales-retargeting.html', perm: 'sales_crm' },
      { id: 'sales-suivi',       icon: '📋', label: 'Clients',       href: 'sales-clients.html',     perm: 'sales_crm' },
    ]},
    { id: 'sales-saisie', icon: '✏️', label: 'Saisie', section: 'Commercial', children: [
      { id: 'sales-setting',     icon: '📞', label: 'Set NB',        href: 'sales-setting.html',     perm: 'sales_saisie' },
      { id: 'sales-closing',     icon: '🎯', label: 'Close SB',      href: 'sales-closing.html',     perm: 'sales_saisie' },
      { id: 'sales-global',      icon: '🧮', label: 'Global closing', href: 'sales-closing.html?vue=global', perm: 'sales_saisie' },
      { id: 'sales-eod',         icon: '📝', label: 'EOD',           href: 'sales-eod.html',         perm: 'sales_saisie' },
    ]},
    // Agenda (booking-admin) : Rendez-vous et Booking fusionnés le 19/10/2026
    // (👤 Mes RDV / 👥 Équipe dans la page). sales-rdv.html redirige vers
    // booking-admin.html?vue=mes-rdv. Règle par id dans canSee() : ouvert à
    // la CSM en lecture seule.
    { id: 'booking',           icon: '📅', label: 'Agenda',            href: 'booking-admin.html',     section: 'Commercial', perm: 'booking' },
    { id: 'nav-appels', icon: '☎️', label: 'Appels & messages', section: 'Commercial', children: [
      { id: 'sales-dialer',      icon: '☎️', label: 'Dialer',        href: 'sales-dialer.html',      perm: 'sales_dialer' },
      { id: 'sales-whatsapp',    icon: '💬', label: 'WhatsApp',      href: 'whatsapp.html',          perm: 'sales_whatsapp' },
      // Réécoutes : tous les appels Ringover avec enregistrement, transcription
      // par locuteur et résumé IA ; les sales n'y voient que LEURS appels.
      // Données servies par api/calls-list + api/call-detail.
      { id: 'sales-appels',      icon: '🎧', label: 'Réécoutes',     href: 'sales-appels.html',      perm: 'sales_dialer' },
      // Replay closing : les appels de closing (Meet) chapitrés par l'IA, avec
      // le client rattaché. Données servies par api/replay-closing.js. Ouvert à
      // toute l'équipe sales le 17/10/2026 en consultation seule.
      { id: 'admin-replay-closing', icon: '🎬', label: 'Replay closing', href: 'admin-replay-closing.html', perm: '_sales' },
      // Relances d'offres (26/11/2026) : RDV non closés et offres sans retour
      // depuis plus de 7 jours ; l'IA classe et rédige, le closer valide.
      // Données servies par api/ai-followup.js (actions offer*). Un closer ne
      // voit que ses prospects (contrôle serveur).
      { id: 'sales-relances-offres', icon: '📨', label: 'Relances d\'offres', href: 'sales-relances-offres.html', perm: '_sales' },
    ]},
    { id: 'nav-contrats', icon: '✍️', label: 'Contrats & paiements', section: 'Commercial', children: [
      { id: 'signatures',        icon: '✍️', label: 'Signatures',    href: 'sales-signatures.html',  perm: 'signatures' },
      { id: 'payments',          icon: '💳', label: 'Paiements',     href: 'payments.html',          perm: 'payments' },
    ]},
    { id: 'nav-equipe', icon: '👥', label: 'Équipe & résultats', section: 'Commercial', children: [
      { id: 'sales-equipe',      icon: '👥', label: 'Équipe Sales',  href: 'sales-equipe.html',      perm: 'sales_equipe',      adminAlways: true },
      { id: 'sales-commissions', icon: '💰', label: 'Commissions',   href: 'sales-commissions.html', perm: 'sales_commissions', adminAlways: true },
      { id: 'sales-projections', icon: '📈', label: 'Projections',   href: 'sales-projections.html', perm: 'sales_projections', adminAlways: true },
      // Pilotage équipe (16/10/2026) : en direct (appels en cours, visios Meet
      // avec clic et présence du prospect, connectés), activité par personne et
      // par jour, historique complet d'un prospect. api/team-pilotage.js.
      { id: 'admin-pilotage',    icon: '🛰️', label: 'Pilotage équipe', href: 'admin-pilotage.html',  perm: '_admin' },
    ]},

    // ═══ COACHING & CLIENTS ═══
    { id: 'coach-clients',     icon: '👥', label: 'Coaching',          href: 'coaching.html',           section: 'Coaching & clients', perm: 'coaching_clients' },
    { id: 'coach-dashboard',   icon: '📊', label: 'Dashboard coaching', href: 'coaching-dashboard.html', section: 'Coaching & clients', perm: 'coaching_dashboard' },
    // Cockpit CSM (refonte 10/2026, programme IA) : feu tricolore, paiements,
    // renouvellements, suivis, diagnostic IA — données via api/csm-cockpit.js.
    // Les deux anciennes vues restent accessibles le temps de la transition.
    { id: 'nav-csm', icon: '💎', label: 'Customer Success', section: 'Coaching & clients', children: [
      { id: 'csm-cockpit',       icon: '💎', label: 'Cockpit CSM',   href: 'csm-cockpit.html',       perm: 'csm_dashboard' },
      // Mes Notes (10/2026) : consignes datées des admins à la CSM par client
      // (pause, ne pas proposer…), reliées à la fiche du cockpit.
      // api/csm-consignes.js. Compteur des non-lues (CSM) : initCsmNotesBadge.
      { id: 'csm-notes',         icon: '📌', label: 'Mes Notes',     href: 'csm-notes.html',         perm: 'csm_dashboard' },
      { id: 'csm-diagnostic',    icon: '🔍', label: 'Diagnostic',    href: 'csm-diagnostic.html',    perm: 'csm_dashboard' },
      { id: 'csm-dashboard',     icon: '📊', label: 'Ancien dashboard', href: 'csm-dashboard.html',  perm: 'csm_dashboard' },
      { id: 'csm-clients',       icon: '👥', label: 'Clients (ancienne vue)', href: 'csm-clients.html', perm: 'csm_clients' },
    ]},

    // ═══ MARKETING — admin, sauf AlteoForms (formulaires partagés) et
    //     Témoignages (toute l'équipe) ═══
    { id: 'sales-funnel',      icon: '🎯', label: 'Stats funnel',      href: 'sales-funnel.html',      section: 'Marketing', perm: '_admin' },
    // Tunnels : les tunnels de vente hébergés (pages, A/B, réglages, stats).
    { id: 'tunnels',           icon: '🧭', label: 'Tunnels',           href: 'admin-tunnels.html',     section: 'Marketing', perm: '_admin' },
    // Site & pages : le site vitrine adrienemily.com — contenu éditable
    // (chiffres, photos, témoignages… via api/site-config), pages HTML,
    // domaines et checklist de migration.
    { id: 'site-pages',        icon: '🌐', label: 'Site & pages',      href: 'admin-site.html',        section: 'Marketing', perm: '_admin' },
    // Attribution IA (programme IA 10/2026) : provenance → RDV → close → CA.
    { id: 'admin-attribution', icon: '📈', label: 'Attribution IA',    href: 'admin-attribution.html', section: 'Marketing', perm: '_admin' },
    // Relances (12/11/2026) : segment de leads → séquence WhatsApp / SMS /
    // e-mail → réponses, RDV, ventes. Admin seul (api/relances.js).
    { id: 'admin-relances',    icon: '🔁', label: 'Relances',          href: 'admin-relances.html',    section: 'Marketing', perm: '_admin' },
    // Séquences (24/11/2026) : e-mails d'après-RDV envoyés par Team (frein ×
    // douleur, mails à choix). Admin seul (api/parcours-suite-admin.js).
    { id: 'admin-sequences',   icon: '📬', label: 'Séquences',         href: 'admin-sequences.html',   section: 'Marketing', perm: '_admin' },
    // Setting Insta / FB (27/11/2026) : journal du setting écrit mené par
    // l'agent sur Instagram et Facebook (échanges + reporting). Admin seul
    // (api/setting-journal.js).
    { id: 'admin-setting-social', icon: '📲', label: 'Setting Insta / FB', href: 'admin-setting-social.html', section: 'Marketing', perm: '_admin' },
    { id: 'alteoforms',        icon: '📝', label: 'AlteoForms',        href: 'alteoforms.html',        section: 'Marketing', perm: 'alteoforms' },
    // Mur de témoignages : ouvert à toute l'équipe connectée, coachs et CSM
    // compris — ce sont eux qui reçoivent le plus de retours clients. Chacun
    // dépose et édite ; seul un admin bascule un témoignage sur le mur PUBLIC
    // (temoignages-public.html, partageable sans connexion) et règle le Drive.
    { id: 'temoignages',       icon: '⭐', label: 'Témoignages',       href: 'temoignages.html',       section: 'Marketing', perm: '_all' },

    // ═══ FORMATION & AIDE ═══
    // Formations internes (Setting LAB / Closing LAB / Coach LAB) : accès
    // membre par membre via users/{uid}.formationsAccess (case dans
    // admin-users.html), admin d'office. Le flag est projeté dans
    // localStorage par initAlteoFormsAccessWatch().
    { id: 'formations',        icon: '🎓', label: 'Formations',        href: 'formations.html',        section: 'Formation & aide', perm: 'formations' },
    // Programme IA 10/2026 — ouverts à toute l'équipe (demande Adrien 08/10) :
    // bibliothèque d'objections (détectées par l'IA dans closings et appels)
    // et simulateur de closing contre un prospect joué par l'IA.
    { id: 'sales-objections',  icon: '🛡️', label: 'Objections',        href: 'sales-objections.html',  section: 'Formation & aide', perm: '_all' },
    { id: 'training-closer',   icon: '🥊', label: 'Entraînement closer', href: 'training-closer.html', section: 'Formation & aide', perm: '_all' },
    // Bacs à sable — rien de réel n'est déclenché, fenêtre à part (newWindow) :
    //  - closer (08/10/2026, miroir vivant 09/10) : faux leads + vraies pages
    //    Signatures / Paiements / signature client sur une base locale ;
    //  - Leads Live (16/10/2026, ouvert aux sales le 17/10) : la nouvelle
    //    présentation sur de faux leads, page générée
    //    (scripts/build-sandbox-leads-live.js), faux Firebase + pare-feu ;
    //  - Labo Tunnels (16/10/2026) : les vraies pages des tunnels, pare-feu +
    //    fausse base — ni lead, ni RDV, ni Make, ni pixel. Liste réservée aux
    //    admins ; un lien de test (?p=…) s'ouvre sans connexion.
    //  - Labo Pipeline (21/10/2026) : le nouveau Pipeline (pipeline-v2.js) sur
    //    de faux leads, sans Firebase ni réseau. Admins, le temps de valider.
    { id: 'nav-sandbox', icon: '🧪', label: 'Bacs à sable', section: 'Formation & aide', children: [
      { id: 'sandbox-closer',     icon: '🧪', label: 'Bac à sable closer',     href: 'sandbox-closer.html',     perm: '_sales', newWindow: true },
      { id: 'sandbox-leads-live', icon: '🧪', label: 'Bac à sable Leads Live', href: 'sandbox-leads-live.html', perm: '_sales', newWindow: true },
      { id: 'sandbox-tunnels',    icon: '🧪', label: 'Labo Tunnels',           href: 'sandbox-tunnels.html',    perm: '_admin', newWindow: true },
      { id: 'sandbox-pipeline',   icon: '🧪', label: 'Labo Pipeline',          href: 'sandbox-pipeline.html',   perm: '_admin', newWindow: true },
    ]},
    // Aide Team (14/10/2026) : assistant IA des questions techniques (où
    // cliquer, agenda, WhatsApp…) + catalogue des fiches pratiques. Sales et
    // admins ; la bulle « ? » (aide-widget.js) est injectée plus bas.
    { id: 'aide',              icon: '🆘', label: 'Aide Team',         href: 'aide.html',              section: 'Formation & aide', perm: '_sales' },
    { id: 'documents',         icon: '📚', label: 'Documents',         href: 'documents.html',         section: 'Formation & aide', perm: '_all' },

    // ═══ ADMINISTRATION — admin uniquement ═══
    { id: 'admin-users',       icon: '🔑', label: 'Utilisateurs',      href: 'admin-users.html',       section: 'Administration', perm: '_admin' },
    // Offres & formules (14/10/2026) : interrupteur du nouveau format
    // Business Phénix 6 mois (_config/business_phenix), modèle de contrat,
    // lien de la communauté Business, personnes autorisées à ajouter des séances.
    { id: 'admin-offres',      icon: '🔥', label: 'Offres & formules', href: 'admin-offres.html',      section: 'Administration', perm: '_admin' },
    { id: 'admin-billing',     icon: '🧾', label: 'Facturation',       href: 'admin-facturation.html', section: 'Administration', perm: '_admin' },
    { id: 'admin-paiement-carte', icon: '💳', label: 'Paiements par carte', href: 'admin-paiement-carte.html', section: 'Administration', perm: '_admin' },
    // Réglages IA (programme IA 10/2026) : budget mensuel, interrupteur,
    // modèle par tâche, « cerveau Alteore ». Données via api/ai-admin.js.
    { id: 'admin-ia',          icon: '🤖', label: 'Réglages IA',       href: 'admin-ia.html',          section: 'Administration', perm: '_admin' },
    // Scoring sociétés (30/10/2026) : solvabilité, données et documents via
    // l'API Societe.com. Données via api/scoring.js.
    { id: 'admin-scoring',     icon: '🔎', label: 'Scoring sociétés',  href: 'admin-scoring.html',     section: 'Administration', perm: '_admin' },
    // Connexions Google (12/11/2026) : boîtes Gmail de l'équipe et accès Drive /
    // Meet des tâches automatiques (témoignages, formations, replays closing,
    // replays des coachings de groupe « Drive Coaching »).
    { id: 'admin-email-auth',  icon: '🔌', label: 'Connexions Google', href: 'admin-email-auth.html',  section: 'Administration', perm: '_admin' },
    { id: 'nav-donnees', icon: '🗂️', label: 'Données', section: 'Administration', children: [
      { id: 'admin-persons',     icon: '👤', label: 'Persons',           href: 'admin-persons.html',     perm: '_admin' },
      { id: 'admin-numbers',     icon: '📞', label: 'Numéros',           href: 'admin-numbers.html',     perm: '_admin' },
      { id: 'admin-dedup',       icon: '🔄', label: 'Dédup clients',     href: 'clients-dedup.html',     perm: '_admin' },
      { id: 'aide-admin',        icon: '🆘', label: 'Aide Team · fiches', href: 'aide-admin.html',       perm: '_admin' },
    ]},
  ];

  /* `light` : variantes des accents pour le thème clair (theme-light.css) —
     les pastels du sombre sont illisibles sur blanc, on passe aux teintes
     franches ; le halo (`accentGlow`) teinte aussi le fond de page. */
  const THEMES = {
    coach: {
      label: 'Espace Coaching', emoji: '🎓',
      grad1: '#2d1b69', grad2: '#4c1d95', grad3: '#7c3aed',
      accent: '#a78bfa', accentLight: '#ede9fe',
      accentGlow: 'rgba(167,139,250,0.18)',
      roleBg: 'rgba(167,139,250,0.12)', roleBorder: 'rgba(167,139,250,0.25)',
      light: { accent: '#6d28d9', accentGlow: 'rgba(124,58,237,0.16)', accentMesh: 'rgba(139,92,246,0.40)',
               roleBg: 'rgba(124,58,237,0.10)', roleBorder: 'rgba(124,58,237,0.30)' },
    },
    sales: {
      label: 'Espace Sales', emoji: '📈',
      grad1: '#3b0a0a', grad2: '#7f1d1d', grad3: '#b91c1c',
      accent: '#fca5a5', accentLight: '#fff1f2',
      accentGlow: 'rgba(252,165,165,0.18)',
      roleBg: 'rgba(252,165,165,0.12)', roleBorder: 'rgba(252,165,165,0.25)',
      light: { accent: '#b91c1c', accentGlow: 'rgba(220,38,38,0.14)', accentMesh: 'rgba(244,63,94,0.34)',
               roleBg: 'rgba(220,38,38,0.09)', roleBorder: 'rgba(220,38,38,0.30)' },
    },
    admin: {
      label: 'Administration', emoji: '👑',
      grad1: '#0a0e1a', grad2: '#1a2035', grad3: '#1e3a5f',
      accent: '#60a5fa', accentLight: '#eff6ff',
      accentGlow: 'rgba(96,165,250,0.18)',
      roleBg: 'rgba(251,191,36,0.12)', roleBorder: 'rgba(251,191,36,0.25)',
      light: { accent: '#1d4ed8', accentGlow: 'rgba(37,99,235,0.16)', accentMesh: 'rgba(59,130,246,0.40)',
               roleBg: 'rgba(180,83,9,0.10)', roleBorder: 'rgba(180,83,9,0.30)' },
    },
    // ─── Customer Success Manager — émeraude/teal pour différencier ───
    csm: {
      label: 'Customer Success', emoji: '💎',
      grad1: '#042f2e', grad2: '#0f766e', grad3: '#14b8a6',
      accent: '#5eead4', accentLight: '#ccfbf1',
      accentGlow: 'rgba(94,234,212,0.18)',
      roleBg: 'rgba(94,234,212,0.12)', roleBorder: 'rgba(94,234,212,0.25)',
      light: { accent: '#0f766e', accentGlow: 'rgba(13,148,136,0.16)', accentMesh: 'rgba(20,184,166,0.40)',
               roleBg: 'rgba(13,148,136,0.10)', roleBorder: 'rgba(13,148,136,0.30)' },
    },
  };
  // Lecteur funnel : habillage admin, libellé à part.
  THEMES.funnel_viewer = Object.assign({}, THEMES.admin, { label: 'Stats funnel · lecture', emoji: '👁' });

  function isLightTheme() { return localStorage.getItem('ambitio_theme') === 'light'; }

  /* Variables d'accent de rôle (--nav-*) : jeu sombre ou jeu clair selon le
     thème actif. Appelé au build de la sidebar et à chaque bascule. */
  function applyNavThemeVars(target, theme, light) {
    const t = (light && theme.light) ? theme.light : theme;
    target.style.setProperty('--nav-accent',      t.accent);
    target.style.setProperty('--nav-accent-glow', t.accentGlow);
    target.style.setProperty('--nav-role-bg',     t.roleBg);
    target.style.setProperty('--nav-role-border', t.roleBorder);
    // Halo principal du fond maillé (thème clair) : même teinte, plus dense.
    target.style.setProperty('--nav-accent-mesh', t.accentMesh || t.accentGlow);
  }

  const ROLE_LABELS = { coach: '🎓 Coach', sales: '📈 Commercial', admin: '👑 Administrateur', csm: '💎 Customer Success' };
  /* Double casquette (23/11/2026) : un membre garde son rôle (ex. CSM) et est
     AUSSI coach — drapeau `alsoCoach` sur users/{uid} et sur sa fiche
     _meta/team_members (Admin → Utilisateurs). Le rôle ne change jamais. */
  function roleLabel(role) {
    var l = ROLE_LABELS[role] || role;
    if (role !== 'coach' && role !== 'funnel_viewer' && localStorage.getItem('ambitio_also_coach') === '1') l += ' · 🎓 Coach';
    return l;
  }

  /* ═══ REBRANDING ALTEORE (phase 1 — pilote) ═══════════════════════════
     brand.css redéfinit uniquement les variables CSS (:root) des pages +
     police/scrollbars/focus. Opt-in par page via la liste ci-dessous :
     ajouter un nom de fichier active le rebranding sur cette page, le
     retirer restaure l'apparence d'origine à l'identique. Aucun layout,
     aucune donnée, aucun comportement modifiés. */
  /* Déployé partout SAUF :
       - coaching*.html (exclusion demandée — univers clair conservé)
       - csm-clients.html / csm-dashboard.html (design clair crème par
         construction : basculer en sombre demande un mapping dédié)
       - login.html (écran d'accueil brandé à part) */
  const AL_REBRAND_PAGES = [
    'admin-data-center.html', 'admin-facturation.html', 'admin-invoice-edit.html',
    'admin-numbers.html', 'admin-paiement-carte.html', 'admin-persons.html', 'admin-users.html',
    'alteoforms.html', 'booking-admin.html', 'clients-dedup.html',
    'csm-diagnostic.html', 'csm-import.html', 'formations.html',
    'formations-admin.html', 'payments.html',
    'admin-pilotage.html', 'admin-scoring.html', 'admin-relances.html', 'admin-sequences.html', 'admin-setting-social.html',
    'sales-appels.html', 'sales-clients.html', 'sales-closing.html', 'sales-commissions.html',
    'sales-contact.html', 'sales-crm.html', 'sales-dashboard.html',
    'sales-dialer.html', 'sales-eod.html', 'sales-equipe.html',
    'sales-funnel.html', 'sales-leads.html', 'sales-projections.html',
    'sales-rdv.html', 'sales-retargeting.html', 'sales-saisie.html',
    'sales-setting.html', 'sales-signatures.html', 'sales-suivi-client.html',
  ];
  (function injectBrand() {
    const page = window.location.pathname.split('/').pop() || 'index.html';
    if (AL_REBRAND_PAGES.indexOf(page) < 0) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'brand.css';
    document.head.appendChild(link);
    document.body
      ? document.body.classList.add('al-rebrand')
      : document.addEventListener('DOMContentLoaded', function () { document.body.classList.add('al-rebrand'); });
  })();

  /* ═══ THÈME CLAIR « LIQUID GLASS » ════════════════════════════════════
     Deux feuilles, toujours chargées (inertes sans body.light-theme, la
     bascule est donc instantanée) et APRÈS brand.css pour gagner les
     égalités de spécificité :
       - theme-light.css        : tokens, atmosphère, sidebar, modales (main)
       - theme-light-pages.css  : GÉNÉRÉ par scripts/build-theme-light.py,
                                  surcharges des couleurs codées en dur. */
  (function injectThemeLight() {
    const links = ['theme-light.css', 'theme-light-pages.css'].map(function (href) {
      let link = document.querySelector('link[href="' + href + '"]');
      if (link) return link;
      link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      link.setAttribute('data-theme-light', '1');
      document.head.appendChild(link);   // tout de suite : pas de flash en clair
      return link;
    });
    /* Les surcharges générées ont la MÊME spécificité que les règles des
       pages (:where) : elles ne gagnent que si elles viennent APRÈS dans le
       document. Or nav.js peut être chargé en tête de <head>, avant le
       <style> de la page (admin-users, csm-*…). Une fois le DOM prêt, on
       déplace donc les deux <link> en fin de <body> — déplacer un <link>
       ne recharge pas la feuille, seul l'ordre de cascade change. */
    function moveToEnd() {
      links.forEach(function (l) { document.body.appendChild(l); });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', moveToEnd);
    else moveToEnd();
  })();

  const style = document.createElement('style');
  style.textContent = `
    @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@300;400;500;600;700;800&display=swap');

    :root { --nav-w: 248px; --nav-w-collapsed: 68px; }

    body.has-sidebar { padding-left: var(--nav-w); transition: padding-left 0.3s cubic-bezier(.4,0,.2,1); }
    body.has-sidebar.sidebar-collapsed { padding-left: var(--nav-w-collapsed); }

    .nav-overlay { display:none; position:fixed; inset:0; background:rgba(0,0,0,0.5); z-index:998; backdrop-filter:blur(2px); }
    .nav-overlay.show { display:block; }

    #ambitio-sidebar {
      position:fixed; top:0; left:0; height:var(--al-vh,100vh); width:var(--nav-w);
      z-index:999; display:flex; flex-direction:column; overflow:hidden;
      transition:width 0.3s cubic-bezier(.4,0,.2,1);
      font-family:'Plus Jakarta Sans',sans-serif;
    }
    #ambitio-sidebar.collapsed { width:var(--nav-w-collapsed); }

    #ambitio-sidebar::before {
      content:''; position:absolute; inset:0;
      background-image:url("data:image/svg+xml,%3Csvg viewBox='0 0 256 256' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.04'/%3E%3C/svg%3E");
      opacity:0.4; pointer-events:none; z-index:0;
    }
    #ambitio-sidebar::after {
      content:''; position:absolute; top:-60px; right:-60px;
      width:200px; height:200px; border-radius:50%;
      background:var(--nav-accent-glow,rgba(167,139,250,0.25));
      filter:blur(60px); pointer-events:none; z-index:0;
    }

    .nav-header {
      position:relative; z-index:1; padding:22px 18px 16px;
      display:flex; align-items:center; gap:10px;
      border-bottom:1px solid rgba(255,255,255,0.08); flex-shrink:0;
    }
    .nav-logo {
      width:36px; height:36px; background:rgba(255,255,255,0.15);
      border:1px solid rgba(255,255,255,0.2); border-radius:10px;
      display:flex; align-items:center; justify-content:center;
      font-size:16px; font-weight:800; color:white; flex-shrink:0; backdrop-filter:blur(8px);
    }
    .nav-brand { overflow:hidden; transition:opacity 0.2s,width 0.3s; }
    .nav-brand-title { font-size:15px; font-weight:800; color:white; white-space:nowrap; letter-spacing:-0.3px; }
    .nav-brand-sub { font-size:10px; color:rgba(255,255,255,0.5); font-weight:500; white-space:nowrap; }
    .nav-collapse-btn {
      margin-left:auto; width:28px; height:28px;
      border:1px solid rgba(255,255,255,0.15); border-radius:8px;
      background:rgba(255,255,255,0.08); cursor:pointer;
      display:flex; align-items:center; justify-content:center;
      color:rgba(255,255,255,0.6); font-size:12px; flex-shrink:0; transition:all 0.15s;
    }
    .nav-collapse-btn:hover { background:rgba(255,255,255,0.16); color:white; }

    /* Pill rôle intégrée au header (remplace l'ancien gros bloc rôle) */
    .nav-rolepill {
      display:inline-flex; align-items:center; gap:5px; margin-top:3px;
      padding:2px 8px; border-radius:20px;
      background:var(--nav-role-bg); border:1px solid var(--nav-role-border);
      font-size:10px; font-weight:700; color:var(--nav-accent);
      letter-spacing:0.3px; white-space:nowrap;
    }
    /* Bascule vers la plateforme américaine (admins uniquement) */
    .nav-xswitch {
      display:inline-flex; align-items:center; gap:5px; margin-top:4px;
      padding:2px 8px; border-radius:20px;
      background:rgba(255,255,255,0.08); border:1px solid rgba(255,255,255,0.18);
      font-size:10px; font-weight:700; color:rgba(255,255,255,0.85);
      letter-spacing:0.3px; white-space:nowrap; text-decoration:none;
      transition:background 0.15s,border-color 0.15s;
    }
    .nav-xswitch:hover { background:rgba(255,255,255,0.16); border-color:rgba(255,255,255,0.35); color:white; }

    /* ── Sections repliables (accordéons) ── */
    .nav-sec-group { margin-top:6px; }
    .nav-sec-group:first-child { margin-top:0; }
    .nav-sec-head {
      display:flex; align-items:center; gap:7px; padding:7px 8px 7px 10px;
      border-radius:8px; cursor:pointer; user-select:none; transition:background 0.15s;
    }
    .nav-sec-head:hover { background:rgba(255,255,255,0.05); }
    .nav-sec-label {
      font-size:10px; font-weight:800; text-transform:uppercase; letter-spacing:1.3px;
      color:rgba(255,255,255,0.42); white-space:nowrap; overflow:hidden; transition:opacity 0.2s;
    }
    .nav-sec-count {
      font-size:9px; font-weight:700; color:rgba(255,255,255,0.28);
      background:rgba(255,255,255,0.07); padding:1px 6px; border-radius:10px; flex-shrink:0;
    }
    .nav-sec-caret { margin-left:auto; font-size:9px; color:rgba(255,255,255,0.3); transition:transform 0.2s; flex-shrink:0; }
    .nav-sec-group.open .nav-sec-caret { transform:rotate(90deg); }
    .nav-sec-body { display:none; }
    .nav-sec-group.open .nav-sec-body { display:block; animation:navSecReveal 0.18s ease; }
    @keyframes navSecReveal { from { opacity:0; transform:translateY(-3px); } to { opacity:1; transform:none; } }

    .nav-items {
      position:relative; z-index:1; padding:4px 10px; flex:1;
      overflow-y:auto; overflow-x:hidden; scrollbar-width:none;
    }
    .nav-items::-webkit-scrollbar { display:none; }

    .nav-item {
      display:flex; align-items:center; gap:10px; padding:9px 10px;
      border-radius:10px; cursor:pointer; color:rgba(255,255,255,0.6);
      text-decoration:none; font-size:13px; font-weight:600; transition:all 0.15s;
      position:relative; margin-bottom:2px; white-space:nowrap; overflow:hidden;
    }
    .nav-item:hover { background:rgba(255,255,255,0.08); color:rgba(255,255,255,0.9); }
    .nav-item.active { background:var(--nav-accent-glow); color:white; border:1px solid rgba(255,255,255,0.12); }
    .nav-item.active::before {
      content:''; position:absolute; left:0; top:20%; bottom:20%;
      width:3px; background:var(--nav-accent); border-radius:0 3px 3px 0;
    }
    .nav-item-icon { font-size:16px; width:20px; text-align:center; flex-shrink:0; transition:transform 0.15s; }
    .nav-item:hover .nav-item-icon { transform:scale(1.1); }
    .nav-item-label { flex:1; overflow:hidden; text-overflow:ellipsis; transition:opacity 0.2s; }
    .nav-item-badge {
      font-size:10px; font-weight:700; padding:2px 7px; border-radius:20px;
      background:var(--nav-accent-glow); color:var(--nav-accent);
      border:1px solid var(--nav-role-border); flex-shrink:0;
    }
    .nav-item-badge.num { background:var(--nav-accent); color:white; border:none; }

    .nav-parent { cursor:pointer; }
    .nav-parent-caret { font-size:10px; color:rgba(255,255,255,0.35); flex-shrink:0; transition:transform 0.2s; }
    .nav-parent.open .nav-parent-caret { transform:rotate(90deg); }
    .nav-children { display:none; margin-left:19px; padding-left:10px; border-left:1px solid rgba(255,255,255,0.10); }
    .nav-children.open { display:block; }
    .nav-children .nav-item { font-size:12px; padding:7px 10px; opacity:0.85; }
    .nav-children .nav-item.active { opacity:1; }
    /* Mode réduit : la ligne parente disparaît, ses sous-onglets s'affichent
       directement en icônes (+ info-bulle), quel que soit l'état plié. */
    #ambitio-sidebar.collapsed .nav-parent { display:none; }
    #ambitio-sidebar.collapsed .nav-children { display:block !important; margin-left:0; padding-left:0; border-left:none; }
    #ambitio-sidebar.collapsed .nav-children .nav-item { font-size:13px; padding:9px 10px; opacity:1; }

    #ambitio-sidebar.collapsed .nav-item-label,
    #ambitio-sidebar.collapsed .nav-item-badge,
    #ambitio-sidebar.collapsed .nav-brand { opacity:0; pointer-events:none; }
    /* Mode réduit : les accordéons n'ont plus de sens (icônes seules + tooltips)
       → en-têtes masqués, tous les items visibles quel que soit l'état plié. */
    #ambitio-sidebar.collapsed .nav-sec-head { display:none; }
    #ambitio-sidebar.collapsed .nav-sec-body { display:block !important; animation:none; }
    #ambitio-sidebar.collapsed .nav-collapse-btn { margin-left:0; }
    #ambitio-sidebar.collapsed .nav-header { justify-content:center; padding:22px 10px 16px; }

    #ambitio-sidebar.collapsed .nav-item:hover::after {
      content:attr(data-label);
      position:absolute; left:calc(var(--nav-w-collapsed) + 8px); top:50%;
      transform:translateY(-50%);
      background:#1a1f36; color:white; font-size:12px; font-weight:600;
      padding:6px 12px; border-radius:8px; white-space:nowrap;
      pointer-events:none; z-index:1000;
      box-shadow:0 4px 16px rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.1);
    }

    .nav-footer { position:relative; z-index:1; padding:12px 10px; border-top:1px solid rgba(255,255,255,0.08); flex-shrink:0; }
    .nav-legal { text-align:center; padding:6px 0 2px; font-size:10px; opacity:.25; transition:opacity .2s; }
    .nav-legal:hover { opacity:.5; }
    .nav-legal a { color:inherit; text-decoration:none; }
    .nav-legal a:hover { text-decoration:underline; }
    .sidebar-collapsed .nav-legal { display:none; }
    .nav-profile-btn {
      display:flex; align-items:center; gap:10px; padding:9px 10px; border-radius:10px;
      cursor:pointer; background:rgba(255,255,255,0.06); border:1px solid rgba(255,255,255,0.1);
      transition:all 0.15s; overflow:hidden; white-space:nowrap;
    }
    .nav-profile-btn:hover { background:rgba(255,255,255,0.1); border-color:rgba(255,255,255,0.18); }
    .nav-avatar {
      width:32px; height:32px; border-radius:9px;
      background:var(--nav-accent-glow); border:1.5px solid var(--nav-role-border);
      display:flex; align-items:center; justify-content:center;
      font-size:13px; font-weight:800; color:white; flex-shrink:0;
    }
    .nav-profile-info { flex:1; overflow:hidden; transition:opacity 0.2s; }
    .nav-profile-name { font-size:12px; font-weight:700; color:white; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .nav-profile-role { font-size:10px; color:rgba(255,255,255,0.4); white-space:nowrap; }
    .nav-profile-caret { font-size:10px; color:rgba(255,255,255,0.4); flex-shrink:0; transition:opacity 0.2s; }
    #ambitio-sidebar.collapsed .nav-profile-info,
    #ambitio-sidebar.collapsed .nav-profile-caret { opacity:0; pointer-events:none; }
    #ambitio-sidebar.collapsed .nav-profile-btn { justify-content:center; padding:9px; }

    .profile-modal-backdrop {
      position:fixed; inset:0; background:rgba(0,0,0,0.6); z-index:1100;
      backdrop-filter:blur(4px); display:flex; align-items:center; justify-content:center;
      animation:navFadeIn 0.2s ease;
    }
    @keyframes navFadeIn { from{opacity:0} to{opacity:1} }
    .profile-modal {
      background:#0f0f1a; border:1px solid rgba(255,255,255,0.1); border-radius:20px;
      width:100%; max-width:480px; max-height:85vh; overflow-y:auto;
      box-shadow:0 32px 80px rgba(0,0,0,0.6);
      animation:navSlideUp 0.25s cubic-bezier(.4,0,.2,1); margin:20px;
    }
    @keyframes navSlideUp { from{transform:translateY(20px);opacity:0} to{transform:translateY(0);opacity:1} }
    .pm-header { padding:24px 24px 0; display:flex; align-items:center; justify-content:space-between; }
    .pm-title { font-size:16px; font-weight:800; color:white; font-family:'Plus Jakarta Sans',sans-serif; }
    .pm-close {
      width:32px; height:32px; border:1px solid rgba(255,255,255,0.12); border-radius:8px;
      background:rgba(255,255,255,0.06); cursor:pointer; color:rgba(255,255,255,0.5);
      font-size:14px; display:flex; align-items:center; justify-content:center; transition:all 0.15s;
    }
    .pm-close:hover { background:rgba(255,255,255,0.12); color:white; }
    .pm-avatar-section { padding:20px 24px; display:flex; align-items:center; gap:16px; border-bottom:1px solid rgba(255,255,255,0.06); }
    .pm-avatar-big {
      width:64px; height:64px; border-radius:16px;
      background:var(--nav-accent-glow); border:2px solid var(--nav-role-border);
      display:flex; align-items:center; justify-content:center;
      font-size:26px; font-weight:800; color:white; flex-shrink:0;
    }
    .pm-avatar-info { flex:1; }
    .pm-avatar-name { font-size:18px; font-weight:800; color:white; }
    .pm-avatar-role {
      display:inline-flex; align-items:center; gap:5px; padding:3px 10px; border-radius:20px;
      font-size:11px; font-weight:700; margin-top:4px;
      background:var(--nav-role-bg); border:1px solid var(--nav-role-border); color:var(--nav-accent);
    }
    .pm-body { padding:20px 24px 24px; }
    .pm-section-title {
      font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.8px;
      color:rgba(255,255,255,0.3); margin-bottom:12px; margin-top:20px;
    }
    .pm-section-title:first-child { margin-top:0; }
    .pm-field { margin-bottom:12px; }
    .pm-field label { display:block; font-size:11px; font-weight:700; color:rgba(255,255,255,0.4); text-transform:uppercase; letter-spacing:0.6px; margin-bottom:5px; }
    .pm-field input, .pm-field select, .pm-field textarea {
      width:100%; padding:10px 14px; background:rgba(255,255,255,0.05);
      border:1.5px solid rgba(255,255,255,0.08); border-radius:10px; color:white;
      font-family:'Plus Jakarta Sans',sans-serif; font-size:13px; font-weight:500;
      outline:none; transition:border-color 0.15s,background 0.15s; resize:none;
    }
    .pm-field input::placeholder, .pm-field textarea::placeholder { color:rgba(255,255,255,0.2); }
    .pm-field input:focus, .pm-field select:focus, .pm-field textarea:focus { border-color:var(--nav-accent); background:var(--nav-accent-glow); }
    .pm-field select option { background:#1a1a2e; }
    .pm-row { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
    .pm-actions { display:flex; gap:10px; margin-top:20px; padding-top:16px; border-top:1px solid rgba(255,255,255,0.06); }
    .pm-btn { flex:1; padding:11px; border:none; border-radius:10px; font-family:'Plus Jakarta Sans',sans-serif; font-size:13px; font-weight:700; cursor:pointer; transition:all 0.15s; }
    .pm-btn-primary { background:var(--nav-accent); color:#0f0f1a; }
    .pm-btn-primary:hover { opacity:0.9; transform:translateY(-1px); }
    .pm-btn-ghost { background:rgba(255,255,255,0.06); color:rgba(255,255,255,0.6); border:1px solid rgba(255,255,255,0.1); }
    .pm-btn-ghost:hover { background:rgba(255,255,255,0.1); color:white; }
    .pm-logout-btn {
      width:100%; padding:10px; margin-top:8px;
      background:rgba(239,68,68,0.08); border:1px solid rgba(239,68,68,0.2);
      border-radius:10px; color:#fca5a5;
      font-family:'Plus Jakarta Sans',sans-serif; font-size:13px; font-weight:600;
      cursor:pointer; transition:all 0.15s;
    }
    .pm-logout-btn:hover { background:rgba(239,68,68,0.14); }
    .pm-save-toast {
      position:fixed; bottom:24px; left:50%;
      transform:translateX(-50%) translateY(20px);
      background:#1a2e1a; border:1px solid rgba(16,185,129,0.3); color:#6ee7b7;
      font-size:13px; font-weight:600; padding:10px 20px; border-radius:10px;
      z-index:2000; opacity:0; transition:all 0.3s; white-space:nowrap;
    }
    .pm-save-toast.show { opacity:1; transform:translateX(-50%) translateY(0); }

    /* ── Platform Switch slim (admin → sales.alteore.com, footer) ── */
    .nav-ps-slim {
      display:flex; align-items:center; gap:8px; padding:7px 10px; margin-bottom:6px;
      border-radius:9px; cursor:pointer; text-decoration:none;
      font-size:11.5px; font-weight:600; color:rgba(255,255,255,0.55);
      border:1px dashed rgba(255,255,255,0.14); transition:all 0.15s;
      overflow:hidden; white-space:nowrap; position:relative;
    }
    .nav-ps-slim:hover { color:#fca5a5; border-color:rgba(252,165,165,0.4); background:rgba(252,165,165,0.06); }
    .nav-ps-slim-label { flex:1; overflow:hidden; transition:opacity 0.2s; }
    .nav-ps-slim-arrow { font-size:11px; flex-shrink:0; transition:transform 0.15s, opacity 0.2s; }
    .nav-ps-slim:hover .nav-ps-slim-arrow { transform:translate(1px,-1px); }
    #ambitio-sidebar.collapsed .nav-ps-slim { justify-content:center; padding:7px 0; }
    #ambitio-sidebar.collapsed .nav-ps-slim-label,
    #ambitio-sidebar.collapsed .nav-ps-slim-arrow { opacity:0; width:0; pointer-events:none; }
    #ambitio-sidebar.collapsed .nav-ps-slim:hover::after {
      content:attr(data-label);
      position:absolute; left:calc(var(--nav-w-collapsed) + 8px); top:50%;
      transform:translateY(-50%);
      background:#1a1f36; color:white; font-size:12px; font-weight:600;
      padding:6px 12px; border-radius:8px; white-space:nowrap;
      pointer-events:none; z-index:1000;
      box-shadow:0 4px 16px rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.1);
    }

    @media (max-width:768px) {
      body.has-sidebar { padding-left:0 !important; }
      #ambitio-sidebar { transform:translateX(-100%); transition:transform 0.3s cubic-bezier(.4,0,.2,1),width 0.3s; }
      #ambitio-sidebar.mobile-open { transform:translateX(0); }
      .nav-mobile-toggle { display:flex !important; }
    }
    .nav-mobile-toggle {
      display:none; position:fixed; top:14px; left:14px; z-index:997;
      width:40px; height:40px; background:#1a1a2e;
      border:1px solid rgba(255,255,255,0.1); border-radius:10px;
      align-items:center; justify-content:center; cursor:pointer; font-size:16px; color:white;
    }

    /* ── Theme Toggle ── */
    .nav-theme-toggle {
      display:flex; align-items:center; gap:8px; padding:8px 10px; margin:0 10px 6px;
      border-radius:10px; cursor:pointer; background:rgba(255,255,255,0.06);
      border:1px solid rgba(255,255,255,0.1); transition:all 0.15s;
    }
    .nav-theme-toggle:hover { background:rgba(255,255,255,0.1); }
    .nav-theme-switch {
      width:36px; height:20px; border-radius:10px; background:rgba(255,255,255,0.15);
      position:relative; transition:background 0.2s; flex-shrink:0;
    }
    .nav-theme-switch::after {
      content:''; position:absolute; top:2px; left:2px; width:16px; height:16px;
      border-radius:50%; background:white; transition:transform 0.2s;
    }
    .nav-theme-toggle.light .nav-theme-switch { background:rgba(245,158,11,0.5); }
    .nav-theme-toggle.light .nav-theme-switch::after { transform:translateX(16px); }
    .nav-theme-label { font-size:11px; font-weight:600; color:rgba(255,255,255,0.5); transition:opacity 0.2s; }
    #ambitio-sidebar.collapsed .nav-theme-label { opacity:0; pointer-events:none; }
    #ambitio-sidebar.collapsed .nav-theme-toggle { justify-content:center; padding:8px; }

    /* Thème clair : voir theme-light.css + theme-light-pages.css (chargés plus haut). */
  `;
  document.head.appendChild(style);

  function getRole() { return window._currentRole || localStorage.getItem('ambitio_role') || 'coach'; }
  function getUserModules() {
    var role = getRole();
    var defaults = ROLE_DEFAULTS[role] || ROLE_DEFAULTS.coach;
    var stored = localStorage.getItem('ambitio_modules');
    if (stored) {
      try {
        var parsed = JSON.parse(stored);
        // ─── Forward compat ───
        // Quand on ajoute de nouvelles perm keys (ex: csm_dashboard ajouté
        // après que les comptes existants ont déjà un snapshot `modules` figé),
        // on hérite automatiquement de la valeur par défaut du rôle pour les
        // clés absentes du snapshot. Évite que les nouveaux modules soient
        // invisibles tant que l'admin n'a pas re-sauvegardé chaque utilisateur.
        Object.keys(defaults).forEach(function(k){
          if (!(k in parsed)) parsed[k] = defaults[k];
        });
        return parsed;
      } catch(e) {}
    }
    return defaults;
  }
  function getUserInfo() {
    const name = window._currentUserName || localStorage.getItem('ambitio_name') || 'Utilisateur';
    return { name, email: window._currentUserEmail || localStorage.getItem('ambitio_email') || '', initials: name.slice(0,1).toUpperCase() };
  }
  function getActivePage() {
    /* « Global closing » est la même page que Close SB, ouverte avec
       ?vue=global (23/11/2026) : le paramètre fait partie de l'adresse de
       menu, sinon les deux entrées s'allumeraient ensemble. */
    var navPage = window.location.pathname.split('/').pop() || 'index.html';
    if (navPage === 'sales-closing.html' && /[?&]vue=global(&|$)/.test(window.location.search)) navPage += '?vue=global';
    return { path: navPage };
  }

  function buildSidebar() {
    const role    = getRole();
    const theme   = THEMES[role]  || THEMES.coach;
    const perms   = getUserModules();
    // Visibilité d'une entrée (lien direct ou enfant d'un sous-menu).
    const canSee = m => {
      // Lecteur funnel : une seule entrée, Stats funnel (lecture seule).
      if (role === 'funnel_viewer') return m.id === 'sales-funnel';
      if (m.adminAlways && role === 'admin') return true;
      if (m.perm === '_admin') return role === 'admin';
      // '_sales' : équipe commerciale + admins, jamais coach ni CSM.
      if (m.perm === '_sales') return role === 'sales' || role === 'admin';
      // Customer Success : un admin le voit TOUJOURS, quelle que soit la
      // grille de modules enregistrée sur sa fiche (Adrien 08/10/2026 : le
      // module avait disparu de son menu, csm_* à « none » dans son profil).
      if (role === 'admin' && (m.perm === 'csm_dashboard' || m.perm === 'csm_clients')) return true;
      // "Rendez-vous" (sales-rdv.html) : liste des RDV pris par les clients
      // — module STRICTEMENT commercial.
      //  - coach : masqué (pas concerné par le suivi des RDV)
      //  - csm   : masqué — la CSM voit les RDV depuis booking-admin.html
      //            (vue globale équipe) et n'a rien à faire dans le module
      //            "Mes RDV" qui est l'agenda perso d'un commercial.
      //  - sales/admin : selon la permission 'booking'
      if (m.id === 'sales-rdv') {
        if (role === 'coach' || role === 'csm') return false;
        var pRdv = perms.booking;
        return pRdv && pRdv !== 'none';
      }
      // "Booking" (booking-admin.html) : vue admin globale de l'agenda équipe
      // (tous les RDV de tous les experts + consultations + experts + pages
      // + réglages). La CSM y a accès en lecture seule pour gérer les RDV
      // côté Customer Success (voir les RDV des clients/coachs, annuler ou
      // replanifier à la demande d'un client). Le mode lecture seule est
      // géré dans booking-admin.html côté UI (gating des écritures) et côté
      // Firestore rules (booking_config en read:true, update:admin only).
      if (m.id === 'booking' && role === 'csm') return true;
      if (m.perm === 'alteoforms') {
        if (role === 'admin') return true;
        try { var af=JSON.parse(localStorage.getItem('ambitio_alteoforms_forms')||'[]'); return af.length>0; } catch(e){ return false; }
      }
      if (m.perm === 'payments') {
        // Admin a accès d'office. TOUS les autres rôles (sales, csm, coach)
        // passent par un flag explicite sur users/{uid} — « Accès au module
        // Paiements » (paymentsAccess) OU « 🚀 Déclenchement des
        // prélèvements » (paymentsTrigger) — synchronisé dans localStorage
        // par initAlteoFormsAccessWatch().
        if (role === 'admin') return true;
        return localStorage.getItem('ambitio_payments_access') === '1';
      }
      if (m.perm === 'signatures') {
        // Admin et CSM ont accès signatures par défaut.
        // Pour les autres rôles (sales) : flag explicite via localStorage.
        if (role === 'admin' || role === 'csm') return true;
        return localStorage.getItem('ambitio_signatures_access') === '1';
      }
      if (m.perm === 'formations') {
        if (role === 'admin') return true;
        return localStorage.getItem('ambitio_formations_access') === '1';
      }
      // '_all' : support interne consultable par toute l'équipe connectée
      // (les documents eux-mêmes sont des pages publiques sans donnée client).
      if (m.perm === '_all') return true;
      var p = perms[m.perm];
      return p && p !== 'none';
    };
    /* ─── Sous-menus : chaque enfant porte sa PROPRE permission ──────────
       et passe par canSee() comme un lien direct (depuis le rangement du
       17/10/2026). Un sous-menu sans enfant visible disparaît ; avec un seul,
       il devient un lien direct dans son groupe.
       Rappel : masquer un item du menu ne protège pas l'URL — chaque page
       concernée porte en plus son propre garde d'accès. */
    const modulesTree = [];
    ALL_MODULES.forEach(m => {
      if (!m.children) { if (canSee(m)) modulesTree.push(m); return; }
      const kids = m.children.filter(canSee);
      if (!kids.length) return;
      // Un seul enfant visible : lien direct, pas de sous-menu.
      if (kids.length === 1) { modulesTree.push(Object.assign({}, kids[0], { section: m.section })); return; }
      modulesTree.push(Object.assign({}, m, { children: kids }));
    });

    const user    = getUserInfo();
    const { path } = getActivePage();

    const isCollapsed = localStorage.getItem('nav_collapsed') === '1';
    const isLight = isLightTheme();
    if (isLight) document.body.classList.add('light-theme');
    applyNavThemeVars(document.documentElement, theme, isLight);

    const sidebar = document.createElement('div');
    sidebar.id = 'ambitio-sidebar';
    sidebar.style.background = `linear-gradient(180deg,${theme.grad1} 0%,${theme.grad2} 50%,${theme.grad3} 100%)`;
    if (isCollapsed) sidebar.classList.add('collapsed');

    /* ─── Sections repliables ───────────────────────────────────────────
       Les modules sont regroupés par section et rendus en accordéons :
         - la section contenant la page active est TOUJOURS ouverte ;
         - les autres suivent l'état mémorisé par l'utilisateur dans
           localStorage ('nav_sections_open_v2'), fermées par défaut ;
         - un rôle qui ne voit qu'une seule section (ex : coach) a une
           liste directe, sans en-tête repliable ;
         - en mode réduit, les en-têtes disparaissent et tous les items
           restent accessibles en icônes + tooltips (géré en CSS).       */
    let secState = {};
    try { secState = JSON.parse(localStorage.getItem('nav_sections_open_v2') || '{}') || {}; } catch (e) { secState = {}; }

    const groups = [];
    modulesTree.forEach(m => {
      const secName = m.section || 'Autres';
      let g = groups.find(x => x.name === secName);
      if (!g) { g = { name: secName, items: [] }; groups.push(g); }
      g.items.push(m);
    });

    const renderModule = m => {
      if (m.children) {
        const childActive = m.children.some(c => path === c.href.split('#')[0]);
        let h = `<div class="nav-item nav-parent${childActive?' open':''}" data-id="${m.id}" data-label="${m.label}">
          <span class="nav-item-icon">${m.icon}</span>
          <span class="nav-item-label">${m.label}</span>
          <span class="nav-parent-caret">▸</span>
        </div>`;
        h += `<div class="nav-children${childActive?' open':''}" data-parent="${m.id}">`;
        m.children.forEach(c => {
          const cActive = path === c.href.split('#')[0];
          h += `<a class="nav-item${cActive?' active':''}" href="${c.href}"${c.newWindow?' target="_blank" rel="noopener"':''} data-id="${c.id}" data-label="${c.label}">
            <span class="nav-item-icon">${c.icon}</span>
            <span class="nav-item-label">${c.label}</span>
          </a>`;
        });
        h += `</div>`;
        return h;
      }
      const isActive   = path === m.href.split('#')[0];
      const badgeClass = m.badge && /^\d+$/.test(m.badge) ? 'nav-item-badge num' : 'nav-item-badge';
      return `<a class="nav-item${isActive?' active':''}" href="${m.href}"${m.newWindow?' target="_blank" rel="noopener"':''} data-id="${m.id}" data-label="${m.label}">
        <span class="nav-item-icon">${m.icon}</span>
        <span class="nav-item-label">${m.label}</span>
        ${m.badge?`<span class="${badgeClass}">${m.badge}</span>`:''}
      </a>`;
    };

    const moduleHasActive = m => m.children
      ? m.children.some(c => path === c.href.split('#')[0])
      : path === m.href.split('#')[0];

    let navHtml = '';
    if (groups.length <= 1) {
      // Une seule section visible : liste directe, pas d'accordéon.
      (groups[0] ? groups[0].items : []).forEach(m => { navHtml += renderModule(m); });
    } else {
      groups.forEach(g => {
        const slug = g.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const hasActive = g.items.some(moduleHasActive);
        const isOpen = hasActive || secState[slug] === true;
        navHtml += `<div class="nav-sec-group${isOpen?' open':''}" data-sec="${slug}">
          <div class="nav-sec-head">
            <span class="nav-sec-label">${g.name}</span>
            <span class="nav-sec-count">${g.items.length}</span>
            <span class="nav-sec-caret">▸</span>
          </div>
          <div class="nav-sec-body">`;
        g.items.forEach(m => { navHtml += renderModule(m); });
        navHtml += `</div></div>`;
      });
    }

    sidebar.innerHTML = `
      <div class="nav-header">
        <div class="nav-logo">A</div>
        <div class="nav-brand">
          <div class="nav-brand-title">Ambitio <span style="opacity:.6">Corp</span></div>
          <div class="nav-rolepill">${roleLabel(role)}</div>
          ${role === 'admin' ? '<div><a class="nav-xswitch" href="https://team.adrienemily.com/" title="Basculer vers la plateforme américaine (team.adrienemily.com)">🇺🇸 US ↗</a></div>' : ''}
        </div>
        <button class="nav-collapse-btn" id="navCollapseBtn" title="Réduire">◀</button>
      </div>
      <div class="nav-items" id="navItems">${navHtml}</div>
      <div class="nav-footer">
        ${role === 'admin' ? `
        <a class="nav-ps-slim" href="https://sales.alteore.com" target="_blank" rel="noopener noreferrer" data-label="Espace Sales" title="Ouvrir sales.alteore.com dans un nouvel onglet">
          <span>📈</span>
          <span class="nav-ps-slim-label">Espace Sales</span>
          <span class="nav-ps-slim-arrow">↗</span>
        </a>
        ` : ''}
        <div class="nav-theme-toggle${isLight ? ' light' : ''}" id="navThemeToggle" title="Thème clair / sombre">
          <div class="nav-theme-switch"></div>
          <span class="nav-theme-label">${isLight ? '☀️ Clair' : '🌙 Sombre'}</span>
        </div>
        <div class="nav-posed-toggle" id="navPosedToggle" title="Mode posé : écran à moitié plié, la page en haut et les commandes en bas" data-label="Mode posé">
          <span>📖</span><span class="lb">Mode posé</span>
        </div>
        <div class="nav-profile-btn" id="navProfileBtn">
          <div class="nav-avatar">${user.initials}</div>
          <div class="nav-profile-info">
            <div class="nav-profile-name">${user.name}</div>
            <div class="nav-profile-role">${user.email}</div>
          </div>
          <span class="nav-profile-caret">⚙</span>
        </div>
        <div class="nav-legal"><a href="/privacy.html" target="_blank">Confidentialité</a> · <a href="/terms.html" target="_blank">Conditions</a></div>
      </div>`;

    document.body.appendChild(sidebar);
    document.body.classList.add('has-sidebar');
    if (isCollapsed) document.body.classList.add('sidebar-collapsed');

    const mobileToggle = document.createElement('button');
    mobileToggle.className = 'nav-mobile-toggle';
    mobileToggle.innerHTML = '☰';
    document.body.appendChild(mobileToggle);

    const overlay = document.createElement('div');
    overlay.className = 'nav-overlay';
    document.body.appendChild(overlay);

    mobileToggle.addEventListener('click', () => { sidebar.classList.toggle('mobile-open'); overlay.classList.toggle('show'); });
    overlay.addEventListener('click', () => {
      sidebar.classList.remove('mobile-open'); overlay.classList.remove('show');
      if (window.AlMobile) window.AlMobile.closeRail();
    });

    const collapseBtn = document.getElementById('navCollapseBtn');
    if (isCollapsed) collapseBtn.innerHTML = '▶';
    collapseBtn.addEventListener('click', () => {
      // iPhone / petit écran : barre d'icônes dépliée par-dessus ou tiroir
      // refermé, sans toucher à la préférence bureau (voir AlMobile).
      if (window.AlMobile && window.AlMobile.handleCollapse()) return;
      const c = sidebar.classList.toggle('collapsed');
      document.body.classList.toggle('sidebar-collapsed', c);
      collapseBtn.innerHTML = c ? '▶' : '◀';
      localStorage.setItem('nav_collapsed', c ? '1' : '0');
    });

    document.getElementById('navProfileBtn').addEventListener('click', openProfileModal);
    if (window.AlMobile) window.AlMobile.onSidebar();

    // Toggle sections repliables — état mémorisé par section (localStorage).
    // NB : la section de la page active est ré-ouverte de force au prochain
    // rendu même si l'utilisateur l'a fermée (voir génération navHtml).
    sidebar.querySelectorAll('.nav-sec-head').forEach(head => {
      head.addEventListener('click', () => {
        const grp = head.parentElement;
        const open = grp.classList.toggle('open');
        try {
          const st = JSON.parse(localStorage.getItem('nav_sections_open_v2') || '{}') || {};
          st[grp.dataset.sec] = open;
          localStorage.setItem('nav_sections_open_v2', JSON.stringify(st));
        } catch (e) {}
      });
    });

    // Toggle sub-nav parents
    sidebar.querySelectorAll('.nav-parent').forEach(parent => {
      parent.addEventListener('click', () => {
        const id = parent.dataset.id;
        const children = sidebar.querySelector('[data-parent="' + id + '"]');
        if (children) {
          parent.classList.toggle('open');
          children.classList.toggle('open');
        }
      });
    });

    // Theme toggle
    document.getElementById('navThemeToggle').addEventListener('click', () => {
      const isNowLight = document.body.classList.toggle('light-theme');
      localStorage.setItem('ambitio_theme', isNowLight ? 'light' : 'dark');
      applyNavThemeVars(document.documentElement, theme, isNowLight);
      const toggle = document.getElementById('navThemeToggle');
      toggle.classList.toggle('light', isNowLight);
      toggle.querySelector('.nav-theme-label').innerHTML = isNowLight ? '☀️ Clair' : '🌙 Sombre';
    });
  }

  function openProfileModal() {
    const role  = getRole();
    const theme = THEMES[role] || THEMES.coach;
    const user  = getUserInfo();
    // Parse défensif : localStorage peut contenir une valeur corrompue
    // (vieille version, conflit multi-tab, bug navigateur). On tolère et
    // repart sur un objet vide plutôt que de crash l'ouverture du modal.
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem('ambitio_profile') || '{}') || {};
    } catch (_) { saved = {}; }

    const backdrop = document.createElement('div');
    backdrop.className = 'profile-modal-backdrop';
    applyNavThemeVars(backdrop, theme, isLightTheme());

    const opt = (val, s) => `<option value="${val}" ${saved.dept===val?'selected':''}>${s}</option>`;

    backdrop.innerHTML = `
      <div class="profile-modal">
        <div class="pm-header">
          <div class="pm-title">Mon profil</div>
          <button class="pm-close" id="pmClose">✕</button>
        </div>
        <div class="pm-avatar-section">
          <div class="pm-avatar-big">${user.initials}</div>
          <div class="pm-avatar-info">
            <div class="pm-avatar-name">${user.name}</div>
            <div class="pm-avatar-role">${roleLabel(role)}</div>
          </div>
        </div>
        <div class="pm-body">
          <div class="pm-section-title">Informations personnelles</div>
          <div class="pm-row">
            <div class="pm-field"><label>Prénom</label><input type="text" id="pmFirstname" value="${saved.firstname||''}" placeholder="Prénom"/></div>
            <div class="pm-field"><label>Nom</label><input type="text" id="pmLastname" value="${saved.lastname||''}" placeholder="Nom"/></div>
          </div>
          <div class="pm-field"><label>Email professionnel</label><input type="email" id="pmEmail" value="${saved.email||user.email}" placeholder="prenom@ambitiocorp.com"/></div>
          <div class="pm-field"><label>Téléphone</label><input type="tel" id="pmPhone" value="${saved.phone||''}" placeholder="+33 6 00 00 00 00"/></div>
          <div class="pm-section-title">Poste & équipe</div>
          <div class="pm-row">
            <div class="pm-field"><label>Titre</label><input type="text" id="pmTitle" value="${saved.title||''}" placeholder="Coach senior / BDR..."/></div>
            <div class="pm-field"><label>Département</label>
              <select id="pmDept">
                <option value="">Choisir...</option>
                ${opt('coaching','Coaching')}${opt('sales','Sales')}${opt('ops','Ops')}${opt('marketing','Marketing')}
              </select>
            </div>
          </div>
          <div class="pm-field"><label>LinkedIn</label><input type="url" id="pmLinkedin" value="${saved.linkedin||''}" placeholder="https://linkedin.com/in/..."/></div>
          <div class="pm-section-title">Préférences</div>
          <div class="pm-field"><label>Bio courte</label><textarea id="pmBio" rows="3" placeholder="Quelques mots sur toi...">${saved.bio||''}</textarea></div>
          <div class="pm-row">
            <div class="pm-field"><label>Langue</label>
              <select id="pmLang">
                <option value="fr" ${saved.lang!=='en'?'selected':''}>Français</option>
                <option value="en" ${saved.lang==='en'?'selected':''}>English</option>
              </select>
            </div>
            <div class="pm-field"><label>Fuseau horaire</label>
              <select id="pmTz">
                <option value="europe_paris" ${saved.tz!=='utc'?'selected':''}>Europe/Paris</option>
                <option value="utc" ${saved.tz==='utc'?'selected':''}>UTC</option>
                <option value="america_ny">America/New_York</option>
              </select>
            </div>
          </div>
          <div class="pm-actions">
            <button class="pm-btn pm-btn-ghost" id="pmCancel">Annuler</button>
            <button class="pm-btn pm-btn-primary" id="pmSave">💾 Sauvegarder</button>
          </div>
          <button class="pm-logout-btn" id="pmLogout">→ Se déconnecter</button>
        </div>
      </div>
      <div class="pm-save-toast" id="pmToast">✅ Profil sauvegardé !</div>`;

    document.body.appendChild(backdrop);

    const close = () => backdrop.remove();
    document.getElementById('pmClose').addEventListener('click', close);
    document.getElementById('pmCancel').addEventListener('click', close);
    backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });

    document.getElementById('pmSave').addEventListener('click', () => {
      const p = {};
      ['Firstname','Lastname','Email','Phone','Title','Dept','Linkedin','Bio','Lang','Tz'].forEach(k => {
        p[k.toLowerCase()] = document.getElementById('pm'+k).value;
      });
      localStorage.setItem('ambitio_profile', JSON.stringify(p));
      const toast = document.getElementById('pmToast');
      toast.classList.add('show');
      setTimeout(() => { toast.classList.remove('show'); setTimeout(close, 300); }, 1800);
    });

    document.getElementById('pmLogout').addEventListener('click', async () => {
      if (window._signOut && window._auth) await window._signOut(window._auth);
      ['ambitio_role','ambitio_name','ambitio_email','ambitio_modules','ambitio_also_coach'].forEach(k => localStorage.removeItem(k));
      window.location.href = 'login.html';
    });
  }

  function init() {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildSidebar);
    else buildSidebar();
  }

  window.AmbitioNav = {
    setAlteoFormsAccess(formIds) {
      if (formIds && formIds.length > 0) {
        localStorage.setItem('ambitio_alteoforms_forms', JSON.stringify(formIds));
      } else {
        localStorage.removeItem('ambitio_alteoforms_forms');
      }
      buildSidebar();
    },

    setRole(role, name, email, modules) {
      localStorage.setItem('ambitio_role', role);
      if (name)  localStorage.setItem('ambitio_name', name);
      if (email) localStorage.setItem('ambitio_email', email);
      if (modules) localStorage.setItem('ambitio_modules', JSON.stringify(modules));
      else localStorage.removeItem('ambitio_modules');
      window._currentRole = role; window._currentUserName = name; window._currentUserEmail = email;
    },
    PERM_KEYS, ROLE_DEFAULTS, PERM_LABELS,
    getUserModules,
    rebuild() {
      /* Pas de chaînage optionnel : nav.js est chargé par toutes les pages,
         et `?.` (ES2020) ferait échouer le parse du fichier entier sur les
         Safari antérieurs à 13.1 — plus aucune navigation, partout. */
      var _oldSidebar = document.getElementById('ambitio-sidebar');
      if (_oldSidebar) _oldSidebar.remove();
      document.querySelectorAll('.nav-mobile-toggle,.nav-overlay').forEach(e => e.remove());
      document.body.classList.remove('has-sidebar','sidebar-collapsed');
      buildSidebar();
    },
    openProfile: openProfileModal,
  };

  init();
})();

/* ═══════════════════════════════════════════════════════════════════════
   TEAM MEMBERS — Source unique de vérité pour l'équipe sales
   ───────────────────────────────────────────────────────────────────────
   Lit le doc _meta/team_members et expose :
     • window.TEAM_MEMBERS         → { slug: memberObj }
     • window.TEAM_MEMBERS_LIST    → array trié par order
     • window.TEAM_MEMBERS_ACTIVE  → array trié, actifs uniquement

   Utilisation depuis n'importe quelle page :
     await window.loadTeamMembers();
     const elodie = window.TEAM_MEMBERS.elodie;
     for (const m of window.TEAM_MEMBERS_ACTIVE) { ... }

   Expose aussi un événement 'team-members-loaded' pour les pages qui
   doivent re-rendre après le chargement.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  window.TEAM_MEMBERS = {};
  window.TEAM_MEMBERS_LIST = [];
  window.TEAM_MEMBERS_ACTIVE = [];
  window._teamMembersLoadPromise = null;
  window._teamMembersLastLoadAt = 0;

  /* ═══ MEMBRES PARTIS — exclusion en dur, source unique (10/09/2026) ═══
     Guillaume Bilcke a quitté la société (07/2026). Son entrée du roster
     porte le slug « guillaumes » (pas « guillaume ») : toutes les listes
     DEPARTED locales ne le reconnaissaient pas, et chaque page qui montre
     les archivés à un admin (« (archivé) », pill 📦) continuait de
     l'afficher. Ici : un membre parti est retiré de TEAM_MEMBERS_LIST et
     TEAM_MEMBERS_ACTIVE (donc de TOUTES les énumérations : sélecteurs,
     pills, filtres, rapports) mais reste dans la map TEAM_MEMBERS avec
     departed:true / active:false pour que l'historique (assignedTo,
     timeline, commissions passées) garde son nom. Rien n'est supprimé en
     base. */
  /* Élodie Vidotto Siarri : fin de mission le 10/10/2026, tout son
     portefeuille repris par Anthony (scripts/transfer-elodie-anthony.js). */
  var TEAM_DEPARTED = { guillaume: 1, guillaumes: 1, elodie: 1 };
  var TEAM_DEPARTED_UIDS = { uEE8DLaCNRZOiztmlBuHmWPSSx52: 1, uEE8DLaCNRZOOiztmlBuHmWPSSx52: 1, IrL8bfOrUfMH2fEPFzuojPT8bQh1: 1 };
  window.TEAM_DEPARTED = TEAM_DEPARTED;
  window.isDepartedMember = function (m) {
    if (!m) return false;
    if (typeof m === 'string') return !!TEAM_DEPARTED[m];
    if (m.departed === true) return true;
    if (m.slug && TEAM_DEPARTED[m.slug]) return true;
    if (m.firebaseUid && TEAM_DEPARTED_UIDS[m.firebaseUid]) return true;
    return false;
  };

  /**
   * Charge (ou recharge) la liste des membres équipe depuis Firestore.
   * Cache 5 min sauf si force=true.
   * @param {boolean} force - bypass le cache
   * @returns {Promise<Array>} - liste triée des membres
   */
  window.loadTeamMembers = async function (force) {
    const now = Date.now();
    const CACHE_MS = 5 * 60 * 1000; // 5 minutes
    if (!force && window._teamMembersLoadPromise && (now - window._teamMembersLastLoadAt) < CACHE_MS) {
      return window._teamMembersLoadPromise;
    }
    // Détection du SDK Firebase utilisé par la page :
    //   - "compat" : sales-* et certaines pages admin (v9.23 compat) →
    //     firebase.firestore() global est dispo.
    //   - "modular" : coaching-*, admin-users/persons, csm-*, login.html (v10) →
    //     les pages exposent window._db, window._doc, window._getDoc, etc.
    var sdkMode = null;
    if (typeof firebase !== 'undefined' && firebase.firestore) {
      sdkMode = 'compat';
    } else if (window._db && window._getDoc && window._doc) {
      sdkMode = 'modular';
    } else {
      console.warn('[loadTeamMembers] Aucun SDK Firebase détecté (ni compat global, ni modular via window._db).');
      return null;
    }
    window._teamMembersLastLoadAt = now;
    window._teamMembersLoadPromise = (async () => {
      var dispatched = false;
      var fireEvent = function (count, ok, error) {
        if (dispatched) return;
        dispatched = true;
        window.dispatchEvent(new CustomEvent('team-members-loaded', {
          detail: { count: count || 0, activeCount: (window.TEAM_MEMBERS_ACTIVE || []).length, ok: !!ok, error: error || null, sdk: sdkMode }
        }));
      };
      try {
        var snap;
        if (sdkMode === 'compat') {
          const db = firebase.firestore();
          snap = await db.collection('_meta').doc('team_members').get();
        } else {
          // modular : snap.exists est une METHODE (pas une propriété comme en compat)
          snap = await window._getDoc(window._doc(window._db, '_meta', 'team_members'));
        }
        // Compat : snap.exists (boolean). Modular : snap.exists() (function).
        var docExists = (typeof snap.exists === 'function') ? snap.exists() : snap.exists;
        if (!docExists) {
          console.warn('[loadTeamMembers] Doc _meta/team_members introuvable. Lance migrate-team-members.js.');
          window.TEAM_MEMBERS = {};
          window.TEAM_MEMBERS_LIST = [];
          window.TEAM_MEMBERS_ACTIVE = [];
          fireEvent(0, false, 'doc-not-found');
          return [];
        }
        const data = snap.data() || {};
        const rawMembers = data.members;
        const map = {};
        const list = [];

        // Le champ `members` peut être stocké soit comme un OBJET (map slug→memberObj),
        // soit comme un ARRAY (Firestore le convertit parfois automatiquement, surtout
        // si les valeurs sont écrites via certains SDK ou si on a fait set() avec un array).
        // On gère les 2 cas en se basant TOUJOURS sur le champ `slug` interne de chaque
        // membre, qui doit être présent dans tous les cas.
        if (Array.isArray(rawMembers)) {
          // Cas ARRAY : on itère et on prend le slug interne de chaque entrée
          for (let i = 0; i < rawMembers.length; i++) {
            const entry = rawMembers[i];
            if (!entry || typeof entry !== 'object') continue;
            const slug = entry.slug || ('m' + i);
            const m = Object.assign({ slug: slug }, entry);
            map[slug] = m;
            list.push(m);
          }
        } else if (rawMembers && typeof rawMembers === 'object') {
          // Cas OBJET : itération classique sur les clés
          Object.keys(rawMembers).forEach(function (slug) {
            const entry = rawMembers[slug];
            if (!entry || typeof entry !== 'object') return;
            // Si l'entry contient déjà un slug interne, on le préfère à la clé externe
            // (au cas où la clé externe soit numérique parce que Firestore a array-ified)
            const realSlug = entry.slug || slug;
            const m = Object.assign({ slug: realSlug }, entry);
            map[realSlug] = m;
            list.push(m);
          });
        } else {
          console.warn('[loadTeamMembers] Champ `members` absent ou format invalide:', rawMembers);
        }

        list.sort(function (a, b) { return (a.order || 999) - (b.order || 999); });
        /* Partis : hors LIST / ACTIVE, conservés dans la map (historique). */
        var roster = list.filter(function (m) {
          if (!window.isDepartedMember(m)) return true;
          m.departed = true; m.active = false; m.inLeadsModule = false; m.eligibleForLeads = false; m.selfBookingOwner = false;
          return false;
        });
        window.TEAM_MEMBERS = map;
        window.TEAM_MEMBERS_LIST = roster;
        window.TEAM_MEMBERS_ACTIVE = roster.filter(function (m) { return m.active !== false; });
        fireEvent(roster.length, true);
        return roster;
      } catch (e) {
        console.error('[loadTeamMembers] erreur', e);
        // Init structures vides pour que les helpers downstream fonctionnent
        if (!window.TEAM_MEMBERS) window.TEAM_MEMBERS = {};
        if (!window.TEAM_MEMBERS_LIST) window.TEAM_MEMBERS_LIST = [];
        if (!window.TEAM_MEMBERS_ACTIVE) window.TEAM_MEMBERS_ACTIVE = [];
        // CRITIQUE : fire l'event MÊME en cas d'erreur, sinon les pages
        // qui attendent team-members-loaded restent bloquées à vie sans
        // jamais déclencher leur logique de fallback. La présence de
        // detail.ok === false leur permet de réagir spécifiquement.
        fireEvent(0, false, e && e.message ? e.message : String(e));
        return [];
      }
    })();
    return window._teamMembersLoadPromise;
  };

  /**
   * Helper synchrone : retourne un membre par slug, ou un fallback "inconnu".
   * Si le membre n'existe pas, retourne un objet placeholder pour éviter les
   * crashes côté UI quand on affiche un assignedTo dont le membre a été
   * complètement supprimé (cas exceptionnel).
   */
  window.getTeamMember = function (slug) {
    if (!slug) return null;
    if (window.TEAM_MEMBERS[slug]) return window.TEAM_MEMBERS[slug];
    return {
      slug: slug,
      shortName: slug,
      displayName: slug,
      initials: (slug[0] || '?').toUpperCase(),
      color: '#6b7280',
      active: false,
      _missing: true
    };
  };

  /**
   * Retourne les options "coach" pour les dropdowns coaching.
   *
   * Source de vérité : _meta/team_members via window.TEAM_MEMBERS_ACTIVE.
   * Inclut tous les membres actifs dont le rôle est `coach` OU `admin`
   * (les admins comme Adrien/Emily restent éligibles comme coach par
   * design — alignement avec l'état historique).
   *
   * Tri par `order` (déjà appliqué sur TEAM_MEMBERS_ACTIVE par
   * loadTeamMembers).
   *
   * Format de retour : array d'objets normalisés
   *   [{ slug, label, color, shortName, displayName, role }, ...]
   *
   * Utilisation typique :
   *   var coaches = window.getCoachOptions();
   *   coaches.forEach(function(c){
   *     h += '<option value="'+c.slug+'">'+c.label+'</option>';
   *   });
   *
   * Si TEAM_MEMBERS n'est pas encore chargé (premier render avant
   * onAuthStateChanged), retourne un array vide. Les pages doivent
   * écouter l'event `team-members-loaded` pour re-render.
   */
  // Fallback hardcoded — équipe coaching connue au 12 mai 2026.
  // Sert de filet de sécurité si TEAM_MEMBERS n'a pas pu être chargé
  // (race au premier paint, rules Firestore pas encore propagées,
  // erreur réseau transitoire, etc.). Permet aux dropdowns de ne JAMAIS
  // être vides en production. Lorsque le dynamique fonctionne, c'est
  // toujours lui qui prime.
  var _COACH_FALLBACK = [
    { slug: 'thomas',  label: 'Thomas',  color: '#3b82f6', shortName: 'Thomas',  displayName: 'Thomas',  role: 'coach' },
    { slug: 'edouard', label: 'Edouard', color: '#10b981', shortName: 'Edouard', displayName: 'Edouard', role: 'coach' },
    { slug: 'flore',   label: 'Flore',   color: '#a855f7', shortName: 'Flore',   displayName: 'Flore',   role: 'coach' },
    { slug: 'emily',   label: 'Emily',   color: '#f59e0b', shortName: 'Emily',   displayName: 'Emily',   role: 'admin' },
    { slug: 'adrien',  label: 'Adrien',  color: '#6366f1', shortName: 'Adrien',  displayName: 'Adrien',  role: 'admin' }
  ];

  /* Vrai si le membre est coach : rôle `coach`, ou double casquette
     (`alsoCoach`, ex. la CSM qui coache aussi). Seule règle à utiliser pour
     « apparaît parmi les coachs » — jamais pour le coach référent du close,
     qui reste réservé au rôle `coach` (décision Adrien 23/11/2026). */
  window.isCoachMember = function (m) {
    return !!m && (String(m.role || '').toLowerCase() === 'coach' || m.alsoCoach === true);
  };

  window.getCoachOptions = function () {
    // 1. Mode normal : TEAM_MEMBERS chargé avec succès
    if (window.TEAM_MEMBERS_ACTIVE && window.TEAM_MEMBERS_ACTIVE.length) {
      var EXCLUDED_ROLES = { sales: 1, setter: 1, closer: 1, closing: 1, csm: 1, setter_ecrit: 1 };
      var filtered = window.TEAM_MEMBERS_ACTIVE.filter(function (m) {
        if (m.alsoCoach === true) return true;
        if (!m.role) return true;
        var r = String(m.role).toLowerCase();
        return !EXCLUDED_ROLES[r];
      });
      if (filtered.length) {
        return filtered.map(function (m) {
          return {
            slug: m.slug,
            label: m.displayName || m.shortName || m.slug,
            color: m.color || '#6b7280',
            shortName: m.shortName || m.displayName || m.slug,
            displayName: m.displayName || m.shortName || m.slug,
            role: m.role || ''
          };
        });
      }
    }
    // 2. Fallback : équipe hardcoded — débloque toujours l'UX
    return _COACH_FALLBACK.slice();
  };

  /**
   * Normalise un nom de coach brut vers son `displayName` canonique
   * tel que défini dans _meta/team_members.
   *
   * Remplace les anciennes regex hardcodées (mick/edou/emil/adri)
   * éparpillées dans coaching.html, coaching-dashboard.html, etc.
   * Pivote dynamiquement sur TEAM_MEMBERS : si on ajoute "Flore" dans
   * admin-users.html, elle est reconnue automatiquement partout.
   *
   * Algorithme :
   *   1. Strip + lowercase + retire accents pour comparaison.
   *   2. Pour chaque membre actif : compare avec displayName, shortName
   *      et slug (chacun aussi normalisé). Match exact OU préfixe d'un
   *      côté ou de l'autre (ex: "Edou" matche "Edouard", "Edouard C"
   *      matche "Edouard").
   *   3. Si match → retourne le `displayName` canonique du membre.
   *   4. Sinon → fallback historique : capitalize le premier mot
   *      (préserve les valeurs legacy stockées dans Firestore qui
   *      référencent un membre supprimé ou un nom libre).
   */
  window.normalizeCoach = function (raw) {
    if (!raw) return '';
    var s = String(raw).trim();
    if (!s) return '';
    var sl = s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    // 1. Lookup dynamique sur TEAM_MEMBERS (mode normal)
    if (window.TEAM_MEMBERS_LIST && window.TEAM_MEMBERS_LIST.length) {
      for (var i = 0; i < window.TEAM_MEMBERS_LIST.length; i++) {
        var m = window.TEAM_MEMBERS_LIST[i];
        if (m.active === false) continue;
        var candidates = [m.displayName, m.shortName, m.slug].filter(Boolean);
        for (var j = 0; j < candidates.length; j++) {
          var c = String(candidates[j]).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
          if (!c) continue;
          if (c === sl || c.startsWith(sl) || sl.startsWith(c)) {
            return m.displayName || m.shortName || m.slug;
          }
        }
      }
    }
    // 2. Fallback : match contre l'équipe hardcoded (Thomas/Edouard/Flore/Emily/Adrien)
    for (var k = 0; k < _COACH_FALLBACK.length; k++) {
      var fb = _COACH_FALLBACK[k];
      var fbc = fb.label.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (fbc === sl || fbc.startsWith(sl) || sl.startsWith(fbc)) return fb.label;
    }
    // 3. Capitalize first word (legacy / nom libre)
    var first = s.split(/[\s.]/)[0];
    return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
  };

  window.getCoachColor = function (rawName) {
    if (!rawName) return '#94a3b8';
    var canon = window.normalizeCoach(rawName);
    if (!canon) return '#94a3b8';
    // 1. Couleur depuis TEAM_MEMBERS
    if (window.TEAM_MEMBERS_LIST && window.TEAM_MEMBERS_LIST.length) {
      for (var i = 0; i < window.TEAM_MEMBERS_LIST.length; i++) {
        var m = window.TEAM_MEMBERS_LIST[i];
        if (!m) continue;
        var label = m.displayName || m.shortName || m.slug;
        if (label === canon && m.color) return m.color;
      }
    }
    // 2. Couleur depuis fallback hardcoded
    for (var k = 0; k < _COACH_FALLBACK.length; k++) {
      if (_COACH_FALLBACK[k].label === canon) return _COACH_FALLBACK[k].color;
    }
    return '#94a3b8';
  };

  // Auto-load dual-SDK : attend qu'un des deux SDK Firebase soit prêt
  // ET qu'un utilisateur soit authentifié avant de query Firestore.
  //
  // - Compat (sales-*) : `firebase.auth().currentUser` + `firebase.firestore()`
  // - Modular (coaching-*, admin-*, csm-*) : pages exposent window._db et
  //   posent window._firebaseReady = true APRÈS leur onAuthStateChanged.
  //   On poll ce flag.
  //
  // Sans cette attente, loadTeamMembers() peut tourner alors que l'auth n'est
  // pas encore montée → permission-denied côté Firestore → fail silencieux.
  function _startTeamMembersLoad() {
    var _hasLoaded = false;
    var tryLoad = function (reason) {
      if (_hasLoaded) return false;
      // Cas A : SDK compat avec auth prête
      if (typeof firebase !== 'undefined' && firebase.firestore && firebase.auth && firebase.auth().currentUser) {
        _hasLoaded = true;
        window.loadTeamMembers();
        initAlteoFormsAccessWatch();
        return true;
      }
      // Cas B : SDK modulaire avec auth confirmée (flag posé par la page)
      if (window._db && window._getDoc && window._doc && window._firebaseReady) {
        _hasLoaded = true;
        window.loadTeamMembers();
        initAlteoFormsAccessWatch();
        return true;
      }
      return false;
    };

    // Premier essai immédiat (cas où tout est déjà prêt au moment du DOMContentLoaded)
    if (tryLoad('initial')) return;

    // S'abonner à onAuthStateChanged côté compat si dispo
    if (typeof firebase !== 'undefined' && firebase.auth) {
      try { firebase.auth().onAuthStateChanged(function () { tryLoad('compat-auth-change'); }); } catch (_) {}
    }

    // Poll régulier — couvre :
    //   - Le cas modulaire (qui n'expose pas d'API global pour s'abonner à l'auth
    //     sans avoir importé onAuthStateChanged dans cette IIFE).
    //   - Le cas compat où Firebase n'est pas encore initialisé.
    // S'arrête dès que _hasLoaded = true. Timeout dur à 15s pour éviter un poll infini.
    var pollStart = Date.now();
    var pollId = setInterval(function () {
      if (tryLoad('poll')) { clearInterval(pollId); return; }
      if (Date.now() - pollStart > 15000) {
        clearInterval(pollId);
        console.warn('[nav.js] team-members non chargé après 15s. SDK détecté:',
          (typeof firebase !== 'undefined' && firebase.firestore) ? 'compat' :
          (window._db ? 'modular (auth en attente)' : 'aucun'));
      }
    }, 200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _startTeamMembersLoad);
  } else {
    _startTeamMembersLoad();
  }

  function initAlteoFormsAccessWatch() {
    // Projette dans localStorage les flags d'accès portés par users/{uid}
    // (AlteoForms, Paiements, Signatures, Formations) pour que buildSidebar()
    // puisse filtrer sans lecture Firestore. Fonctionne avec les DEUX SDK :
    // compat (pages sales / outils) et modulaire (pages coaching / admin —
    // via les helpers window._db / _doc / _getDoc posés par la page).
    function applyUserFlags(userData) {
      var formIds = userData.alteoformsFormIds || [];
      var prev = localStorage.getItem('ambitio_alteoforms_forms');
      var next = JSON.stringify(formIds);
      var payAccess = (userData.paymentsAccess === true || userData.paymentsTrigger === true) ? '1' : '0';
      var prevPay = localStorage.getItem('ambitio_payments_access') || '0';
      var sigAccess = userData.signaturesAccess === true ? '1' : '0';
      var prevSig = localStorage.getItem('ambitio_signatures_access') || '0';
      var fmMap = userData.formationsAccess || {};
      var fmAny = userData.formationsEditor === true;
      for (var k in fmMap) { if (Object.prototype.hasOwnProperty.call(fmMap, k) && fmMap[k] === true) fmAny = true; }
      var fmAccess = fmAny ? '1' : '0';
      var prevFm = localStorage.getItem('ambitio_formations_access') || '0';
      var alsoCoach = userData.alsoCoach === true ? '1' : '0';
      var prevAlsoCoach = localStorage.getItem('ambitio_also_coach') || '0';
      if (alsoCoach === '1') localStorage.setItem('ambitio_also_coach', '1');
      else localStorage.removeItem('ambitio_also_coach');
      var changed = prev !== next || prevPay !== payAccess || prevSig !== sigAccess || prevFm !== fmAccess || prevAlsoCoach !== alsoCoach;
      if (formIds.length > 0) localStorage.setItem('ambitio_alteoforms_forms', next);
      else localStorage.removeItem('ambitio_alteoforms_forms');
      if (payAccess === '1') localStorage.setItem('ambitio_payments_access', '1');
      else localStorage.removeItem('ambitio_payments_access');
      if (sigAccess === '1') localStorage.setItem('ambitio_signatures_access', '1');
      else localStorage.removeItem('ambitio_signatures_access');
      if (fmAccess === '1') localStorage.setItem('ambitio_formations_access', '1');
      else localStorage.removeItem('ambitio_formations_access');
      // buildSidebar() vit dans la première IIFE du fichier : depuis ici on
      // passe par l'API publique pour reconstruire le menu sans recharger.
      if (changed && window.AmbitioNav && typeof window.AmbitioNav.rebuild === 'function') window.AmbitioNav.rebuild();
    }
    function clearFlags() {
      localStorage.removeItem('ambitio_alteoforms_forms');
      localStorage.removeItem('ambitio_formations_access');
      localStorage.removeItem('ambitio_also_coach');
    }
    var role = localStorage.getItem('ambitio_role') || 'coach';

    // Cas A : SDK compat
    if (typeof firebase !== 'undefined' && firebase.auth) {
      firebase.auth().onAuthStateChanged(async function(user) {
        if (!user) { clearFlags(); return; }
        if (role === 'admin') return; // admin always has access
        try {
          var snap = await firebase.firestore().collection('users').doc(user.uid).get();
          applyUserFlags(snap.exists ? snap.data() : {});
        } catch(e) { console.warn('[nav] alteoforms access check:', e); }
      });
      return;
    }
    // Cas B : SDK modulaire — la page a déjà confirmé l'auth (_firebaseReady)
    if (window._db && window._doc && window._getDoc && window._auth && window._auth.currentUser) {
      if (role === 'admin') return;
      (async function() {
        try {
          var snapM = await window._getDoc(window._doc(window._db, 'users', window._auth.currentUser.uid));
          applyUserFlags(snapM.exists() ? snapM.data() : {});
        } catch(e2) { console.warn('[nav] access check (modular):', e2); }
      })();
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // INBOX WIDGET — auto-injection conditionnelle
  // Le widget de notifications SMS/appels est chargé uniquement pour les
  // rôles `sales` et `admin`. Les coachs ne le voient jamais.
  //
  // L'injection se fait au plus tôt (au load de nav.js) pour que les notifs
  // soient présentes même sur les pages coaching consultées par un admin.
  // Le filtrage final par rôle est fait DANS inbox-widget.js (via
  // onAuthStateChanged + lookup users/{uid}.role), donc on peut l'injecter
  // sans risque ici.
  // ─────────────────────────────────────────────────────────────────────────
  function injectInboxWidget() {
    if (window.__inboxWidgetInjected) return;
    window.__inboxWidgetInjected = true;

    // CSS
    if (!document.querySelector('link[data-inbox-widget]')) {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'inbox-widget.css';
      link.setAttribute('data-inbox-widget', '1');
      document.head.appendChild(link);
    }
    // JS
    if (!document.querySelector('script[data-inbox-widget]')) {
      var script = document.createElement('script');
      script.src = 'inbox-widget.js';
      script.defer = true;
      script.setAttribute('data-inbox-widget', '1');
      document.head.appendChild(script);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // INFOS ÉQUIPE — cloche en haut à droite + popup des annonces (10/09/2026)
  // Injecté sur TOUTES les pages internes. alteore-infos.js ne dépend d'aucun
  // SDK Firebase (API REST + jeton de l'utilisateur), il s'active seulement
  // quand un rôle est en session et qu'un utilisateur est connecté.
  // ─────────────────────────────────────────────────────────────────────────
  function injectInfosWidget() {
    if (window.__infosWidgetInjected) return;
    window.__infosWidgetInjected = true;
    if (!document.querySelector('script[data-infos-widget]')) {
      var script = document.createElement('script');
      script.src = 'alteore-infos.js';
      script.defer = true;
      script.setAttribute('data-infos-widget', '1');
      document.head.appendChild(script);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // FÉLICITATIONS AU SETTER — pop-up « une vente vient d'être conclue grâce à
  // toi » (07/10/2026). alteore-celebration.js lit sale_celebrations (API REST
  // + jeton de l'utilisateur, aucun SDK) : seul le setter destinataire voit
  // le sien, il ne s'affiche qu'une fois.
  // ─────────────────────────────────────────────────────────────────────────
  function injectCelebrationWidget() {
    if (window.__celebrationWidgetInjected) return;
    window.__celebrationWidgetInjected = true;
    if (!document.querySelector('script[data-celebration-widget]')) {
      var script = document.createElement('script');
      script.src = 'alteore-celebration.js';
      script.defer = true;
      script.setAttribute('data-celebration-widget', '1');
      document.head.appendChild(script);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // COMPTES À ACTIVER — pop-up admin « X a créé son accès » (09/10/2026).
  // alteore-pending-users.js ne s'active que pour les admins : il liste les
  // users en status 'pending_activation' (mot de passe choisi via
  // set-password.html, compte encore verrouillé).
  // ─────────────────────────────────────────────────────────────────────────
  // + COMPTES GOOGLE DÉCONNECTÉS (15/10/2026) : alteore-mail-health.js,
  // encart admin tant qu'un compte figure dans _config/mail_health.
  function injectPendingUsersWidget() {
    if (window.__pendingUsersWidgetInjected) return;
    window.__pendingUsersWidgetInjected = true;
    if (!document.querySelector('script[data-pending-users-widget]')) {
      var script = document.createElement('script');
      script.src = 'alteore-pending-users.js';
      script.defer = true;
      script.setAttribute('data-pending-users-widget', '1');
      document.head.appendChild(script);
    }
    if (!document.querySelector('script[data-mail-health-widget]')) {
      var mh = document.createElement('script');
      mh.src = 'alteore-mail-health.js';
      mh.defer = true;
      mh.setAttribute('data-mail-health-widget', '1');
      document.head.appendChild(mh);
    }
    // + DÉMARRAGES DIFFÉRÉS (30/10/2026) : alteore-demarrages.js, encart admin
    // et CSM pour les clients qui démarrent dans moins de 7 jours ou bloqués.
    if (!document.querySelector('script[data-demarrages-widget]')) {
      var dm = document.createElement('script');
      dm.src = 'alteore-demarrages.js';
      dm.defer = true;
      dm.setAttribute('data-demarrages-widget', '1');
      document.head.appendChild(dm);
    }
    // + SOLVABILITÉ (30/10/2026) : alteore-scoring.js, pop-ups de demande
    // (admin) et de réponse (closer), panneau de la fiche.
    if (!window.ScoringWidget && !document.querySelector('script[data-scoring-widget],script[src="alteore-scoring.js"]')) {
      var sw = document.createElement('script');
      sw.src = 'alteore-scoring.js';
      sw.defer = true;
      sw.setAttribute('data-scoring-widget', '1');
      document.head.appendChild(sw);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // RELANCES IA — pop-up « relance proposée » au closer du deal (programme IA
  // 10/2026). ai-followup-popup.js ne s'active que pour sales / admin et
  // n'envoie RIEN sans un clic « Envoyer » (règle d'or : l'IA propose).
  // ─────────────────────────────────────────────────────────────────────────
  function injectAiFollowupWidget() {
    if (window.__aiFollowupInjected) return;
    window.__aiFollowupInjected = true;
    // + barre de commande ⌘K (tous rôles internes) — chaque script vérifie
    //   lui-même le rôle. (L'orbe vocal « Demande à Alteore » a été retiré le
    //   06/11/2026 : inutilisé, il consommait des crédits ElevenLabs.)
    ['ai-followup-popup.js', 'ai-cmdk.js'].forEach(function (src) {
      if (document.querySelector('script[src="' + src + '"]')) return;
      var script = document.createElement('script');
      script.src = src;
      script.defer = true;
      script.setAttribute('data-ai-followup', '1');
      document.head.appendChild(script);
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // AIDE TEAM — bulle « ? » + guidage « Montre-moi » (14/10/2026).
  // aide-widget.js ne s'active que pour sales / admin (rôle vérifié dans le
  // widget) ; aide-guide.js reprend un guidage en cours après un changement
  // de page (état en sessionStorage). Absents du bac à sable : sandbox-frame
  // retire nav.js des pages miroir.
  // ─────────────────────────────────────────────────────────────────────────
  function injectAideWidget() {
    if (window.__aideWidgetInjected) return;
    window.__aideWidgetInjected = true;
    ['aide-guide.js', 'aide-widget.js'].forEach(function (src) {
      if (document.querySelector('script[src="' + src + '"]')) return;
      var script = document.createElement('script');
      script.src = src;
      script.defer = true;
      script.setAttribute('data-aide-widget', '1');
      document.head.appendChild(script);
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // ACTIVITY TRACKER — connexions et temps d'activité par utilisateur
  // Alimente user_activity/* via POST /api/user-activity { action:'beat' }.
  // Lu par admin-users.html (section « Activité de connexion »).
  //
  // Un signal part :
  //   - au chargement de la page (throttle 60 s entre deux pages) ;
  //   - toutes les 5 min tant que l'onglet est visible ;
  //   - au passage en arrière-plan / fermeture (fetch keepalive), si au
  //     moins 30 s de temps visible se sont accumulées.
  // Le client ne mesure que le temps d'onglet VISIBLE (activeMs). C'est le
  // serveur qui décide de l'ouverture d'une nouvelle connexion (écart > 30
  // min, ou `login:true` quand on arrive depuis login.html).
  // Dual SDK : compat → firebase.auth().currentUser ; modulaire → window._auth.
  // Aucune erreur n'est remontée à l'utilisateur : le traceur est silencieux.
  // ─────────────────────────────────────────────────────────────────────────
  var ACT_BEAT_MS = 5 * 60 * 1000;
  var ACT_MIN_FLUSH_MS = 30 * 1000;
  var ACT_NAV_THROTTLE_MS = 60 * 1000;
  var ACT_LS_LAST = 'ambitio_act_last';

  function initActivityTracker() {
    if (window.__activityTrackerInit) return;
    window.__activityTrackerInit = true;
    if (typeof fetch !== 'function') return;

    var visibleSince = (document.visibilityState === 'visible') ? Date.now() : null;
    var pendingMs = 0;
    // Calculé ici : AL_PAGE_NAME est une const du PREMIER bloc de nav.js,
    // invisible depuis celui-ci. Sa référence levait une ReferenceError au
    // premier signal, après `sending = true` : le traceur restait bloqué et
    // user_activity n'a rien reçu du 10/09 au 16/10/2026.
    var pageName = (window.location.pathname.split('/').pop() || 'index.html').replace(/\.html$/, '');
    var sending = false;
    var started = false;
    var fromLogin = /login\.html/.test(document.referrer || '');

    function getUser() {
      try {
        if (typeof firebase !== 'undefined' && firebase.auth && firebase.auth().currentUser) return firebase.auth().currentUser;
      } catch (_) {}
      if (window._auth && window._auth.currentUser) return window._auth.currentUser;
      return null;
    }

    function flushVisible() {
      if (visibleSince) {
        var now = Date.now();
        pendingMs += Math.max(0, now - visibleSince);
        visibleSince = now;
      }
    }

    function lastBeatAt() {
      try { return parseInt(localStorage.getItem(ACT_LS_LAST), 10) || 0; } catch (_) { return 0; }
    }
    function markBeat() {
      try { localStorage.setItem(ACT_LS_LAST, String(Date.now())); } catch (_) {}
    }

    function beat(reason) {
      var user = getUser();
      if (!user) return;
      flushVisible();
      var ms = pendingMs;
      var login = fromLogin;
      if (reason === 'hide' && ms < ACT_MIN_FLUSH_MS) return;
      if ((reason === 'load' || reason === 'show') && !login &&
          ms < ACT_MIN_FLUSH_MS && (Date.now() - lastBeatAt()) < ACT_NAV_THROTTLE_MS) return;
      if (sending) return;
      sending = true;
      pendingMs = 0;
      fromLogin = false;
      markBeat();
      var payload = JSON.stringify({ action: 'beat', page: pageName, activeMs: Math.round(ms), reason: reason, login: login });
      Promise.resolve(user.getIdToken()).then(function (token) {
        return fetch('/api/user-activity', {
          method: 'POST',
          keepalive: reason === 'hide',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
          body: payload
        });
      }).then(function (resp) {
        if (!resp || !resp.ok) throw new Error('http ' + (resp && resp.status));
      }).catch(function () {
        // Réseau ou token indisponible : on re-créditera au prochain signal.
        pendingMs += ms;
        if (login) fromLogin = true;
      }).then(function () { sending = false; });
    }

    // ─── JOURNAL DES CLICS ET DES PAGES (16/10/2026, module Pilotage équipe) ──
    // Chaque page ouverte, chaque clic sur un bouton / lien / onglet / case,
    // chaque choix dans une liste déroulante : libellé visible de l'élément,
    // page, et prospect concerné quand l'élément le porte (data-lead…, data-id
    // dans Leads Live / Pipeline, ou ?leadId= dans l'URL). JAMAIS le contenu de
    // ce qui est tapé dans un champ. Tampon en mémoire + localStorage (survit
    // au changement de page), envoyé toutes les 30 s par lots à
    // /api/user-activity { action:'events' } → user_events (Admin SDK).
    // Lu par admin-pilotage.html (onglet Journal). Silencieux en cas d'erreur.
    var EV_LS = 'ambitio_ev_buf';
    var EV_FLUSH_MS = 30 * 1000;
    var EV_MAX_BUF = 400;
    var EV_SEL = 'button,a,[role="button"],[role="tab"],[role="menuitem"],[data-action],summary,' +
      'input[type="checkbox"],input[type="radio"],input[type="submit"],input[type="button"],[onclick]';
    var EV_LEAD_PAGES = { 'sales-leads': 1, 'sales-crm': 1, 'sales-contact': 1, 'sales-retargeting': 1, 'sales-clients': 1 };
    var evBuf = [];
    var evSending = false;
    var pageShownAt = (document.visibilityState === 'visible') ? Date.now() : null;
    var pageVisibleMs = 0;
    try { evBuf = JSON.parse(localStorage.getItem(EV_LS) || '[]') || []; } catch (_) { evBuf = []; }
    if (!(evBuf instanceof Array)) evBuf = [];

    function evSave() {
      try { localStorage.setItem(EV_LS, JSON.stringify(evBuf.slice(-EV_MAX_BUF))); } catch (_) {}
    }
    function evClean(v, n) {
      return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n || 80);
    }
    function evLabel(el) {
      var t = el.getAttribute('aria-label') || el.getAttribute('title') || '';
      if (!t) {
        var tag = el.tagName;
        if (tag === 'INPUT') {
          var ty = (el.getAttribute('type') || '').toLowerCase();
          if (ty === 'submit' || ty === 'button') t = el.value;
          else {
            var lab = el.id ? document.querySelector('label[for="' + el.id.replace(/"/g, '') + '"]') : null;
            t = (lab && (lab.innerText || lab.textContent)) || (el.closest('label') && (el.closest('label').innerText || '')) || el.name || el.id || ty;
          }
        } else {
          t = el.innerText || el.textContent || '';
        }
      }
      return evClean(t, 80);
    }
    function evLead(el) {
      var x = el.closest('[data-lead],[data-lead-id],[data-leadid]');
      if (x) return x.getAttribute('data-lead') || x.getAttribute('data-lead-id') || x.getAttribute('data-leadid');
      if (EV_LEAD_PAGES[pageName]) {
        var y = el.closest('[data-id]');
        if (y) return y.getAttribute('data-id');
      }
      try {
        var q = new URLSearchParams(window.location.search);
        return q.get('leadId') || q.get('lead') || (pageName === 'sales-contact' ? q.get('id') : null);
      } catch (_) { return null; }
    }
    function evPush(e) {
      e.t = Date.now();
      e.p = pageName;
      evBuf.push(e);
      if (evBuf.length > EV_MAX_BUF) evBuf = evBuf.slice(-EV_MAX_BUF);
      evSave();
    }
    function evFlush(keep) {
      if (evSending || !evBuf.length) return;
      var user = getUser();
      if (!user) return;
      var batch = evBuf.slice(0, 150);
      evSending = true;
      Promise.resolve(user.getIdToken()).then(function (token) {
        return fetch('/api/user-activity', {
          method: 'POST',
          keepalive: !!keep,
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
          body: JSON.stringify({ action: 'events', events: batch })
        });
      }).then(function (resp) {
        if (!resp || !resp.ok) throw new Error('http ' + (resp && resp.status));
        evBuf = evBuf.slice(batch.length);
        evSave();
      }).catch(function () { /* on réessaiera au prochain envoi */ })
        .then(function () { evSending = false; });
    }
    document.addEventListener('click', function (e) {
      try {
        var t = e.target;
        var el = t && t.closest ? t.closest(EV_SEL) : null;
        if (!el) return;
        var ev = { k: 'click', l: evLabel(el) };
        var a = el.getAttribute('data-action') || el.getAttribute('data-tab') || '';
        if (a) ev.a = evClean(a, 40);
        if (el.tagName === 'A' && el.getAttribute('href')) {
          var href = el.getAttribute('href');
          if (href.charAt(0) !== '#' && !/^javascript:/i.test(href)) ev.h = evClean(href.split('?')[0], 120);
        }
        if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) ev.v = el.checked ? 'coché' : 'décoché';
        var lead = evLead(el);
        if (lead) ev.lead = evClean(lead, 80);
        if (!ev.l && !ev.a && !ev.h) return;
        evPush(ev);
      } catch (_) {}
    }, true);
    document.addEventListener('change', function (e) {
      try {
        var el = e.target;
        if (!el || el.tagName !== 'SELECT') return;
        var opt = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
        var ev = { k: 'change', l: evLabel(el) || evClean(el.name || el.id, 40), v: evClean(opt ? (opt.text || opt.value) : '', 80) };
        var lead = evLead(el);
        if (lead) ev.lead = evClean(lead, 80);
        evPush(ev);
      } catch (_) {}
    }, true);
    function evPageMs() {
      var ms = pageVisibleMs;
      if (pageShownAt) ms += Date.now() - pageShownAt;
      return Math.round(ms);
    }
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') pageShownAt = Date.now();
      else if (pageShownAt) { pageVisibleMs += Date.now() - pageShownAt; pageShownAt = null; evFlush(true); }
    });
    window.addEventListener('pagehide', function () {
      evPush({ k: 'leave', ms: evPageMs() });
      evFlush(true);
    });
    setInterval(function () { evFlush(false); }, EV_FLUSH_MS);
    var evPageLogged = false;
    function evStart() {
      if (evPageLogged) return;
      evPageLogged = true;
      var lead = null;
      try { var q = new URLSearchParams(window.location.search); lead = q.get('leadId') || q.get('lead') || (pageName === 'sales-contact' ? q.get('id') : null); } catch (_) {}
      var ev = { k: 'page', l: evClean(document.title, 80) };
      if (lead) ev.lead = evClean(lead, 80);
      evPush(ev);
      setTimeout(function () { evFlush(false); }, 3000);
    }

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') {
        visibleSince = Date.now();
        if (started) beat('show');
      } else {
        flushVisible();
        visibleSince = null;
        if (started) beat('hide');
      }
    });
    window.addEventListener('pagehide', function () {
      flushVisible();
      visibleSince = null;
      if (started) beat('hide');
    });
    setInterval(function () {
      if (started && document.visibilityState === 'visible') beat('interval');
    }, ACT_BEAT_MS);

    // Démarrage : attend qu'un des deux SDK expose un utilisateur authentifié.
    function tryStart() {
      if (started) return true;
      if (!getUser()) return false;
      started = true;
      beat('load');
      evStart();
      return true;
    }
    if (tryStart()) return;
    if (typeof firebase !== 'undefined' && firebase.auth) {
      try { firebase.auth().onAuthStateChanged(function () { tryStart(); }); } catch (_) {}
    }
    var pollStart = Date.now();
    var pollId = setInterval(function () {
      if (tryStart() || (Date.now() - pollStart) > 30000) clearInterval(pollId);
    }, 500);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // MES NOTES — compteur des consignes non lues sur l'entrée de menu, pour la
  // CSM uniquement (10/2026). GET /api/csm-consignes?count=1, rafraîchi toutes
  // les 5 min ; csm-notes.html et le cockpit le relancent après un « J'ai lu »
  // via window.alteoRefreshCsmNotesBadge(). Silencieux en cas d'erreur.
  // ─────────────────────────────────────────────────────────────────────────
  function initCsmNotesBadge() {
    if (window.__csmNotesBadgeInit) return;
    window.__csmNotesBadgeInit = true;
    if (typeof fetch !== 'function') return;
    if ((localStorage.getItem('ambitio_role') || '') !== 'csm') return;
    var count = 0;

    function getUser() {
      try {
        if (typeof firebase !== 'undefined' && firebase.auth && firebase.auth().currentUser) return firebase.auth().currentUser;
      } catch (_) {}
      if (window._auth && window._auth.currentUser) return window._auth.currentUser;
      return null;
    }
    function put(el, before) {
      if (!el) return;
      var b = el.querySelector('[data-csm-notes-badge]');
      if (!count) { if (b) b.parentNode.removeChild(b); return; }
      if (!b) {
        b = document.createElement('span');
        b.className = 'nav-item-badge num';
        b.setAttribute('data-csm-notes-badge', '1');
        var ref = before ? el.querySelector(before) : null;
        if (ref) el.insertBefore(b, ref); else el.appendChild(b);
      }
      b.textContent = String(count);
    }
    function apply() {
      put(document.querySelector('a.nav-item[data-id="csm-notes"]'), null);
      put(document.querySelector('.nav-parent[data-id="nav-csm"]'), '.nav-parent-caret');
    }
    function refresh() {
      var user = getUser();
      if (!user) return;
      user.getIdToken().then(function (tok) {
        return fetch('/api/csm-consignes?count=1', { headers: { Authorization: 'Bearer ' + tok } });
      }).then(function (r) { return r.json(); }).then(function (j) {
        if (j && j.ok !== false) { count = Number(j.unread) || 0; apply(); }
      }).catch(function () {});
    }
    window.alteoRefreshCsmNotesBadge = refresh;
    window.addEventListener('team-members-loaded', apply);
    var pollStart = Date.now();
    var pollId = setInterval(function () {
      if (getUser()) { clearInterval(pollId); refresh(); setInterval(refresh, 5 * 60 * 1000); }
      else if ((Date.now() - pollStart) > 30000) clearInterval(pollId);
    }, 500);
  }

  /* Lecteur funnel : aucun widget d'équipe (boîte de réception, annonces,
     comptes à activer…) — il n'en a ni l'usage ni les droits. */
  if (localStorage.getItem('ambitio_role') === 'funnel_viewer') return;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { injectInboxWidget(); injectInfosWidget(); injectCelebrationWidget(); injectPendingUsersWidget(); injectAiFollowupWidget(); injectAideWidget(); initActivityTracker(); initCsmNotesBadge(); });
  } else {
    injectInboxWidget();
    injectInfosWidget();
    injectCelebrationWidget();
    injectPendingUsersWidget();
    injectAiFollowupWidget();
    injectAideWidget();
    initActivityTracker();
    initCsmNotesBadge();
  }
})();


/* ═══════════════════════════════════════════════════════════════════════
   MOBILE / IPHONE FOLD — couche responsive commune (29/10/2026)
   ───────────────────────────────────────────────────────────────────────
   Pose sur <html> le mode d'affichage (al-mode-desk / compact / phone, cf.
   mobile.css), charge mobile.css, range les boutons flottants sous un seul
   bouton sur petit écran et gère le « Mode posé » (écran à moitié plié :
   la page en haut, un panneau de commandes en bas).
     - viewport : ajoute maximum-scale=1 → Safari iOS ne zoome plus tout
       seul quand on touche un champ (< 16 px) ; le pincement reste possible.
     - compact (769–1099 px) : sidebar en barre d'icônes, le bouton ▶ la
       déplie PAR-DESSUS le contenu, sans mémoriser (nav_collapsed reste
       la préférence du bureau).
     - phone (≤ 768 px) : tiroir ☰, toujours avec les libellés.
     - Mode posé : automatique si Safari expose la pliure (Viewport
       Segments), sinon bouton « 📖 Mode posé » du pied de sidebar
       (écrans tactiles, écran déplié). Préférence : localStorage
       al_posture = 'on' ; le quitter coupe aussi l'auto pour la session.
   Exposé : window.AlMobile (utilisé par buildSidebar). ES5.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  if (window.AlMobile) return;
  var de = document.documentElement;
  var IN_FRAME = false;
  try { IN_FRAME = window.self !== window.top; } catch (e) { IN_FRAME = true; }

  (function fixViewport() {
    var m = document.querySelector('meta[name="viewport"]');
    if (!m) {
      m = document.createElement('meta'); m.setAttribute('name', 'viewport');
      m.setAttribute('content', 'width=device-width,initial-scale=1');
      document.head.appendChild(m);
    }
    var c = m.getAttribute('content') || '';
    if (!/maximum-scale/.test(c) && !/user-scalable\s*=\s*no/.test(c)) m.setAttribute('content', c + ',maximum-scale=1');
  })();

  (function injectSheet() {
    var link = document.querySelector('link[href="mobile.css"]');
    if (!link) {
      link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'mobile.css';
      document.head.appendChild(link);
    }
    // Comme theme-light.css : en fin de <body> pour passer après le CSS de la page.
    function moveToEnd() { document.body.appendChild(link); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', moveToEnd);
    else moveToEnd();
  })();

  function mq(q) { return window.matchMedia ? window.matchMedia(q) : { matches: false }; }
  function onMq(m, fn) { if (!m) return; if (m.addEventListener) m.addEventListener('change', fn); else if (m.addListener) m.addListener(fn); }
  var MQ_PHONE = mq('(max-width: 768px)');
  var MQ_COMPACT = mq('(min-width: 769px) and (max-width: 1099px)');
  var MQ_TOUCH = mq('(hover: none) and (pointer: coarse)');
  function mode() { return MQ_PHONE.matches ? 'phone' : (MQ_COMPACT.matches ? 'compact' : 'desk'); }

  /* ── Sidebar ─────────────────────────────────────────────────────── */
  function sidebarEls() {
    return { sb: document.getElementById('ambitio-sidebar'), ov: document.querySelector('.nav-overlay'), btn: document.getElementById('navCollapseBtn') };
  }
  function syncSidebar() {
    var e = sidebarEls(), m = mode();
    if (!e.sb || !document.body) return;
    e.sb.classList.remove('mobile-open');
    if (e.ov) e.ov.classList.remove('show');
    if (m === 'desk') {
      var c = localStorage.getItem('nav_collapsed') === '1';
      e.sb.classList.toggle('collapsed', c);
      document.body.classList.toggle('sidebar-collapsed', c);
      if (e.btn) { e.btn.innerHTML = c ? '▶' : '◀'; e.btn.title = 'Réduire'; }
    } else if (m === 'compact') {
      e.sb.classList.add('collapsed');
      document.body.classList.add('sidebar-collapsed');
      if (e.btn) { e.btn.innerHTML = '▶'; e.btn.title = 'Déplier le menu'; }
    } else {
      e.sb.classList.remove('collapsed');
      document.body.classList.remove('sidebar-collapsed');
      if (e.btn) { e.btn.innerHTML = '✕'; e.btn.title = 'Fermer le menu'; }
    }
  }
  // Clic sur ◀/▶ : renvoie true si le mode mobile l'a pris en charge.
  function handleCollapse() {
    var e = sidebarEls(), m = mode();
    if (m === 'desk' || !e.sb) return false;
    if (m === 'compact') {
      var opening = e.sb.classList.contains('collapsed');
      e.sb.classList.toggle('collapsed', !opening);
      if (e.ov) e.ov.classList.toggle('show', opening);
      if (e.btn) e.btn.innerHTML = opening ? '◀' : '▶';
    } else {
      e.sb.classList.remove('mobile-open');
      if (e.ov) e.ov.classList.remove('show');
    }
    return true;
  }
  function closeRail() {
    var e = sidebarEls();
    if (mode() === 'compact' && e.sb) { e.sb.classList.add('collapsed'); if (e.btn) e.btn.innerHTML = '▶'; }
  }

  /* ── Boutons flottants regroupés ─────────────────────────────────── */
  var FABS = [
    { s: '#ambitio-inbox-fab', label: 'Messages', ic: '🔔', isNew: function (el) { var b = el.querySelector('.iw-fab-badge'); return !!(b && !b.classList.contains('hidden')); } },
    { s: '#alteoInfosBell', label: 'Infos équipe', ic: '📣', isNew: function (el) { return el.classList.contains('has-new'); } },
    { s: '.aidw-fab', label: 'Aide', ic: '❓' }
  ];
  var FAB_SEL = FABS.map(function (f) { return f.s; }).join(',');
  var launcher = null, labels = null, fabCount = -1;
  function presentFabs() {
    var out = [];
    FABS.forEach(function (f) { var el = document.querySelector(f.s); if (el && el.isConnected) out.push({ f: f, el: el }); });
    return out;
  }
  function grouped() { return de.classList.contains('al-fabs-grouped'); }
  function layoutFabs() {
    var list = presentFabs();
    if (!grouped()) {
      list.forEach(function (x) { ['bottom', 'right', 'top', 'left'].forEach(function (p) { x.el.style.removeProperty(p); }); });
      if (labels) labels.innerHTML = '';
      return;
    }
    var open = de.classList.contains('al-fabs-open'), h = '';
    // Base = haut réel du bouton « + » (il peut être remonté par page au-dessus
    // d'une zone de saisie fixée en bas : --al-fab-lift dans mobile.css).
    // Base = haut réel du bouton « + », axe = son centre : il peut être remonté
    // par page (--al-fab-lift) ou rangé dans la colonne système (al-side-col).
    var base = 14 + 50, axis = null, lbRight = null;
    if (launcher && launcher.offsetWidth) {
      var lr = launcher.getBoundingClientRect();
      base = Math.round(window.innerHeight - lr.top);
      axis = Math.round(window.innerWidth - (lr.left + lr.width / 2));
      lbRight = Math.round(window.innerWidth - lr.left + 12);
    }
    list.forEach(function (x, i) {
      var w = x.el.offsetWidth || 50;
      var b = base + 14 + i * 60 + Math.round((50 - (x.el.offsetHeight || 50)) / 2);
      x.el.style.setProperty('top', 'auto', 'important');
      x.el.style.setProperty('left', 'auto', 'important');
      x.el.style.setProperty('bottom', b + 'px', 'important');
      x.el.style.setProperty('right', axis !== null ? Math.round(axis - w / 2) + 'px' : 'calc(' + Math.round(14 + (50 - w) / 2) + 'px + var(--al-safe-r, 0px))', 'important');
      if (open) h += '<span class="al-fab-lb" style="bottom:' + (base + 14 + i * 60 + 13) + 'px' + (lbRight !== null ? ';right:' + lbRight + 'px' : '') + '">' + x.f.label + '</span>';
    });
    if (labels) labels.innerHTML = h;
  }
  function setFabsOpen(open) {
    de.classList.toggle('al-fabs-open', !!open);
    if (launcher) launcher.setAttribute('aria-expanded', open ? 'true' : 'false');
    layoutFabs();
  }
  function refreshFabs() {
    if (!launcher) return;
    var list = presentFabs(), anyNew = false;
    list.forEach(function (x) { if (x.f.isNew && x.f.isNew(x.el)) anyNew = true; });
    launcher.classList.toggle('empty', !list.length);
    launcher.classList.toggle('has-new', anyNew);
    // Les widgets (aide, IA, messages…) arrivent après coup : on recale le
    // groupe et le panneau du mode posé quand leur nombre change.
    if (list.length !== fabCount) {
      fabCount = list.length;
      if (grouped()) layoutFabs();
      if (de.classList.contains('al-posed')) buildPanel();
    }
    refreshPanelBadges();
  }
  function buildLauncher() {
    if (launcher || IN_FRAME || !document.body) return;
    var scrim = document.createElement('div'); scrim.id = 'al-fab-scrim';
    labels = document.createElement('div'); labels.id = 'al-fab-labels';
    launcher = document.createElement('button');
    launcher.id = 'al-fab-launcher'; launcher.type = 'button'; launcher.className = 'empty';
    launcher.setAttribute('aria-label', 'Outils : messages, infos, IA, aide');
    launcher.setAttribute('aria-expanded', 'false');
    launcher.innerHTML = '<span class="al-fab-ic">+</span><span class="al-fab-dot"></span>';
    document.body.appendChild(scrim); document.body.appendChild(labels); document.body.appendChild(launcher);
    launcher.addEventListener('click', function () { setFabsOpen(!de.classList.contains('al-fabs-open')); });
    scrim.addEventListener('click', function () { setFabsOpen(false); });
    // Un bouton choisi → on replie le groupe (son panneau s'ouvre normalement).
    document.addEventListener('click', function (ev) {
      if (!grouped() || !de.classList.contains('al-fabs-open')) return;
      var t = ev.target && ev.target.closest ? ev.target.closest(FAB_SEL) : null;
      if (t) setTimeout(function () { setFabsOpen(false); }, 0);
    }, true);
    setInterval(refreshFabs, 1500);
    refreshFabs();
  }

  /* ── Mode posé ───────────────────────────────────────────────────── */
  var POSE_KEY = 'al_posture', POSE_OFF = 'al_posture_off';
  function segments() {
    try {
      var vs = window.viewport && window.viewport.segments;
      if (vs && vs.length === 2 && Math.abs(vs[0].x - vs[1].x) < 2 && vs[1].y > vs[0].y) {
        return { top: Math.round(vs[0].height), gap: Math.max(0, Math.round(vs[1].y - (vs[0].y + vs[0].height))) };
      }
    } catch (e) {}
    if (mq('(vertical-viewport-segments: 2)').matches) return { top: 0, gap: 0 };
    return null;
  }
  // Écran déplié uniquement : plié (≈ 390 px de petit côté), le mode posé n'a pas de sens.
  function canPose() { return !IN_FRAME && Math.min(window.innerWidth, window.innerHeight) >= 560; }
  function posedWanted() {
    if (!canPose()) return false;
    var off = false; try { off = sessionStorage.getItem(POSE_OFF) === '1'; } catch (e) {}
    if (localStorage.getItem(POSE_KEY) === 'on') return true;
    return !off && !!segments();
  }
  var panel = null;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function buildPanel() {
    var sb = document.getElementById('ambitio-sidebar');
    if (!document.body) return;
    if (!panel) {
      panel = document.createElement('div'); panel.id = 'al-posed-panel';
      document.body.appendChild(panel);
      panel.addEventListener('click', function (ev) {
        var a = ev.target.closest ? ev.target.closest('[data-alp]') : null;
        if (!a) return;
        var act = a.getAttribute('data-alp');
        if (act === 'quit') { setPosed(false); return; }
        var target = document.querySelector(a.getAttribute('data-sel'));
        if (target) target.click();
        if (act === 'theme') setTimeout(buildPanel, 30);
      });
    }
    var here = (window.location.pathname.split('/').pop() || 'index.html');
    var h = '<div class="alp-bar"><span class="alp-title">📖 Mode posé</span>';
    presentFabs().forEach(function (x) {
      h += '<button type="button" class="alp-act" data-alp="fab" data-sel="' + esc(x.f.s) + '" data-fab="' + esc(x.f.s) + '">' + x.f.ic + ' ' + esc(x.f.label) + '</button>';
    });
    if (document.getElementById('navThemeToggle')) h += '<button type="button" class="alp-act" data-alp="theme" data-sel="#navThemeToggle">' + (document.body.classList.contains('light-theme') ? '🌙 Sombre' : '☀️ Clair') + '</button>';
    if (document.getElementById('navProfileBtn')) h += '<button type="button" class="alp-act" data-alp="profile" data-sel="#navProfileBtn">⚙ Profil</button>';
    h += '<button type="button" class="alp-act quit" data-alp="quit">✕ Quitter</button></div><div class="alp-grid">';
    var seen = {};
    function linkHtml(a) {
      var href = a.getAttribute('href') || '#';
      if (seen[href]) return ''; seen[href] = 1;
      var ic = a.querySelector('.nav-item-icon'), lb = a.querySelector('.nav-item-label');
      var on = href.split('#')[0] === here;
      return '<a class="alp-link' + (on ? ' on' : '') + '" href="' + esc(href) + '"' + (a.getAttribute('target') ? ' target="_blank" rel="noopener"' : '') + '>' +
        '<span class="ic">' + (ic ? ic.innerHTML : '•') + '</span><span class="lb">' + esc(lb ? lb.textContent : a.textContent) + '</span></a>';
    }
    if (sb) {
      var groups = sb.querySelectorAll('.nav-sec-group');
      if (groups.length) {
        Array.prototype.forEach.call(groups, function (g) {
          var name = g.querySelector('.nav-sec-label');
          var links = g.querySelectorAll('a.nav-item');
          if (!links.length) return;
          h += '<div class="alp-sec">' + esc(name ? name.textContent : '') + '</div>';
          Array.prototype.forEach.call(links, function (a) { h += linkHtml(a); });
        });
      } else {
        Array.prototype.forEach.call(sb.querySelectorAll('a.nav-item'), function (a) { h += linkHtml(a); });
      }
    }
    h += '</div>';
    panel.innerHTML = h;
    refreshPanelBadges();
  }
  function refreshPanelBadges() {
    if (!panel || !de.classList.contains('al-posed')) return;
    FABS.forEach(function (f) {
      var b = panel.querySelector('[data-fab="' + f.s + '"]'), el = document.querySelector(f.s);
      if (b) b.classList.toggle('has-new', !!(el && f.isNew && f.isNew(el)));
    });
  }
  var posedH = 0;
  function applyPosed() {
    var on = posedWanted() && !!document.body, was = de.classList.contains('al-posed');
    de.classList.toggle('al-posed', on);
    var btn = document.getElementById('navPosedToggle');
    if (btn) btn.classList.toggle('on', on);
    if (!on) { posedH = 0; if (panel) panel.innerHTML = ''; return; }
    // Safari émet un resize à chaque apparition de sa barre d'outils : on ne
    // recalcule la séparation que sur un vrai changement (pliure, rotation).
    var H = window.innerHeight, seg = segments();
    if (!was || seg || Math.abs(H - posedH) > 120) {
      posedH = H;
      var top = seg && seg.top ? seg.top : Math.round(H / 2), gap = seg ? seg.gap : 0;
      de.style.setProperty('--al-top-h', top + 'px');
      de.style.setProperty('--al-bot-h', Math.max(160, H - top - gap) + 'px');
    }
    if (!was) { setFabsOpen(false); buildPanel(); }
  }
  function setPosed(on) {
    if (on) { localStorage.setItem(POSE_KEY, 'on'); try { sessionStorage.removeItem(POSE_OFF); } catch (e) {} }
    else { localStorage.removeItem(POSE_KEY); try { sessionStorage.setItem(POSE_OFF, '1'); } catch (e) {} }
    applyPosed();
  }

  /* ── Tableaux larges : enveloppe défilante ────────────────────────── */
  // Hors bureau, un <table> plus large que son conteneur est enveloppé
  // dans un .al-scroll-x : il défile dans son cadre au lieu de pousser
  // toute la page. Déjà dans une zone qui défile : rien ; dans un cadre en
  // overflow hidden : ce cadre passe en défilement horizontal.
  // Premier ancêtre qui gère le débordement horizontal : { e, scroll }.
  function overflowAncestor(el) {
    for (var e = el.parentElement; e && e !== document.body; e = e.parentElement) {
      var ox = getComputedStyle(e).overflowX;
      if (ox === 'auto' || ox === 'scroll') return { e: e, scroll: true };
      if (ox === 'hidden' || ox === 'clip') return { e: e, scroll: false };
    }
    return null;
  }
  function wrapTables() {
    if (mode() === 'desk' || !document.body) return;
    var vw = window.innerWidth;
    Array.prototype.forEach.call(document.body.querySelectorAll('table'), function (t) {
      if (t.__alChecked === t.offsetWidth) return;
      t.__alChecked = t.offsetWidth;
      var p = t.parentElement;
      if (!p || p.classList.contains('al-scroll-x') || t.closest('#ambitio-sidebar')) return;
      var r = t.getBoundingClientRect();
      if (r.width === 0 || (r.right <= vw + 1 && t.offsetWidth <= p.clientWidth + 1)) return;
      var anc = overflowAncestor(t);
      if (anc) {
        // Cadre masqué (souvent pour les coins arrondis) : le tableau y était
        // coupé sans pouvoir défiler — il devient défilant.
        if (!anc.scroll && t.offsetWidth > anc.e.clientWidth + 1) anc.e.style.overflowX = 'auto';
        return;
      }
      var w = document.createElement('div'); w.className = 'al-scroll-x';
      p.insertBefore(w, t); w.appendChild(t);
    });
  }
  var wrapTimer = null;
  function scheduleWrap() { if (wrapTimer || mode() === 'desk') return; wrapTimer = setTimeout(function () { wrapTimer = null; wrapTables(); }, 400); }

  /* ── Commandes à droite (écran de façade de l'iPhone Fold) ────────────
     Sur l'écran de façade, iOS garde à droite une colonne pour l'heure et le
     réseau. Les applis natives (Instagram) y rangent leurs commandes ; une
     page web n'y a pas accès : iOS ne lui donne que la largeur à côté
     (382 pt sur 466, zone sûre à 0, même en viewport-fit=cover — relevé
     publié et essais du 30/10). On range donc ☰, la barre de Leads Live
     (avatar, thème, agenda, recherche, +) et le bouton des outils dans une
     colonne d'icônes de 52 px à droite DANS la page (html.al-side-col
     .al-side-rail, cf. mobile.css §7) : la page récupère la hauteur de sa
     barre du haut.
     Deux déclencheurs, en portrait et format téléphone seulement :
     - l'interrupteur « Commandes à droite » du menu de Leads Live
       (localStorage al_rail_right, propre à l'appareil) ;
     - automatique quand l'écran se déclare nettement plus large que la page
       (Safari sur l'écran de façade, dont la colonne porte ses boutons).
     Un iPhone classique et le bureau ne sont pas concernés. */
  var RAIL_KEY = 'al_rail_right';
  function railWanted() {
    try { return localStorage.getItem(RAIL_KEY) === '1'; } catch (e) { return false; }
  }
  function useRail() {
    var portrait = window.innerHeight > window.innerWidth;
    var screenW = portrait ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
    var auto = screenW - window.innerWidth >= 40;
    var forced = railWanted() && !!document.body && document.body.classList.contains('ll5');
    var ok = !IN_FRAME && portrait && mode() === 'phone' && (forced || auto);
    de.classList.toggle('al-side-rail', ok);
    de.classList.toggle('al-side-col', ok);
    if (ok) {
      de.style.setProperty('--al-col-w', '52px');
      de.style.setProperty('--al-col-top', '10px');
    } else {
      de.style.removeProperty('--al-col-w'); de.style.removeProperty('--al-col-top');
    }
    var on = railWanted();
    var items = document.querySelectorAll('[data-al-rail]');
    for (var i = 0; i < items.length; i++) {
      items[i].classList.toggle('on', on);
      var lb = items[i].querySelector('.lb');
      if (lb) lb.textContent = on ? 'Commandes à droite : oui' : 'Commandes à droite : non';
    }
    if (grouped()) layoutFabs();
    return ok;
  }
  function setRail(on) {
    try { if (on) localStorage.setItem(RAIL_KEY, '1'); else localStorage.removeItem(RAIL_KEY); } catch (e) {}
    useRail();
  }

  var lastMode = null;
  function applyMode() {
    var m = mode();
    de.classList.remove('al-mode-desk', 'al-mode-compact', 'al-mode-phone');
    de.classList.add('al-mode-' + m);
    de.classList.toggle('al-fabs-grouped', m !== 'desk' && !IN_FRAME);
    de.classList.toggle('al-touch', !!MQ_TOUCH.matches);
    de.classList.toggle('al-can-pose', canPose());
    if (m !== lastMode) { lastMode = m; syncSidebar(); if (m === 'desk') de.classList.remove('al-fabs-open'); layoutFabs(); scheduleWrap(); }
    applyPosed();
  }
  applyMode();
  onMq(MQ_PHONE, applyMode); onMq(MQ_COMPACT, applyMode);
  var rz = null;
  window.addEventListener('resize', function () { if (rz) cancelAnimationFrame(rz); rz = requestAnimationFrame(function () { applyMode(); useRail(); }); });
  window.addEventListener('orientationchange', function () { setTimeout(function () { applyMode(); useRail(); }, 250); });
  try { if (navigator.devicePosture && navigator.devicePosture.addEventListener) navigator.devicePosture.addEventListener('change', applyMode); } catch (e) {}

  function onReady() {
    buildLauncher();
    syncSidebar();
    applyMode();
    useRail();
    if (window.MutationObserver) new MutationObserver(scheduleWrap).observe(document.body, { childList: true, subtree: true });
    document.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest('#navPosedToggle') : null;
      if (t) setPosed(!de.classList.contains('al-posed'));
      var r = ev.target && ev.target.closest ? ev.target.closest('[data-al-rail]') : null;
      if (r) setRail(!railWanted());
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape') return;
      if (de.classList.contains('al-fabs-open')) setFabsOpen(false);
      var e = sidebarEls();
      if (mode() === 'compact' && e.sb && !e.sb.classList.contains('collapsed')) { closeRail(); if (e.ov) e.ov.classList.remove('show'); }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onReady);
  else onReady();

  window.AlMobile = {
    mode: mode,
    handleCollapse: handleCollapse,
    closeRail: closeRail,
    // Appelé à chaque (re)construction de la sidebar.
    onSidebar: function () { syncSidebar(); if (de.classList.contains('al-posed')) buildPanel(); },
    setPosed: setPosed,
    // Leads Live l'appelle une fois activé (body.ll5) : l'interrupteur ne vaut que là.
    syncRail: useRail
  };
})();
