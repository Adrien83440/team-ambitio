/* ═══════════════════════════════════════════════════════════════════════════
   alteore-flow.js — MOTEUR DE PROPAGATION TEAM ALTEORE (refonte 07/2026)
   ─────────────────────────────────────────────────────────────────────────
   La fiche prospect (leads/{id}) est la RACINE. Ce module centralise toutes
   les écritures qui doivent rayonner entre les modules :

     1. recordLeadAction()  — journal immuable des actions setting
                              (lead_actions/{slug}/items) + premier contact
                              (Total Leads = 1ʳᵉ action par lead, jamais recompté)
     2. applyLeadStatus()   — changement de statut fiche = update lead
                              (status+stage) + action + timeline
     3. setOutcome()        — résultat commercial d'un RDV (bookings.outcome)
                              + sync status legacy + propagation fiche
                              + commissions auto au Close
     4. createCommissionDeals() — deals Closing (closer) + Setting NB/SB
                              (setter) idempotents par dealKey

   Dépendances : firebase compat (app/auth/firestore) initialisé,
   window.TEAM_MEMBERS_LIST (nav.js) pour résoudre le membre courant,
   stats-core.js chargé AVANT ce fichier (règles de lecture uniques :
   classe et état d'un RDV, décroché, jour et mois à l'heure de Paris).
   Aucune dépendance UI — rdv-outcome.js fournit la modale.

   LECTURE ≠ ÉCRITURE (audit de cohérence du 25/11/2026). Ce fichier ÉCRIT
   en production (résultats, closes, commissions) et prête aussi quelques
   chargeurs aux pages de statistiques. Les règles de LECTURE ne vivent pas
   ici : stats-core.js (RDV, taux, glossaire) et funnel-core.js (liste
   unique des closes, FunnelCore.loadCloses). Les chargeurs ne retirent
   aucune donnée et ne se taisent plus : voir « LECTURES — rien de muet ».
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  /* ── Résultats d'appel (RDV) ─────────────────────────────────────────── */
  var OUTCOMES = {
    close:       { key: 'close',       label: 'Close',       icon: '🏆', color: '#34d399', desc: 'Vente conclue — génère les commissions' },
    non_close:   { key: 'non_close',   label: 'Non close',   icon: '❌', color: '#f87171', desc: 'Prospect présent, offre présentée puis refusée' },
    offre:       { key: 'offre',       label: 'Offre',       icon: '💬', color: '#5b7cfa', desc: 'Offre présentée — en attente de réponse (réflexion / follow-up)' },
    disqualifie: { key: 'disqualifie', label: 'Disqua',      icon: '🚫', color: '#94a3b8', desc: 'Présent mais hors cible — pas d’offre' },
    no_show:     { key: 'no_show',     label: 'No-show',     icon: '👻', color: '#fbbf24', desc: 'Prospect absent au RDV' },
    annule:      { key: 'annule',      label: 'Annulé',      icon: '🔴', color: '#ef4444', desc: 'RDV annulé — lead à récupérer côté Setting' },
    replanifie:  { key: 'replanifie',  label: 'Replanifié',  icon: '📅', color: '#a78bfa', desc: 'Déplacé — un nouveau RDV remplace celui-ci' }
  };
  var OUTCOME_ORDER = ['close', 'non_close', 'offre', 'disqualifie', 'no_show', 'annule', 'replanifie'];

  /* Dérivés métier — RÈGLES DE LECTURE : elles vivent dans stats-core.js
     (audit de cohérence du 25/11/2026), plus aucune copie ici.
       Présents = disqualifiés + pitchés + « terminés » sans résultat ;
       Pitchés  = offres en attente + non closes + RDV closés ;
       Kept     = RDV − annulés (le no-show reste DEDANS) ; les replanifiés et
                  les doublons supprimés sont hors RDV (le RDV de remplacement
                  compte à sa propre date).
     Les statistiques passent par StatsCore.etat(rdv) / compter(liste) ; ce
     fichier n'expose que des passe-plats (isPresent, isPitched, etatRdv,
     libelleRdv). Les anciennes tables PRESENT_SET / PITCHED_SET ont été
     retirées : aucune écriture ne s'en servait. */

  /* Sync du champ legacy bookings.status (ÉCRITURE) — l'existant (sales-rdv,
     booking-admin) continue de fonctionner sans modification. */
  var OUTCOME_TO_BOOKING_STATUS = {
    annule: 'cancelled', no_show: 'no_show', replanifie: 'cancelled',
    disqualifie: 'completed', offre: 'completed', close: 'completed', non_close: 'completed'
  };

  /* ── Commissions (source : contrat Full Cycle Art.3 + avenant Elite) ──
     BARÈME DE RÉFÉRENCE : c'est CE barème (complété par le contrat du membre,
     closingRule / settingRule / pifBonusRule plus bas) qui écrit les lignes de
     commission. sales-commissions.html en porte une copie identique à garder
     alignée. Les copies de sync-bridge.js et de sales-equipe.html DIFFÈRENT
     (BP 6, primes PIF — audit du 25/11/2026) : elles ne sont affichées nulle
     part et ne doivent jamais servir à un calcul. */
  var COMM_RULES = {
    closing: {
      'BP 6':  { mensualise: 200,  pif: 200 },
      'BP 12': { mensualise: 500,  pif: 500 },
      'Elite': { mensualise: 800,  pif: 800 },
      'Titan': { mensualise: 1200, pif: 1200 }
    },
    setting: {
      'BP 6':  { noBooking: 100, selfBooking: 50 },
      'BP 12': { noBooking: 250, selfBooking: 125 },
      'Elite': { noBooking: 300, selfBooking: 150 },
      'Titan': { noBooking: 500, selfBooking: 250 }
    }
  };
  var PIF_BONUS = { 'BP 6': 0, 'BP 12': 100, 'Elite': 100, 'Titan': 0 };
  /* BP 6 retiré des choix le 10/09/2026 (offre disparue) — le barème
     COMM_RULES le garde pour recalculer les deals historiques. */
  var OFFRES = ['BP 12', 'Elite', 'Titan'];
  var PAIEMENTS = [
    { key: 'carte',       label: '💳 Carte' },
    { key: 'virement',    label: '🏦 Virement' },
    { key: 'prelevement', label: '🔁 Prélèvement (GoCardless)' },
    { key: 'autre',       label: '📎 Autre' }
  ];

  /* ═══ Tarifs officiels (HT) — cartes du Close (validé Adrien 14/07) ═══
     La carte 1 propose Elite / Business. « Business » = BP 12 pour les
     commissions. Le PIF est moins cher que le mensualisé (remise comptant).
     encaisse = suggestions de la carte « Encaissé à la signature » :
     PIF → la totalité · MENS → 1 échéance (nb d'échéances libre ≤ maxX). */
  var WIZARD_PRICING = {
    'Elite': {
      commOffre: 'Elite',
      pif:        { contracte: 12000, encaisse: [12000] },
      mensualise: { contracte: 13000, maxX: 4, encaisse: [3250, 6500] }
    },
    'Business': {
      commOffre: 'BP 12',
      pif:        { contracte: 5000, encaisse: [5000] },
      mensualise: { contracte: 6000, maxX: 10, encaisse: [600, 1000, 1500] }
    }
  };

  /* ═══ Business Phénix — nouveau format 6 mois (14/10/2026) ═══════════
     Interrupteur _config/business_phenix.active (page Offres & formules).
     Éteint : WIZARD_PRICING ci-dessus, inchangé. Allumé : Business en
     6 mensualités maximum, 1 000 € HT encaissés par mois en MENS. La clé de
     commission reste 'BP 12' (montants identiques, barèmes de l'équipe
     indexés dessus) : seul l'AFFICHAGE devient BP PIF / BP MENS. Les
     lecteurs passent par wizardPricing(), jamais par la constante. */
  var WIZARD_PRICING_BP_V2 = {
    'Elite': WIZARD_PRICING.Elite,
    'Business': {
      commOffre: 'BP 12',
      format: 'v2_6mois',
      pif:        { contracte: 5000, encaisse: [5000] },
      mensualise: { contracte: 6000, maxX: 6, encaisse: [1000] }
    }
  };
  var BP_CFG = { data: {}, loaded: false, unsub: null };
  function startBusinessConfig() {
    if (BP_CFG.started) return;
    BP_CFG.started = true;
    try {
      firebase.auth().onAuthStateChanged(function (u) {
        if (!u) { if (BP_CFG.unsub) { BP_CFG.unsub(); BP_CFG.unsub = null; } return; }
        if (BP_CFG.unsub) return;
        BP_CFG.unsub = db().collection('_config').doc('business_phenix').onSnapshot(function (snap) {
          BP_CFG.data = snap.exists ? (snap.data() || {}) : {};
          BP_CFG.loaded = true;
          try { window.dispatchEvent(new CustomEvent('business-config-changed', { detail: BP_CFG.data })); } catch (e) {}
        }, function (e) {
          BP_CFG.loaded = true;
          if (window.console) console.warn('[AlteoreFlow] _config/business_phenix illisible :', e && e.message);
        });
      });
    } catch (e) { if (window.console) console.warn('[AlteoreFlow] config Business non chargée :', e && e.message); }
  }
  function businessConfig() { return BP_CFG.data || {}; }
  function businessV2Active() { return !!(BP_CFG.data && BP_CFG.data.active === true); }
  function wizardPricing() { return businessV2Active() ? WIZARD_PRICING_BP_V2 : WIZARD_PRICING; }
  /* Nomenclature affichée (14/10/2026) : BP PIF / BP MENS / EP PIF / EP MENS,
     calculée depuis la clé stockée + subtype — l'historique n'est jamais
     réécrit. Un deal de setting (subtype selfBooking/noBooking) n'a pas de
     modalité de paiement : « BP » / « EP ». */
  function offreCode(offre, subtype) {
    var o = String(offre || '');
    var fam = (o === 'BP 12' || o === 'Business') ? 'BP' : ((o === 'Elite' || o === 'EP') ? 'EP' : null);
    if (o === 'BP 6') return 'BP 6 (ancienne offre 2 000 €)';
    if (!fam) return o;
    if (subtype === 'pif') return fam + ' PIF';
    if (subtype === 'mensualise') return fam + ' MENS';
    return fam;
  }

  /* Actions du journal qui marquent un passage au statut « Set » sur la fiche.
     set_booking = action posée quand un RDV setter est réellement créé.
     ⚠ Ce ne sont PAS les Sets (référentiel du 25/11/2026) : un set = un RDV du
     setting réellement créé, compté une fois, le jour où il est posé. Ces
     actions ne servent plus qu'à lister à part les « statuts Set sans RDV ». */
  var SET_ACTIONS = { set: 1, set_booking: 1, rdv_pose: 1 };
  /* Durée minimale de conversation d'un appel décroché (secondes). Ce seuil
     SEUL ne suffit pas : la règle complète (répondeurs écartés) est
     StatsCore.estDecroche, exposée ici par isAnswered(appel). Ne jamais
     compter un décroché en comparant une durée à cette constante. */
  var ANSWERED_MIN_SEC = (typeof window !== 'undefined' && window.StatsCore && Number(window.StatsCore.DECROCHE_MIN_SEC)) || 5;

  /* ═══ Helpers génériques ═══════════════════════════════════════════════ */
  function db() { return firebase.firestore(); }
  function ts() { return firebase.firestore.FieldValue.serverTimestamp(); }
  function arrayUnion(v) { return firebase.firestore.FieldValue.arrayUnion(v); }

  function pad2(n) { return String(n).padStart(2, '0'); }
  /* Clés de jour ('AAAA-MM-JJ') et de mois ('AAAA-MM') : TOUJOURS l'heure de
     Paris (StatsCore.jourParis / moisParis), plus jamais celle de l'appareil
     (audit du 25/11/2026). Elles servent au jour du résultat d'un RDV
     (outcomeDay), au journal d'actions (lead_actions.day / month) et au mois
     de rangement d'une commission : un membre à l'étranger rangeait son
     action ou son close sur un autre jour, voire un autre mois, que celui lu
     par l'équipe. Les clés déjà écrites ne sont pas modifiées.
     Repli de sûreté : ces clés partent dans des ÉCRITURES — si stats-core.js
     manquait sur une page, le même calcul (Intl, Europe/Paris) est fait ici
     plutôt que d'échouer ou d'écrire une clé à l'heure de l'appareil.
     Date illisible (new Date(NaN)) → chaîne vide, jamais une exception :
     l'ancienne version rendait 'NaN-NaN-NaN', une clé qui ne range rien. */
  function dateIllisible(d) { return !!d && typeof d.getTime === 'function' && isNaN(d.getTime()); }
  function dayKey(d) {
    if (dateIllisible(d)) return '';
    var SC = (typeof window !== 'undefined' && window.StatsCore) || null;
    if (SC && typeof SC.jourParis === 'function') return SC.jourParis(d);
    var o = parisParts(d);
    return o.year + '-' + o.month + '-' + o.day;
  }
  function monthKey(d) {
    if (dateIllisible(d)) return '';
    var SC = (typeof window !== 'undefined' && window.StatsCore) || null;
    if (SC && typeof SC.moisParis === 'function') return SC.moisParis(d);
    var o = parisParts(d);
    return o.year + '-' + o.month;
  }
  /* Toujours l'heure de Paris, quel que soit le fuseau de l'appareil (un
     setter à l'étranger datait ses notes et sa timeline à son heure locale,
     20/10/2026). */
  function parisParts(d) {
    var o = {};
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d || new Date()).forEach(function (p) { o[p.type] = p.value; });
    if (o.hour === '24') o.hour = '00';
    return o;
  }
  function frDateTime(d) {
    var o = parisParts(d);
    return o.day + '/' + o.month + '/' + o.year + ' ' + o.hour + ':' + o.minute;
  }
  function frDate(d) { var o = parisParts(d); return o.day + '/' + o.month + '/' + o.year; }

  /* ═══ ANNULATION — ORIGINE, AUTEUR, RAISON (28/09/2026) ═══════════════
     Un seul bloc `cancellation` sur le RDV, écrit par TOUS les chemins qui
     annulent (modale résultat, booking-admin, replanification, API) :
       { origin: 'prospect' | 'equipe' | 'systeme', by, byName, byRole,
         via: 'outcome_modal' | 'booking_admin' | 'reschedule' | 'coach_transfer'
              | 'client_deactivated' | 'dedupe', reason, at (ISO) }
     Les champs historiques (cancelledBy/ByName/Origin/Reason) restent posés
     pour les lecteurs existants. Une fois le RDV annulé, seul « ✎ Modifier le
     résultat » peut réécrire ce bloc — jamais un simple changement de statut
     (cas Virginie du 28/09 : le sélecteur de booking-admin avait re-tamponné
     l'annulation d'Élodie au nom d'Adrien). */
  var CANCEL_ORIGINS = { prospect: 1, equipe: 1, systeme: 1 };
  var CANCEL_VIA_LABELS = { reschedule: 'replanification', coach_transfer: 'transfert coach', client_deactivated: 'client désactivé', dedupe: 'doublon' };
  function roleLabelAny(role) {
    if (role === 'admin') return 'Admin';
    if (role === 'csm') return 'CSM';
    if (role === 'coach') return 'Coach';
    return roleLabel(role);
  }
  function cancellationBlock(o) {
    o = o || {};
    var m = o.member || me() || {};
    var blk = {
      origin: CANCEL_ORIGINS[o.origin] ? o.origin : null,
      by: m.uid || null, byName: m.name || null, byRole: m.role || null,
      via: o.via || null, reason: o.reason || null,
      at: new Date().toISOString()
    };
    /* 29/10/2026 : « RDV non honoré par l'équipe » (personne de chez nous au
       RDV) = annulation côté équipe + ce marqueur. Le stage reste
       rdv_annules_equipe ; le Pipeline et Leads Live en font un sous-filtre. */
    if (o.kind === 'non_honore' && blk.origin === 'equipe') blk.kind = 'non_honore';
    return blk;
  }
  /* Lecture normalisée : bloc récent, sinon champs historiques. Pour un RDV
     statué « annule » par la modale, l'auteur et l'heure sont ceux du
     résultat — pas d'un re-tampon de statut ultérieur. */
  function cancellationInfo(b) {
    if (!b) return null;
    var c = b.cancellation || null;
    var viaOutcome = b.outcome === 'annule';
    var origin = (c && c.origin) || b.cancelledOrigin || null;
    if (!origin && b.cancelledReason) origin = 'systeme';
    var at = (c && c.at) || null;
    var legacyAt = viaOutcome ? b.outcomeAt : b.cancelledAt;
    if (!at && legacyAt) { try { at = legacyAt.toDate ? legacyAt.toDate().toISOString() : String(legacyAt); } catch (e) { at = null; } }
    return {
      origin: CANCEL_ORIGINS[origin] ? origin : null,
      byName: (c && c.byName) || (viaOutcome ? b.outcomeByName : null) || b.cancelledByName || null,
      byRole: (c && c.byRole) || null,
      via: (c && c.via) || b.cancelledReason || null,
      reason: (c && c.reason) || (viaOutcome ? b.outcomeNote : null) || null,
      kind: (c && c.kind) || null,
      at: at
    };
  }
  function cancellationLabel(b) {
    var i = cancellationInfo(b);
    if (!i) return '';
    var parts = [];
    if (i.kind === 'non_honore') parts.push('RDV non honoré par l’équipe');
    else if (i.origin === 'equipe') parts.push('Annulé par l’équipe');
    else if (i.origin === 'prospect') parts.push('Annulé par le prospect');
    else if (i.origin === 'systeme') parts.push('Annulé · ' + (CANCEL_VIA_LABELS[i.via] || 'système'));
    else parts.push('Annulé · origine non renseignée');
    if (i.byName) parts.push((i.origin === 'prospect' ? 'enregistré par ' : '') + i.byName + (i.byRole ? ' (' + roleLabelAny(i.byRole) + ')' : ''));
    if (i.reason) parts.push(i.reason);
    if (i.at) { var d = new Date(i.at); if (!isNaN(d.getTime())) parts.push(frDateTime(d)); }
    return parts.join(' · ');
  }

  /* Membre courant — auth Firebase + roster nav.js (_meta/team_members). */
  function me() {
    var u = firebase.auth().currentUser;
    if (!u) return null;
    var members = window.TEAM_MEMBERS_LIST || [];
    var match = null;
    for (var i = 0; i < members.length; i++) {
      if (members[i] && (members[i].firebaseUid === u.uid || members[i].uid === u.uid)) { match = members[i]; break; }
    }
    return {
      uid: u.uid,
      email: u.email || '',
      slug: match ? match.slug : (u.email ? u.email.split('@')[0] : 'user'),
      name: match ? (match.shortName || match.displayName || match.fullName || match.name || match.slug) : (u.displayName || u.email || 'Utilisateur'),
      role: match ? (match.role || '') : '',
      /* resolved=false : roster _meta/team_members pas (encore) chargé — le
         slug est un fallback email, à NE PAS utiliser comme clé de données. */
      resolved: !!match
    };
  }

  function memberBySlug(slug) {
    var members = window.TEAM_MEMBERS_LIST || [];
    for (var i = 0; i < members.length; i++) { if (members[i] && members[i].slug === slug) return members[i]; }
    return null;
  }

  /* ═══ ÉQUIPE SALES — source de vérité unique (validé Adrien 14/07/2026) ═══
     Les modules SET NB / Close SB / Commissions et les sélecteurs
     closer/setter ne concernent QUE l'équipe sales : rôles setter, closer,
     closer_setter, membres actifs. Les admins, coachs et la CSM n'y
     apparaissent jamais.
     MEMBRES PARTIS (décision D10 du 25/11/2026) : plus d'onglet, de sélecteur
     ni de nom à l'écran — mais leur activité passée RESTE dans les totaux
     Équipe (ligne « Anciens membres »). Ce fichier dit seulement QUI est parti
     (isDeparted, departedSlugs) : aucun chargeur ne retire leurs données, ce
     sont les pages qui les rangent.
     Liste HISTORIQUE des partis (repli : roster pas encore chargé, fiche du
     roster pas encore marquée) : la SEULE du projet, StatsCore.PARTIS_HISTORIQUES
     (stats-core.js, lue aussi par funnel-core.js et le serveur) — Guillaume
     Bilcke (parti 07/2026, slug réel du roster : guillaumes) et Élodie (fin de
     mission 10/10/2026). Plus aucune copie ici (constat D09). La source reste
     la fiche _meta/team_members du membre — voir isDeparted(). */
  function partiHistorique(slug) {
    return Object.prototype.hasOwnProperty.call(statsCore().PARTIS_HISTORIQUES, String(slug));
  }
  /* setter_ecrit (10/09/2026) : setter « écrit » — travaille les prospects
     par messages (DM Instagram / Meta), jamais au téléphone. Membre de
     l'équipe sales à part entière (Set NB, EOD, Commissions, Équipe), mais
     jamais closer ni disponible au booking. */
  var SALES_ROLES = { setter: 1, closer: 1, closer_setter: 1, setter_ecrit: 1 };
  var SETTER_ROLES = { setter: 1, closer_setter: 1, setter_ecrit: 1 };
  var CLOSER_ROLES = { closer: 1, closer_setter: 1 };
  function isSetterRole(role) { return !!SETTER_ROLES[role]; }
  function isCloserRole(role) { return !!CLOSER_ROLES[role]; }
  function roleLabel(role) {
    if (role === 'closer_setter') return 'Setting + Closing';
    if (role === 'setter') return 'Setting';
    if (role === 'setter_ecrit') return 'Setting écrit';
    if (role === 'closer') return 'Closing';
    return role || '';
  }

  /* Date de fin d'un membre (endDate 'AAAA-MM-JJ' sur sa fiche du roster,
     même format que startDate). null si absente ou illisible. */
  function memberEndDate(m) {
    var v = m && m.endDate;
    return (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) ? v : null;
  }
  /* Un membre est « parti » si sa fiche _meta/team_members (window.TEAM_MEMBERS,
     chargé par nav.js — les partis y restent, hors de TEAM_MEMBERS_LIST) porte
     departed === true ou est archivée (active === false) ; à défaut, s'il
     figure dans la liste historique. UNE règle pour tous les écrans et pour le
     serveur : StatsCore.estParti. (Lecture seule : la commission de setting,
     elle, ne lit que la liste historique — voir departedSetter.) */
  function isDeparted(slug) {
    if (!slug) return false;
    slug = String(slug);
    var map = window.TEAM_MEMBERS || {};
    var m = Object.prototype.hasOwnProperty.call(map, slug) ? map[slug] : null;
    return statsCore().estParti(m, slug);
  }
  /* Tous les slugs des membres partis (roster + liste historique), triés.
     Sert aux pages pour ranger leur activité passée sur la ligne « Anciens
     membres » de l'Équipe — jamais pour la retirer d'un total. */
  function departedSlugs() {
    var seen = {}, out = [];
    var map = window.TEAM_MEMBERS || {};
    Object.keys(map).forEach(function (k) {
      var slug = (map[k] && map[k].slug) || k;
      if (!seen[slug] && isDeparted(slug)) { seen[slug] = 1; out.push(slug); }
    });
    Object.keys(statsCore().PARTIS_HISTORIQUES).forEach(function (slug) { if (!seen[slug]) { seen[slug] = 1; out.push(slug); } });
    out.sort();
    return out;
  }

  /* Équipe sales ACTIVE. Roster vide (pas encore chargé, rôles non
     renseignés) → liste VIDE : plus jamais de repli sur un membre nommé en
     dur (l'ancien repli renvoyait Élodie, partie le 10/10/2026 — elle
     réapparaissait dans les onglets, les sélecteurs et les commissions).
     À l'appelant d'attendre l'événement « team-members-loaded ». */
  function salesMembers() {
    return (window.TEAM_MEMBERS_LIST || []).filter(function (m) {
      return m && m.slug && !isDeparted(m.slug) && m.active !== false && SALES_ROLES[m.role];
    });
  }
  /* GARDE « ÉQUIPE CHARGÉE » d'un close (constat D02 de la revue, 25/11/2026).
     Sans équipe sales (roster pas encore lu, ou illisible), resolveClosingActors
     ne trouve ni closer ni setter : le close s'enregistrait (RDV, fiche) SANS
     AUCUNE ligne de commission, en silence — et une nouvelle validation passe
     ensuite pour un « re-close » qui saute les commissions : le manque ne se
     rattrapait plus. Un close est donc REFUSÉ avant toute écriture tant que
     l'équipe n'est pas là. Pas d'attente de « team-members-loaded » ici : le
     closer et le setter sont choisis par l'appelant AVANT l'appel (closeData) ;
     attendre puis écrire garderait des noms vides. Revalider recalcule tout.
     « Pas là » = roster (window.TEAM_MEMBERS_LIST de nav.js, ou celui du Labo /
     bac à sable) absent ou vide. Une équipe CHARGÉE sans aucun rôle sales n'est
     pas refusée (sinon le refus serait définitif) : le close s'enregistre, mais
     SANS commission — resolveClosingActors n'y trouve ni closer ni setter (avant
     le chantier, elles allaient à Élodie, partie, par l'ancien repli). Écart
     d'écriture déclaré, à trancher par Adrien (option : refuser aussi ce cas
     avec un message distinct). Au refus, l'équipe est relue (loadTeamMembers(true),
     sans attendre, erreurs avalées) : une lecture échouée ne se relance pas
     seule dans nav.js.
     Renvoie une Promise rejetée, ou null si l'équipe est chargée. */
  var MSG_EQUIPE_NON_CHARGEE = 'L\u2019équipe n\u2019est pas encore chargée : attends quelques secondes et valide de nouveau. Si le refus persiste, recharge la page.';
  function equipeChargee() {
    var list = window.TEAM_MEMBERS_LIST;
    return !!(list && list.length > 0);
  }
  function relireEquipe() {
    if (typeof window.loadTeamMembers !== 'function') return;
    try {
      var p = window.loadTeamMembers(true);
      if (p && typeof p.then === 'function') p.then(null, function () {});
    } catch (err) { /* relecture au mieux : l'erreur est avalée */ }
  }
  function refusCloseSansEquipe() {
    if (equipeChargee()) return null;
    relireEquipe();
    var e = new Error(MSG_EQUIPE_NON_CHARGEE);
    e.code = 'equipe_non_chargee';
    return Promise.reject(e);
  }
  /* Le setter de la fiche (verrou setterSlug) ou, à défaut, le poseur du RDV
     est un membre parti → vrai. ÉCRITURE (commission de setting, décision du
     10/10/2026) : ce test lit toujours la liste historique SEULE (désormais
     StatsCore.PARTIS_HISTORIQUES, même contenu que l'ancienne copie locale :
     mêmes membres, même résultat) — le faire suivre isDeparted() changerait
     qui est commissionné, hors du périmètre du chantier « chiffres
     cohérents » (à décider par Adrien). */
  function departedSetter(lead, booking) {
    if (lead && lead.setterSlug) return partiHistorique(lead.setterSlug);
    return !!(booking && booking.bookedBySlug && partiHistorique(booking.bookedBySlug));
  }
  function isSalesMember(slug) {
    if (!slug || isDeparted(slug)) return false;
    return salesMembers().some(function (m) { return m.slug === slug; });
  }
  function memberByFirebaseUid(uid) {
    var members = window.TEAM_MEMBERS_LIST || [];
    for (var i = 0; i < members.length; i++) { if (members[i] && members[i].firebaseUid === uid) return members[i]; }
    return null;
  }

  /* ═══ CONTRAT PAR MEMBRE (10/09/2026) ═══════════════════════════════════
     _meta/team_members[].contract = {
       fixe: 1500,                                   // € brut / mois
       closing: { 'BP 12': { mensualise, pif }, … },  // barème closing
       setting: { 'BP 12': { noBooking, selfBooking }, … },
       pifBonus: { 'BP 12': 100, … }
     }
     Saisi dans Admin → Utilisateurs. Un membre SANS contrat garde le barème
     historique (COMM_RULES / PIF_BONUS = contrat Full Cycle d'Élodie). Un
     barème partiel se complète offre par offre avec le barème historique :
     un contrat qui ne mentionne pas Titan ne fait pas disparaître Titan. */
  function memberContract(slug) {
    var m = slug ? memberBySlug(slug) : null;
    return (m && m.contract && typeof m.contract === 'object') ? m.contract : null;
  }
  function contractFixe(slug) {
    var c = memberContract(slug);
    return c ? (Number(c.fixe) || 0) : 0;
  }
  function closingRule(slug, offre) {
    var c = memberContract(slug);
    var r = c && c.closing && c.closing[offre];
    return r || COMM_RULES.closing[offre] || null;
  }
  function settingRule(slug, offre) {
    var c = memberContract(slug);
    var r = c && c.setting && c.setting[offre];
    return r || COMM_RULES.setting[offre] || null;
  }
  function pifBonusRule(slug, offre) {
    var c = memberContract(slug);
    if (c && c.pifBonus && c.pifBonus[offre] != null) return Number(c.pifBonus[offre]) || 0;
    return PIF_BONUS[offre] || 0;
  }

  /* Date de début d'un membre (startDate 'YYYY-MM-DD' dans le roster).
     Un jour antérieur n'a PAS de donnée — il ne vaut pas zéro. */
  function memberStartDate(m) {
    var v = m && m.startDate;
    return (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) ? v : null;
  }
  function isBeforeStart(m, dayIso) {
    var sd = memberStartDate(m);
    return !!(sd && dayIso && dayIso < sd);
  }

  /* Patch d'UN membre dans _meta/team_members (format array OU objet
     conservé). Transaction : deux admins qui éditent en même temps ne
     s'écrasent pas. Recharge le roster nav.js ensuite. */
  function patchTeamMember(slug, patch) {
    var ref = db().collection('_meta').doc('team_members');
    return db().runTransaction(function (tx) {
      return tx.get(ref).then(function (snap) {
        if (!snap.exists) throw new Error('Roster _meta/team_members introuvable');
        var data = snap.data() || {};
        var raw = data.members;
        var found = false;
        if (Array.isArray(raw)) {
          raw = raw.slice();
          for (var i = 0; i < raw.length; i++) {
            if (raw[i] && raw[i].slug === slug) { raw[i] = Object.assign({}, raw[i], patch); found = true; break; }
          }
        } else if (raw && typeof raw === 'object') {
          raw = Object.assign({}, raw);
          var keys = Object.keys(raw);
          for (var k = 0; k < keys.length; k++) {
            var e = raw[keys[k]];
            if (e && (e.slug === slug || keys[k] === slug)) { raw[keys[k]] = Object.assign({}, e, patch); found = true; break; }
          }
        }
        if (!found) throw new Error('Membre « ' + slug + ' » introuvable dans le roster');
        tx.update(ref, { members: raw, updatedAt: ts() });
      });
    }).then(function () {
      if (typeof window.loadTeamMembers === 'function') return window.loadTeamMembers(true);
      return null;
    });
  }

  /* ═══ RÈGLES DE LECTURE — passe-plats vers stats-core.js ═══════════════
     Audit de cohérence du 25/11/2026 : la classe d'un RDV (Self Booking /
     Setting / Manuel / exclu — règle « deux liens » du 15/07 : le TYPE de
     consultation prime sur un ancien source 'self_booking'), son état
     (replanifié, annulé, no-show, présent, à statuer, à venir) et la règle
     du « décroché » vivent dans stats-core.js, chargé AVANT ce fichier sur
     toutes les pages. Ce fichier n'en recode aucune.
     typeMap : { typeId: { isSetterOnly, isCoaching } } (loadTypeMap). */
  function statsCore() {
    var SC = (typeof window !== 'undefined' && window.StatsCore) || null;
    if (!SC) throw new Error('alteore-flow.js : stats-core.js doit être chargé avant ce fichier');
    return SC;
  }
  function classifyBooking(b, typeMap) { return statsCore().classifyBooking(b, typeMap); }
  function isSB(b, typeMap) { return classifyBooking(b, typeMap) === 'self'; }
  /* isPresent / isPitched reçoivent un RÉSULTAT (bookings.outcome), pas un
     RDV : signature conservée pour les pages qui les appellent. Elles ne
     savent donc rien d'un RDV passé à « terminé » sans résultat.
     ⚠ Les STATISTIQUES passent par StatsCore.estPresent(rdv) /
     StatsCore.estPitche(rdv) — ou StatsCore.etat(rdv), exposé ici par
     etatRdv — qui lisent aussi le statut du RDV. */
  function isPresent(outcome) { return !!statsCore().PRESENT[outcome]; }
  function isPitched(outcome) { return !!statsCore().PITCHE[outcome]; }
  /* État et libellé d'un RDV entier : simples passe-plats pour les pages qui
     n'ont que AlteoreFlow sous la main.
       etatRdv(rdv, now)    → 'doublon' | 'replanifie' | 'annule' | 'no_show'
                              | 'present' | 'a_statuer' | 'a_venir'
       libelleRdv(rdv, now) → { etat, mot, couleur } */
  function etatRdv(b, now) { return statsCore().etat(b, now); }
  function libelleRdv(b, now) { return statsCore().libelle(b, now); }
  /* Décroché : règle unique de stats-core.js (≥ 5 s, répondeurs écartés) —
     avant le 25/11/2026 cette copie comptait les répondeurs. */
  function isAnswered(call) { return statsCore().estDecroche(call); }

  /* ═══ LECTURES — rien de muet (audit du 25/11/2026) ═════════════════════
     Un chargeur de lecture garde son type de retour (tableau, table) pour ne
     casser aucun appelant, mais ne se tait plus :
       · lecture en échec  → résultat VIDE portant `_erreur` (le message) ;
       · plafond atteint   → ce qui a été lu, portant `_tronque = true`.
     Ces propriétés ne sont pas énumérables : invisibles pour forEach,
     Object.keys et JSON — une table de types ou de corrections ne gagne pas
     une fausse clé. Elles ne survivent PAS à une copie (slice, filter,
     Object.assign) : l'appelant les lit sur la valeur reçue, puis AFFICHE le
     message (« lecture impossible », « liste tronquée »), jamais un zéro muet. */
  function marquer(cible, nom, valeur) {
    try {
      Object.defineProperty(cible, nom, { value: valeur, enumerable: false, writable: true, configurable: true });
    } catch (e) { cible[nom] = valeur; }
    return cible;
  }
  function messageErreur(e) {
    return (e && (e.message || e.code)) ? String(e.message || e.code) : 'lecture impossible';
  }
  /* Lit une requête Firestore par pages jusqu'à épuisement.
     → Promise<{ docs: [DocumentSnapshot…], tronque }> — tronque = vrai quand
     le garde-fou `max` a arrêté la lecture avant la fin. */
  function lirePages(requete, taillePage, max) {
    var docs = [];
    function page(curseur) {
      var q = curseur ? requete.startAfter(curseur) : requete;
      return q.limit(taillePage).get().then(function (snap) {
        var dernier = null;
        snap.forEach(function (doc) { docs.push(doc); dernier = doc; });
        if (snap.size < taillePage || !dernier) return { docs: docs, tronque: false };
        if (docs.length >= max) return { docs: docs, tronque: true };
        return page(dernier);
      });
    }
    return page(null);
  }

  /* ═══ 1. JOURNAL D'ACTIONS SETTING ═════════════════════════════════════
     Une action = un événement immuable dans lead_actions/{slug}/items.
     Premier contact via transaction sur le lead :
       - firstActionAt / firstActionBy         → 1ʳᵉ action toutes équipes
       - firstActionAtBy.{slug}                → 1ʳᵉ action de CE membre
     Le rapport Setting compte « Total Leads » du jour = actions
     firstTouchMember=true du jour (une 2ᵉ action ne recompte JAMAIS). */
  function recordLeadAction(leadRefOrId, leadData, action, opts) {
    opts = opts || {};
    var m = me();
    if (!m || !m.slug) return Promise.resolve(null);
    if (m.resolved === false) {
      /* Roster pas encore chargé : un slug email polluerait lead_actions et
         firstActionAtBy (clé avec points → map imbriquée). On ignore. */
      console.warn('[AlteoreFlow] action ignorée — roster équipe pas encore chargé');
      return Promise.resolve(null);
    }
    var leadId = typeof leadRefOrId === 'string' ? leadRefOrId : (leadRefOrId && leadRefOrId.id);
    if (!leadId || !action) return Promise.resolve(null);

    var _db = db();
    var leadRef = _db.collection('leads').doc(leadId);
    var actionRef = _db.collection('lead_actions').doc(m.slug).collection('items').doc();
    var now = new Date();

    return _db.runTransaction(function (tx) {
      return tx.get(leadRef).then(function (snap) {
        var l = snap.exists ? (snap.data() || {}) : {};
        var firstTouch = !l.firstActionAt;
        var byMap = l.firstActionAtBy || {};
        var firstTouchMember = !byMap[m.slug];

        /* silentTouch : action de TRAÇABILITÉ pure (attribution d'un lead,
           réattribution…). Elle doit laisser une trace nominative dans le
           journal, mais ne JAMAIS être comptée comme premier contact — sinon
           s'attribuer un lead suffirait à incrémenter la colonne « Leads » du
           rapport Setting sans avoir décroché son téléphone. */
        if (opts.silentTouch === true) { firstTouch = false; firstTouchMember = false; }

        tx.set(actionRef, {
          leadId: leadId,
          leadName: (leadData && leadData.nom) || l.nom || '',
          uid: m.uid,
          slug: m.slug,
          day: dayKey(now),
          month: monthKey(now),
          action: action,
          prevStatus: opts.prevStatus || (leadData && leadData.status) || null,
          origin: opts.origin || 'leads_live',
          bookingId: opts.bookingId || null,
          assignFrom: opts.assignFrom || null,
          assignTo: opts.assignTo || null,
          firstTouch: firstTouch,
          firstTouchMember: firstTouchMember,
          createdAt: ts()
        });

        if (snap.exists && (firstTouch || firstTouchMember)) {
          var patch = {};
          if (firstTouch) {
            patch.firstActionAt = ts();
            patch.firstActionBy = m.slug;
            patch.firstActionByUid = m.uid;
          }
          patch['firstActionAtBy.' + m.slug] = ts();
          tx.update(leadRef, patch);
        }
        return { firstTouch: firstTouch, firstTouchMember: firstTouchMember };
      });
    }).catch(function (e) {
      console.warn('[AlteoreFlow] recordLeadAction:', e && e.message);
      return null;
    });
  }

  /* ═══ 2. CHANGEMENT DE STATUT FICHE (Leads Live) ═══════════════════════
     Écrit status + stage synchronisé + updatedAt sur le lead, journalise
     l'action, trace la timeline. Retourne la promesse de l'update lead
     (l'action est fire-and-forget pour ne jamais bloquer l'UI). */
  var STATUS_TO_STAGE = {
    nouveau: 'lead', appele: 'lead', decroche: 'lead', messagerie: 'lead',
    nrp1: 'nrp1', nrp2: 'nrp2', nrp3: 'nrp3', all_nrp: 'all_nrp',
    faux_numero: 'faux_numero',
    follow_up_pm: 'follow_up_pm', set: 'set', rdv_self_booking: 'rdv_self_booking',
    rdv_pose: 'rdv_confirmes',
    pas_interesse: 'disqualification', disqualifie: 'disqualification',
    poubelle: 'poubelle', client: 'closed_won_setting'
  };

  function applyLeadStatus(leadId, leadData, newStatus, opts) {
    opts = opts || {};
    var _db = db();
    var prev = (leadData && leadData.status) || null;
    var updates = { status: newStatus, updatedAt: ts() };
    var syncStage = STATUS_TO_STAGE[newStatus];
    if (syncStage && newStatus !== 'client') updates.stage = syncStage;

    recordLeadAction(leadId, leadData, newStatus, { prevStatus: prev, origin: opts.origin || 'leads_live' });

    return _db.collection('leads').doc(leadId).update(updates).then(function () {
      return { stage: syncStage };
    });
  }

  /* ═══ 2bis. ATTRIBUTION D'UN LEAD — trace nominative ═══════════════════
     Le champ `assignedTo` d'un lead décide du destinataire des notifications
     (il ne décide PLUS de la commission Setting depuis le 30/11/2026 : seuls
     le setter désigné sur la fiche et le poseur du RDV comptent). Le
     changer sans trace rendait impossible de dire qui avait pris quel lead,
     et à qui. On journalise donc :
       - lead_actions/{slug}/items : événement immuable `assign`, silentTouch
         (ne compte pas comme premier contact) ;
       - timeline_history de la fiche : une ligne lisible « X → Y ».
     Appelé par Leads Live (bouton « M'attribuer » ET select « Attribué à »).
     Fire-and-forget : ne bloque jamais l'écriture de l'attribution. */
  function recordAssignment(leadId, leadData, prevSlug, nextSlug, opts) {
    opts = opts || {};
    if (!leadId || prevSlug === nextSlug) return Promise.resolve(null);
    var nameOf = function (slug) {
      if (!slug) return 'Non attribué';
      var mm = memberBySlug(slug);
      return mm ? (mm.shortName || mm.displayName || mm.fullName || slug) : slug;
    };
    var m = me();
    var author = (m && m.resolved) ? (m.name || m.slug) : 'Inconnu';
    recordLeadAction(leadId, leadData, 'assign', {
      prevStatus: (leadData && leadData.status) || null,
      origin: opts.origin || 'leads_live',
      silentTouch: true,
      assignFrom: prevSlug || null,
      assignTo: nextSlug || null
    });
    return addLeadTimeline(
      leadId,
      '📥 Attribution : ' + nameOf(prevSlug) + ' → ' + nameOf(nextSlug) + ' (par ' + author + ')',
      '#22d3ee'
    );
  }

  /* Timeline fiche — même format que sales-contact.html ({text,date,color}).
     arrayUnion → pas de lecture préalable, pas d'écrasement concurrent. */
  function addLeadTimeline(leadId, text, color) {
    if (!leadId) return Promise.resolve();
    return db().collection('leads').doc(leadId).update({
      timeline_history: arrayUnion({ text: text, date: frDateTime(), color: color || 'var(--muted)' })
    }).catch(function (e) { console.warn('[AlteoreFlow] timeline:', e && e.message); });
  }

  /* ═══ 3. RÉSULTAT D'UN RDV (bookings.outcome) ══════════════════════════
     setOutcome(booking, outcome, opts) :
       booking  : {id, ...data} (doc bookings complet)
       outcome  : clé OUTCOMES
       opts     : { note, cancelledBy ('prospect'|'equipe'),
                    closeData {offre, subtype, contracte, collecte, paiement,
                               closerSlug, setterSlug},
                    typeMap, lead (doc lead si déjà chargé),
                    rescheduledToId, skipCommissions }
     Effets :
       1. patch booking (outcome + audit + status legacy + stamps)
       2. propagation fiche lead (stage/status/timeline/isClient)
       3. commissions auto si close
     Retourne Promise<{ok, deals}> */
  /* ⚠ LIAISON ENTRE LES PAGES (fix 26/07) — statuer un RDV doit donner
     EXACTEMENT le même résultat depuis Leads Live, Booking admin, Mes RDV
     ou la fiche CRM. Le maillon faible était le typeMap :
     booking-admin.html n'en a aucun, et une page peut en passer un vide
     ({} pendant le fetch). Sans lui, classifyBooking retombe sur le seul
     champ `source` — un RDV pris sur le lien SETTER dont le source est
     resté 'self_booking' (fiches d'avant le fix du bridge) était alors
     compté Self Booking. Résultat : commission de setting et split SB/NB
     DIFFÉRENTS selon la page depuis laquelle on statuait.
     On le charge donc ici quand il manque — même garde que applyFicheClose. */
  function setOutcome(booking, outcome, opts) {
    opts = opts || {};
    if (!booking || !booking.id || !OUTCOMES[outcome]) return Promise.reject(new Error('Outcome invalide'));
    /* Close sans équipe chargée → refus AVANT toute écriture (D02). */
    if (outcome === 'close') { var refus = refusCloseSansEquipe(); if (refus) return refus; }
    /* closeData.sb explicite = réponse humaine des cartes du Close : elle
       prime sur toute classification, aucun typeMap n'est nécessaire. */
    var sbExplicit = !!(opts.closeData && typeof opts.closeData.sb === 'boolean');
    var hasMap = !!(opts.typeMap && Object.keys(opts.typeMap).length);
    if (sbExplicit || hasMap) return applyOutcome(booking, outcome, opts, opts.typeMap || {});
    return loadTypeMap().then(function (tm) { return applyOutcome(booking, outcome, opts, tm || {}); });
  }

  function applyOutcome(booking, outcome, opts, typeMap) {
    var o = OUTCOMES[outcome];
    var _db = db();
    var m = me() || { uid: null, name: null, slug: null };
    var now = new Date();
    /* SB/NB : la réponse EXPLICITE des cartes du Close (closeData.sb) prime
       sur la classification du RDV — ex. RDV self_booking mais prospect en
       réalité travaillé par le setting (fix revue 14/07). */
    var sb = (opts.closeData && typeof opts.closeData.sb === 'boolean')
      ? opts.closeData.sb
      : isSB(booking, typeMap);

    /* — 1. patch booking — */
    var legacy = OUTCOME_TO_BOOKING_STATUS[outcome];
    var patch = {
      outcome: outcome,
      outcomeAt: ts(),
      outcomeBy: m.uid,
      outcomeByName: m.name,
      outcomeNote: opts.note || null,
      /* Modifier un résultat SANS le changer (ex. corriger le close) garde
         le JOUR d'origine — les rapports par jour ne bougent pas. */
      outcomeDay: (booking.outcome === outcome && booking.outcomeDay) ? booking.outcomeDay : dayKey(now),
      outcomeHistory: arrayUnion({
        outcome: outcome, note: opts.note || null, at: now.toISOString(),
        by: m.uid, byName: m.name
      }),
      status: legacy,
      statusUpdatedAt: ts(),
      statusUpdatedBy: m.uid,
      statusUpdatedByName: m.name
    };
    if (legacy === 'cancelled') { patch.cancelledAt = ts(); patch.cancelledBy = m.uid; patch.cancelledByName = m.name; }
    if (legacy === 'no_show')   { patch.noShowAt = ts();    patch.noShowBy = m.uid;    patch.noShowByName = m.name; }
    if (legacy === 'completed') { patch.completedAt = ts(); }
    if (outcome === 'replanifie') {
      patch.rescheduled = true;
      if (opts.rescheduledToId) patch.rescheduledToId = opts.rescheduledToId;
    }
    if (outcome === 'annule' && opts.cancelledBy) patch.cancelledOrigin = opts.cancelledBy; // 'prospect' | 'equipe'
    if (outcome === 'annule') patch.cancellation = cancellationBlock({ origin: opts.cancelledBy, kind: opts.cancelKind || null, via: opts.via || 'outcome_modal', reason: opts.note || null, member: m });
    if (outcome === 'replanifie') patch.cancellation = cancellationBlock({ origin: 'systeme', via: 'reschedule', reason: opts.note || null, member: m });
    if (outcome === 'close' && opts.closeData) {
      var cd = opts.closeData;
      patch.closeData = {
        offre: cd.offre || 'BP 12',
        subtype: cd.subtype === 'pif' ? 'pif' : 'mensualise',
        contracte: Number(cd.contracte) || 0,
        collecte: Number(cd.collecte) || 0,
        paiement: cd.paiement || null,
        closerSlug: cd.closerSlug || null,
        setterSlug: cd.setterSlug || null,
        sb: sb
      };
    }

    return _db.collection('bookings').doc(booking.id).update(patch).then(function () {
      /* — 2. propagation fiche — */
      var pLead = Promise.resolve();
      if (booking.leadId) pLead = propagateOutcomeToLead(booking, outcome, sb, opts, m, patch.closeData || null);
      /* — 3. commissions — */
      var pDeals = Promise.resolve([]);
      if (outcome === 'close' && patch.closeData && !opts.skipCommissions) {
        pDeals = createCommissionDeals(booking, patch.closeData, opts.lead || null);
      }
      return Promise.all([pLead, pDeals]).then(function (res) {
        return { ok: true, sb: sb, deals: res[1] || [] };
      });
    });
  }

  /* Propagation fiche selon l'outcome — stage (axe closing du pipeline)
     + status (axe setter Leads Live) + timeline + conversion client.
     Annulé / no-show ⇒ retour périmètre Setting (follow_up_pm, à récupérer)
     — règle validée : l'annulation SB alimente le taux de récupération. */
  /* Champs de la fiche qu'un résultat de RDV peut écraser — la liste sert à
     la fois à la propagation et à la restauration (clearOutcome). */
  var LEAD_OUTCOME_FIELDS = ['stage', 'status', 'isClient', 'clientSince', 'closedData'];

  function propagateOutcomeToLead(booking, outcome, sb, opts, m, cdNorm) {
    var _db = db();
    var leadId = booking.leadId;
    var prospect = booking.prospect || {};
    var name = ((prospect.prenom || '') + ' ' + (prospect.nom || '')).trim();
    var when = (booking.date || '') + ' ' + (booking.time || '');
    var o = OUTCOMES[outcome];

    var stage = null, status = null, extra = {};
    switch (outcome) {
      case 'close':
        stage = sb ? 'closed_won_self' : 'closed_won_setting';
        status = 'client';
        extra.isClient = true;
        /* clientSince = date du PREMIER close — jamais réécrit quand on
           modifie/re-valide un close (tous les écrans datent le close par
           clientSince) : RDV déjà closé (✎ Modifier) ou fiche déjà cliente →
           on n'y touche pas. Ce premier tri lit la copie de la page ; le
           verrou définitif est posé plus bas, sur la fiche RELUE. */
        if (booking.outcome !== 'close' && !(opts.lead && (opts.lead.isClient === true || opts.lead.clientSince))) extra.clientSince = ts();
        /* Copie du closeData sur la fiche : le funnel retrouve l'encaissé
           déclaré même quand le RDV closé est hors de la période chargée. */
        if (cdNorm) extra.closedData = cdNorm;
        break;
      case 'non_close':   stage = 'closed_lost';                                    status = 'pas_interesse'; break;
      case 'offre':       stage = 'follow_up_closing';                              status = null;            break;
      case 'disqualifie': stage = 'disqualifie_closing';                            status = 'disqualifie';   break;
      case 'no_show':     stage = sb ? 'no_show_self' : 'no_show_setting';          status = 'follow_up_pm';  break;
      case 'annule':      stage = (opts.cancelledBy === 'equipe') ? 'rdv_annules_equipe' : 'rdv_annules_prospect'; status = 'follow_up_pm'; break;
      case 'replanifie':  stage = null;                                             status = sb ? 'rdv_self_booking' : 'rdv_pose'; break;
    }

    var updates = { updatedAt: ts() };
    if (stage) updates.stage = stage;
    if (status) updates.status = status;
    Object.keys(extra).forEach(function (k) { updates[k] = extra[k]; });

    var tlColor = o.color;
    var tlLabel = o.label;
    if (outcome === 'annule') {
      tlLabel = opts.cancelKind === 'non_honore' && opts.cancelledBy === 'equipe' ? 'Non honoré par l’équipe' : opts.cancelledBy === 'equipe' ? 'Annulé par l’équipe' : opts.cancelledBy === 'prospect' ? 'Annulé par le prospect' : 'Annulé';
      tlLabel += ' · ' + (m.name || '?') + (m.role ? ' (' + roleLabelAny(m.role) + ')' : '');
    }
    var tlText = o.icon + ' RDV ' + when + ' → ' + tlLabel + (sb ? ' (Self Booking)' : ' (Setting NB)') + (opts.note ? ' — ' + opts.note : '');
    updates.timeline_history = arrayUnion({ text: tlText, date: frDateTime(), color: tlColor });

    /* PHOTO AVANT ÉCRASEMENT — permet à clearOutcome() de remettre la fiche
       exactement dans son état d'avant, plutôt que de deviner. On ne
       photographie que les champs qu'on s'apprête à modifier, et seulement
       s'il n'y a pas déjà une photo (un « ✎ Modifier » ne doit pas écraser
       l'état d'origine par un état déjà pollué par le premier clic). */
    return _db.collection('leads').doc(leadId).get().then(function (snap) {
      var before = snap.exists ? (snap.data() || {}) : {};
      /* clientSince (référentiel du 25/11/2026, §8) : JAMAIS réécrit. La
         décision se prend sur la fiche RELUE à l'instant, pas sur la copie de
         la page (absente depuis l'Agenda, parfois périmée ailleurs) : une
         fiche déjà cliente — signature du contrat, premier close — garde sa
         date, sinon la vente changeait de jour, voire de mois, sur tous les
         écrans. Retiré AVANT la photo : un champ non modifié n'a pas à être
         restauré par clearOutcome. */
      /* LIMITE CONNUE (constat D03, laissée telle quelle : c'est une écriture,
         à trancher par Adrien) : corriger un close en « Non close » / « Offre » /
         « Disqua » par ✎ ne remet ni clientSince ni isClient à leur état d'avant
         (seul « Réinitialiser » — clearOutcome — restaure la photo). Un close
         corrigé puis REFAIT plus tard (autre RDV, autre mois) garde donc la date
         du PREMIER close, et le Stats funnel le range dans l'ancien mois. */
      if (updates.clientSince !== undefined && before.clientSince) delete updates.clientSince;
      var undo = {};
      LEAD_OUTCOME_FIELDS.forEach(function (f) {
        if (updates[f] !== undefined) undo[f] = before[f] === undefined ? null : before[f];
      });
      return _db.collection('leads').doc(leadId).update(updates).then(function () {
        if (booking.outcome) return null;   // déjà statué → photo d'origine conservée
        return _db.collection('bookings').doc(booking.id)
          .update({ outcomeUndo: { lead: undo, bookingStatus: booking.status || null, at: ts() } })
          .catch(function () {});
      });
    }).catch(function (e) {
      console.warn('[AlteoreFlow] propagation lead:', e && e.message, leadId, name);
    });
  }

  /* ═══ RÉINITIALISER UN RÉSULTAT DE RDV (clic par erreur) ═══════════════
     Efface le résultat du RDV et remet la fiche dans l'état photographié
     avant le clic. Ce qui n'est PAS fait, volontairement :
       · l'historique (outcomeHistory, timeline de la fiche) est conservé et
         complété d'une ligne « réinitialisé » — on ne réécrit pas le passé ;
       · les commissions déjà créées ne sont JAMAIS supprimées ici (c'est de
         l'argent) : elles sont retournées à l'appelant pour qu'il le dise,
         et se suppriment à la main dans le module Commissions.
     Refus si le RDV a été replanifié vers un autre RDV : la chaîne serait
     orpheline. On annule d'abord le RDV de remplacement. */
  function clearOutcome(booking, opts) {
    opts = opts || {};
    if (!booking || !booking.id) return Promise.reject(new Error('RDV introuvable'));
    var _db = db();
    var m = me() || { uid: null, name: null };

    return _db.collection('bookings').doc(booking.id).get().then(function (snap) {
      if (!snap.exists) throw new Error('RDV introuvable');
      var b = snap.data() || {};
      b.id = booking.id;
      if (!b.outcome) throw new Error('Ce RDV n\'a aucun résultat à effacer.');
      /* Un RDV RATTACHÉ (« déjà reposé », rescheduleLinked) se défait : le
         RDV de remplacement existait avant, on ne fait que retirer le lien.
         Un report créé par l'agenda reste bloqué (chaîne orpheline). */
      var linkedTo = (b.rescheduledToId && b.rescheduleLinked === true) ? b.rescheduledToId : null;
      if (b.rescheduledToId && !linkedTo) throw new Error('Ce RDV a été replanifié vers un autre RDV — supprime d\'abord le RDV de remplacement.');

      var DEL = firebase.firestore.FieldValue.delete();
      var undo = b.outcomeUndo || null;
      var patch = {
        outcome: DEL, outcomeAt: DEL, outcomeBy: DEL, outcomeByName: DEL,
        outcomeNote: DEL, outcomeDay: DEL, closeData: DEL,
        cancelledAt: DEL, cancelledBy: DEL, cancelledByName: DEL, cancelledOrigin: DEL, cancellation: DEL,
        noShowAt: DEL, noShowBy: DEL, noShowByName: DEL, completedAt: DEL,
        rescheduled: DEL, rescheduledToId: DEL, rescheduleLinked: DEL, outcomeUndo: DEL,
        /* Statut legacy : celui d'avant le clic si on l'a, sinon « confirmé »
           — un RDV sans résultat est un RDV qui reste à statuer. */
        status: (undo && undo.bookingStatus) || 'confirmed',
        statusUpdatedAt: ts(), statusUpdatedBy: m.uid, statusUpdatedByName: m.name,
        outcomeHistory: arrayUnion({
          outcome: null, reset: true, previous: b.outcome || null,
          at: new Date().toISOString(), by: m.uid, byName: m.name
        })
      };

      /* Rattachement : le lien retour du RDV de remplacement part dans le
         même lot — seulement s'il pointe bien vers ce RDV. */
      var pWrite;
      if (linkedTo) {
        var toRef = _db.collection('bookings').doc(linkedTo);
        pWrite = toRef.get().then(function (ts2) {
          var batch = _db.batch();
          batch.update(_db.collection('bookings').doc(booking.id), patch);
          if (ts2.exists && (ts2.data() || {}).rescheduledFromId === booking.id) {
            batch.update(toRef, { rescheduledFromId: DEL, rescheduleLink: DEL });
          }
          return batch.commit();
        });
      } else {
        pWrite = _db.collection('bookings').doc(booking.id).update(patch);
      }

      return pWrite.then(function () {
        /* Fiche : restauration à l'identique quand la photo existe. */
        var pLead = Promise.resolve();
        if (b.leadId && undo && undo.lead) {
          var restore = { updatedAt: ts() };
          LEAD_OUTCOME_FIELDS.forEach(function (f) {
            if (undo.lead[f] === undefined) return;
            restore[f] = undo.lead[f] === null ? firebase.firestore.FieldValue.delete() : undo.lead[f];
          });
          restore.timeline_history = arrayUnion({
            text: '↩️ Résultat « ' + ((OUTCOMES[b.outcome] || {}).label || b.outcome) + ' » réinitialisé'
                + (m.name ? ' par ' + m.name : ''),
            date: frDateTime(), color: '#94a3b8'
          });
          pLead = _db.collection('leads').doc(b.leadId).update(restore)
            .catch(function (e) { console.warn('[AlteoreFlow] restauration fiche:', e && e.message); });
        }
        /* Commissions auto de ce RDV — signalées, jamais supprimées. */
        return pLead.then(function () { return findAutoDealsForBooking(b); })
          .then(function (deals) {
            return { ok: true, restored: !!(undo && undo.lead), deals: deals || [] };
          });
      });
    });
  }

  /* ═══ REPLANIFICATION « DÉJÀ REPOSÉ » (14/10/2026) ═════════════════════
     Le prospect a décalé et un setter a déjà reposé le RDV de son côté : on
     RATTACHE ce RDV existant au lieu d'en créer un nouveau par l'agenda.
     Même chaînage que booking.html?reschedule= : l'ancien passe en
     `replanifie` + rescheduledToId, le remplaçant reçoit rescheduledFromId
     (→ sorti des « RDV pris / SET » : c'est un report, pas un nouveau set).
     Différences voulues avec l'agenda :
       · la source SB/NB du remplaçant n'est PAS touchée (trace réelle de qui
         l'a posé — la carte SB/NB du Close tranche au moment du close) ;
       · la fiche n'est PAS repassée en rdv_pose / rdv_self_booking : le
         remplaçant a déjà fait vivre la fiche (et peut être déjà statué) ;
       · rescheduleLinked:true → le rattachement se défait par Réinitialiser. */
  /* GARDE D'ÉCRITURE, pas une règle de statistique : dit seulement si un RDV
     peut encore servir de remplaçant dans un rattachement (un RDV dont le
     drapeau de report est resté posé est refusé, même re-statué). L'état d'un
     RDV pour les chiffres est StatsCore.etat(rdv) — ne pas réutiliser ce test
     dans un compteur. */
  function isDeadBooking(b) {
    return !b || b.status === 'cancelled' || b.outcome === 'annule' || b.outcome === 'replanifie' || b.rescheduled === true;
  }

  /* RDV pouvant remplacer `booking` : même lead (leadId), à défaut même
     email prospect. Exclus : lui-même, annulés / replanifiés, déjà
     remplaçants d'un autre RDV, hors périmètre Setting & Sales.
     Tri : ceux qui suivent l'ancien d'abord (chronologique), puis les autres. */
  function rescheduleCandidates(booking, typeMap) {
    if (!booking || !booking.id) return Promise.resolve([]);
    var _db = db();
    var email = String((booking.prospect && booking.prospect.email) || '').trim().toLowerCase();
    var qs = [];
    if (booking.leadId) qs.push(_db.collection('bookings').where('leadId', '==', booking.leadId).get());
    if (email) qs.push(_db.collection('bookings').where('prospect.email', '==', email).get());
    if (!qs.length) return Promise.resolve([]);
    return Promise.all(qs.map(function (p) { return p.catch(function () { return null; }); })).then(function (snaps) {
      var seen = {}, out = [];
      snaps.forEach(function (snap) {
        if (!snap) return;
        snap.forEach(function (d) {
          if (seen[d.id] || d.id === booking.id) return;
          seen[d.id] = 1;
          var b = d.data() || {};
          b.id = d.id;
          if (isDeadBooking(b) || b.rescheduledFromId) return;
          if (classifyBooking(b, typeMap || {}) === 'excluded') return;
          out.push(b);
        });
      });
      var ref = (booking.date || '') + ' ' + (booking.time || '');
      out.sort(function (a, b) {
        var ka = (a.date || '') + ' ' + (a.time || ''), kb = (b.date || '') + ' ' + (b.time || '');
        var aa = ka >= ref ? 0 : 1, ab = kb >= ref ? 0 : 1;
        if (aa !== ab) return aa - ab;
        return aa === 0 ? (ka < kb ? -1 : ka > kb ? 1 : 0) : (ka > kb ? -1 : ka < kb ? 1 : 0);
      });
      return out;
    });
  }

  function linkReschedule(booking, toId, opts) {
    opts = opts || {};
    if (!booking || !booking.id || !toId) return Promise.reject(new Error('RDV de remplacement manquant'));
    if (toId === booking.id) return Promise.reject(new Error('Un RDV ne peut pas se remplacer lui-même'));
    var _db = db();
    var m = me() || { uid: null, name: null };
    var oldRef = _db.collection('bookings').doc(booking.id);
    var newRef = _db.collection('bookings').doc(toId);
    var now = new Date();
    var info = {};

    return _db.runTransaction(function (tx) {
      return Promise.all([tx.get(oldRef), tx.get(newRef)]).then(function (snaps) {
        if (!snaps[0].exists) throw new Error('RDV introuvable');
        if (!snaps[1].exists) throw new Error('RDV de remplacement introuvable');
        var o = snaps[0].data() || {}, n = snaps[1].data() || {};
        if (o.rescheduledToId) throw new Error('Ce RDV est déjà replanifié vers un autre RDV.');
        if (n.rescheduledFromId) throw new Error('Le RDV choisi remplace déjà un autre RDV.');
        if (isDeadBooking(n)) throw new Error('Le RDV choisi est annulé ou replanifié.');

        var whenFr = (n.date ? n.date.split('-').reverse().join('/') : '?') + ' à ' + (n.time || '?');
        var note = 'Replanifié au ' + whenFr + ' (RDV déjà reposé)' + (opts.note ? ' — ' + opts.note : '');
        info = { leadId: o.leadId || n.leadId || null, whenFr: whenFr,
                 oldFr: (o.date ? o.date.split('-').reverse().join('/') : '?') + ' ' + (o.time || '') };

        var patch = {
          outcome: 'replanifie',
          outcomeAt: ts(),
          outcomeBy: m.uid, outcomeByName: m.name,
          outcomeNote: note,
          outcomeDay: dayKey(now),
          outcomeHistory: arrayUnion({ outcome: 'replanifie', note: note, linked: true, toId: toId, at: now.toISOString(), by: m.uid, byName: m.name }),
          status: 'cancelled',
          statusUpdatedAt: ts(), statusUpdatedBy: m.uid, statusUpdatedByName: m.name,
          cancelledAt: ts(), cancelledBy: m.uid, cancelledByName: m.name,
          cancellation: cancellationBlock({ origin: 'systeme', via: 'reschedule', reason: note, member: m }),
          rescheduled: true,
          rescheduledToId: toId,
          rescheduleLinked: true
        };
        /* Photo pour Réinitialiser : statut d'avant, fiche non modifiée.
           Un RDV déjà statué garde sa photo d'origine. */
        if (!o.outcome) patch.outcomeUndo = { lead: {}, bookingStatus: o.status || null, at: ts() };
        tx.update(oldRef, patch);
        tx.update(newRef, {
          rescheduledFromId: booking.id,
          rescheduleLink: { fromId: booking.id, by: m.uid, byName: m.name, at: now.toISOString() }
        });
      });
    }).then(function () {
      if (info.leadId) {
        addLeadTimeline(info.leadId,
          '📅 RDV du ' + info.oldFr + ' replanifié → ' + info.whenFr + ' (RDV déjà reposé, rattaché' + (m.name ? ' par ' + m.name : '') + ')',
          '#a78bfa');
      }
      return { ok: true, rescheduledToId: toId, whenFr: info.whenFr };
    });
  }

  /* Retrouve les commissions AUTO générées par un RDV (dealKey = id_closing /
     id_setting), en balayant les mois où elles ont pu être rangées : le
     Setting a pu être versé sur M+1 (règle du 26/07, réactivable dans
     _config/commissions) ou déplacé à la main. */
  function findAutoDealsForBooking(b) {
    var _db = db();
    var cd = b.closeData || {};
    var slugs = [];
    if (cd.closerSlug) slugs.push(cd.closerSlug);
    if (cd.setterSlug && slugs.indexOf(cd.setterSlug) < 0) slugs.push(cd.setterSlug);
    if (!slugs.length) return Promise.resolve([]);
    var base = (b.outcomeDay && /^\d{4}-\d{2}/.test(String(b.outcomeDay)))
      ? String(b.outcomeDay).slice(0, 7) : monthKey();
    var mks = [-1, 0, 1, 2].map(function (d) { return shiftMonthKey(base, d); });
    var keys = { }; keys[b.id + '_closing'] = 1; keys[b.id + '_setting'] = 1;
    var found = [];
    var proms = [];
    slugs.forEach(function (slug) {
      mks.forEach(function (mk) {
        proms.push(_db.collection('commissions').doc(slug).collection('mois').doc(mk).get()
          .then(function (s) {
            if (!s.exists) return;
            ((s.data() || {}).deals || []).forEach(function (d) {
              if (d && d.dealKey && keys[d.dealKey]) found.push({ slug: slug, month: mk, type: d.type, comm: d.comm, bonus: d.bonus });
            });
          }).catch(function () {}));
      });
    });
    return Promise.all(proms).then(function () { return found; });
  }

  /* ═══ 4. COMMISSIONS AUTO ══════════════════════════════════════════════
     Un Close ⇒ jusqu'à 2 deals dans commissions/{slug}/mois/{YYYY-MM} :
       - Closing (closer)  : COMM_RULES.closing[offre][pif|mensualise] + prime PIF
       - Setting (setter)  : noBooking si RDV setter (NB), selfBooking si SB
     Idempotent par dealKey = {bookingId}_{closing|setting} : re-cliquer
     Close ne duplique jamais. ok:false → validé à l'encaissement. */
  /* slug optionnel : barème du CONTRAT du membre (memberContract), sinon
     barème historique. */
  function calcClosingComm(offre, subtype, slug) {
    var r = closingRule(slug, offre); if (!r) return 0;
    return Number(subtype === 'pif' ? r.pif : r.mensualise) || 0;
  }
  function calcClosingBonus(offre, subtype, slug) { return subtype === 'pif' ? pifBonusRule(slug, offre) : 0; }
  function calcSettingComm(offre, sb, slug) {
    var r = settingRule(slug, offre); if (!r) return 0;
    return Number(sb ? r.selfBooking : r.noBooking) || 0;
  }

  /* Mois voisins d'une clé 'YYYY-MM'. */
  function shiftMonthKey(mk, delta) {
    var p = String(mk).split('-');
    var d = new Date(+p[0], (+p[1] - 1) + delta, 1);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1);
  }

  /* alsoLookIn : mois SUPPLÉMENTAIRES où chercher le dealKey avant de créer.
     Indispensable depuis le décalage des commissions Setting : si le deal a
     été déplacé à la main vers un autre mois (module Commissions), re-valider
     le close ne doit pas en recréer un second dans le mois par défaut. */
  function appendDealIfAbsent(slug, mk, deal, alsoLookIn) {
    var _db = db();
    var ref = _db.collection('commissions').doc(slug).collection('mois').doc(mk);
    var others = (alsoLookIn || []).filter(function (o) { return o && o !== mk; })
      .map(function (o) { return _db.collection('commissions').doc(slug).collection('mois').doc(o); });
    return _db.runTransaction(function (tx) {
      /* Toutes les lectures AVANT la moindre écriture (contrainte Firestore). */
      return Promise.all([tx.get(ref)].concat(others.map(function (r) { return tx.get(r); })))
        .then(function (snaps) {
          var elsewhere = snaps.slice(1).some(function (s) {
            return ((s.exists && s.data().deals) || []).some(function (d) { return d && d.dealKey && d.dealKey === deal.dealKey; });
          });
          if (elsewhere) return { created: false, slug: slug, deal: deal, movedByHand: true };
          var snap = snaps[0];
          var deals = (snap.exists && snap.data().deals) || [];
          var exists = deals.some(function (d) { return d && d.dealKey && d.dealKey === deal.dealKey; });
          if (exists) return { created: false, slug: slug, deal: deal };
          deals.push(deal);
          tx.set(ref, { deals: deals }, { merge: true });
          return { created: true, slug: slug, deal: deal };
        });
    }).catch(function (e) {
      /* Erreur REMONTÉE (rules csm, offline…) — jamais avalée : l'UI doit
         pouvoir prévenir que la commission n'a PAS été créée. */
      console.warn('[AlteoreFlow] commission non créée (' + slug + '):', e && e.message);
      return { created: false, slug: slug, deal: deal, error: (e && e.message) || 'Erreur inconnue' };
    });
  }

  /* ═══ MOIS DE VERSEMENT DU SETTING (07/10/2026) ═══════════════════════
     _config/commissions.settingPayMonth :
       'same' (défaut) → la commission de setting est rangée sur le mois du
                          close, comme le closing (décision Adrien 07/10/2026 :
                          la trésorerie le permet, plus simple pour tous) ;
       'next'          → ancienne règle du 26/07 : versée avec la paie de M+1.
     Interrupteur réservé aux admins dans le module Commissions. Lu à CHAQUE
     close (pas de cache : un changement d'admin s'applique sans recharger).
     Lecture impossible (rules pas encore à jour, hors ligne…) → défaut 'same'. */
  var SETTING_PAY_DEFAULT = 'same';
  function loadCommissionsConfig() {
    return db().collection('_config').doc('commissions').get().then(function (s) {
      var d = s.exists ? (s.data() || {}) : {};
      return { settingPayMonth: d.settingPayMonth === 'next' ? 'next' : SETTING_PAY_DEFAULT };
    }).catch(function (e) {
      console.warn('[AlteoreFlow] _config/commissions illisible, défaut « ' + SETTING_PAY_DEFAULT + ' » :', e && e.message);
      return { settingPayMonth: SETTING_PAY_DEFAULT };
    });
  }

  /* ═══ FÉLICITATIONS AU SETTER (07/10/2026) ════════════════════════════
     Une commission de setting NOUVELLEMENT créée (jamais sur un re-close)
     dépose sale_celebrations/{dealKey} : alteore-celebration.js (injecté
     par nav.js) l'affiche en pop-up au setter à sa prochaine page, puis
     pose seenAt. Pas de pop-up quand le setter est aussi le closer : c'est
     lui qui vient de cliquer Close. Fire-and-forget : un échec ici ne doit
     jamais faire croire que la commission n'est pas créée. */
  var OFFRE_LABELS = { 'BP 12': 'Business Phénix', 'Elite': 'Élite Phénix', 'Titan': 'Titan', 'BP 6': 'BP 6' };
  function createSaleCelebration(res, closeData, closeMonth, payMonth) {
    if (!res || !res.created || !res.deal || !res.deal.dealKey) return Promise.resolve(null);
    if (closeData.closerSlug && closeData.closerSlug === closeData.setterSlug) return Promise.resolve(null);
    var target = memberBySlug(closeData.setterSlug);
    if (!target || !target.firebaseUid) {
      console.warn('[AlteoreFlow] félicitations : firebaseUid introuvable pour', closeData.setterSlug);
      return Promise.resolve(null);
    }
    var closer = closeData.closerSlug ? memberBySlug(closeData.closerSlug) : null;
    var m = me() || {};
    var deal = res.deal;
    return db().collection('sale_celebrations').doc(deal.dealKey).set({
      kind: 'setting',
      targetUid: target.firebaseUid,
      targetSlug: closeData.setterSlug,
      targetName: target.shortName || target.displayName || target.fullName || closeData.setterSlug,
      client: deal.client || 'Client',
      offre: deal.offre || null,
      offreLabel: OFFRE_LABELS[deal.offre] || deal.offre || '',
      comm: Number(deal.comm) || 0,
      closerSlug: closeData.closerSlug || null,
      closerName: closer ? (closer.shortName || closer.displayName || closer.fullName || closeData.closerSlug) : null,
      closeMonth: closeMonth,
      payMonth: payMonth,
      bookingId: deal.bookingId || null,
      leadId: deal.leadId || null,
      dealKey: deal.dealKey,
      createdAt: ts(),
      createdBy: m.uid || null,
      createdByName: m.name || null,
      seenAt: null
    }).catch(function (e) {
      console.warn('[AlteoreFlow] félicitations non créées (' + closeData.setterSlug + '):', e && e.message);
      return null;
    });
  }

  function createCommissionDeals(booking, closeData, lead) {
    return loadCommissionsConfig().then(function (cfg) {
      return createCommissionDealsWith(booking, closeData, lead, cfg);
    });
  }

  function createCommissionDealsWith(booking, closeData, lead, cfg) {
    var prospect = booking.prospect || {};
    var clientName = ((prospect.prenom || '') + ' ' + (prospect.nom || '')).trim() || (lead && lead.nom) || 'Client';
    var email = prospect.email || (lead && lead.email) || '';
    var sb = closeData.sb === true;
    /* Mois du deal = mois du PREMIER close : re-valider en août un close de
       juillet ne recrée pas les deals dans un doc d'août vierge (l'anti-
       doublon par dealKey ne regarde qu'un seul doc mensuel).
       Mois ET date à l'heure de PARIS (25/11/2026) : avant, le mois suivait
       l'horloge de l'appareil et la date celle de Paris — un close validé de
       l'étranger le dernier soir du mois était daté du 1er et rangé dans le
       mois d'avant. Les documents déjà écrits ne sont pas déplacés. */
    var mk = monthKey();
    var dateFr = frDate();
    if (booking.outcome === 'close' && booking.outcomeDay && /^\d{4}-\d{2}/.test(String(booking.outcomeDay))) {
      mk = String(booking.outcomeDay).slice(0, 7);
      var odp = String(booking.outcomeDay).split('-');
      dateFr = odp[2] + '/' + odp[1] + '/' + odp[0];
    }
    var jobs = [];

    if (closeData.closerSlug) {
      jobs.push(appendDealIfAbsent(closeData.closerSlug, mk, {
        client: clientName, email: email,
        offre: closeData.offre, type: 'Closing',
        subtype: closeData.subtype,
        date: dateFr,
        contracteHT: Number(closeData.contracte) || 0,
        collecteHT: Number(closeData.collecte) || 0,
        comm: calcClosingComm(closeData.offre, closeData.subtype, closeData.closerSlug),
        bonus: calcClosingBonus(closeData.offre, closeData.subtype, closeData.closerSlug),
        notes: 'AUTO — Close ' + (sb ? 'Self Booking' : 'Setting NB') + (closeData.paiement ? ' · ' + closeData.paiement : ''),
        ok: false,
        auto: true,
        bookingId: booking.id,
        leadId: booking.leadId || null,
        dealKey: booking.id + '_closing'
      }));
    }
    if (closeData.setterSlug) {
      /* MOIS DE VERSEMENT DU SETTING — piloté par _config/commissions
         (loadCommissionsConfig) : mois du close par défaut depuis le
         07/10/2026, M+1 si un admin réactive l'ancienne règle du 26/07.
         Seul le DOCUMENT MENSUEL qui héberge le deal change : sa date reste
         celle du close, et le funnel le compte sur le mois du close (il
         filtre sur `date`, pas sur le doc). Le module Commissions permet
         toujours de déplacer un deal d'un mois (◀ ▶). */
      var payNext = cfg && cfg.settingPayMonth === 'next';
      var mkSetting = payNext ? shiftMonthKey(mk, 1) : mk;
      /* Anti-doublon : on cherche le dealKey dans les mois voisins — un deal
         posé en M+1 avant la bascule, ou déplacé à la main, n'est jamais recréé. */
      jobs.push(appendDealIfAbsent(closeData.setterSlug, mkSetting, {
        client: clientName, email: email,
        offre: closeData.offre, type: 'Setting',
        subtype: sb ? 'selfBooking' : 'noBooking',
        date: dateFr,
        contracteHT: 0, collecteHT: 0,
        comm: calcSettingComm(closeData.offre, sb, closeData.setterSlug),
        bonus: 0,
        notes: 'AUTO — Setting ' + (sb ? 'Self Booking' : 'No-Booking') + ' du close de ' + clientName
             + (payNext ? ' (close ' + mk + ', versé ' + mkSetting + ')' : ''),
        ok: false,
        auto: true,
        closeMonth: mk,          // mois du close — trace d'un éventuel décalage
        shifted: payNext,        // true = posé par la règle M+1 (≠ déplacement manuel)
        bookingId: booking.id,
        leadId: booking.leadId || null,
        dealKey: booking.id + '_setting'
      }, [mk, shiftMonthKey(mk, 1), shiftMonthKey(mk, 2), shiftMonthKey(mk, -1)]).then(function (res) {
        return createSaleCelebration(res, closeData, mk, mkSetting).then(function () { return res; });
      }));
    }
    return Promise.all(jobs); // chaque job catch ses erreurs et les remonte ({error})
  }

  /* ═══ 4bis. CLOSE DEPUIS LA FICHE / LEADS LIVE (cartes du Close) ════════
     Résolution automatique closer/setter pour les commissions — plus aucun
     sélecteur à remplir : closer = membre sales connecté (sinon le seul
     closer actif) · setter = setter désigné sur la fiche, sinon poseur du
     RDV, sinon PERSONNE (30/11/2026 : plus de repli sur le gestionnaire de la
     fiche ni sur le seul setter actif). Jamais un membre hors équipe sales.
     ⚠ RÈGLE DE COMMISSION (écriture), volontairement inchangée par l'audit du
     25/11/2026. Pour les STATISTIQUES, le setter et le closer d'un RDV sont
     StatsCore.setterDuRdv(rdv, fiche) / StatsCore.closerDuRdv(rdv, …) — sans
     filtre « équipe sales » ni repli « le seul setter / closer actif » — et
     ceux d'un close viennent de FunnelCore.buildCloses (row.setter,
     row.closer). Le canal d'un close (Self Booking / Setting) y est lu sur le
     RDV porteur ; la commission, elle, suit la réponse du closer
     (closeData.sb) : un écart est signalé (row.canalEcart), jamais corrigé. */
  function resolveClosingActors(lead, booking) {
    var team = salesMembers();
    var m = me();
    var closer = null;
    if (m && m.resolved && isSalesMember(m.slug) && isCloserRole(m.role)) closer = m.slug;
    if (!closer) {
      var closers = team.filter(function (x) { return isCloserRole(x.role); });
      if (closers.length === 1) closer = closers[0].slug;
      else if (m && m.resolved && isSalesMember(m.slug)) closer = m.slug;
    }
    var setter = null;
    /* LA FICHE PRIME (18/09/2026) : lead.setterSlug est verrouillé 🔒 (posé à la
       création, par un lien setter attribué, ou désigné à la main dans Leads
       Live) — il passe AVANT le poseur du RDV. Fiche à Valentin, RDV cliqué
       par Élodie, setter désigné = Valentin → commission Setting à Valentin. */
    if (lead && lead.setterSlug && isSalesMember(lead.setterSlug)) setter = lead.setterSlug;
    /* SETTER PARTI (10/10/2026, décision Adrien) : la fiche a été settée par
       un membre parti (fiche verrouillée sur lui, ou RDV posé par lui) →
       AUCUNE commission Setting, ni pour lui ni pour le repreneur de la fiche.
       Sans ce garde-fou, le repli assignedTo la donnerait au repreneur. */
    if (!setter && departedSetter(lead, booking)) return { closerSlug: closer, setterSlug: null };
    if (!setter && booking && booking.bookedBySlug && isSalesMember(booking.bookedBySlug)) setter = booking.bookedBySlug;
    /* setterSlug (10/09/2026) : le setter qui a CRÉÉ et travaillé la fiche —
       posé à la création par un membre au rôle setting. Prime sur assignedTo :
       Steven crée la fiche, l'attribue à Élodie et le prospect réserve seul →
       la commission Setting est à Steven, pas à Élodie (contrat art. 7.3). */
    if (!setter && lead && lead.setterSlug && isSalesMember(lead.setterSlug)) setter = lead.setterSlug;
    /* SETTER PROUVÉ SEULEMENT (30/11/2026, décision Adrien) : plus de repli
       sur le gestionnaire de la fiche (assignedTo) ni sur « le seul setter
       actif ». Un prospect qui réserve seul (Instagram, tunnel) et dont la
       fiche est attribuée au closer donnait à ce closer une commission
       « Setting Self Booking » sans aucun setting de sa part. Sans setter
       désigné sur la fiche ni poseur du RDV : AUCUNE commission Setting. */
    return { closerSlug: closer, setterSlug: setter };
  }

  /* Close validé par les cartes SANS passer par un RDV : on cherche d'abord
     un RDV sales du lead encore SANS résultat (le close « appartient » à ce
     RDV → rapports Close SB / Set NB exacts) ; si tous les RDV sont déjà
     statués — ou s'il n'y en a aucun — on ferme la fiche en direct et les
     commissions prennent un dealKey lead_<id> (idempotent : re-valider les
     cartes sur le même lead ne duplique rien). On n'écrase JAMAIS un
     résultat de RDV déjà saisi. */
  function applyFicheClose(leadId, lead, closeData, opts) {
    opts = opts || {};
    /* Close sans équipe chargée → refus AVANT toute lecture ou écriture (D02). */
    var refusEquipe = refusCloseSansEquipe();
    if (refusEquipe) return refusEquipe;
    var _db = db();
    /* Un typeMap vide ({} posé en attendant le fetch) ne compte pas : on
       recharge — sinon un RDV coaching détectable par son type, ou un type
       setter-only, serait mal classé (fix revue 14/07). */
    var pTypeMap = (opts.typeMap && Object.keys(opts.typeMap).length)
      ? Promise.resolve(opts.typeMap) : loadTypeMap();
    var pBookings = opts.bookings ? Promise.resolve(opts.bookings)
      : _db.collection('bookings').where('leadId', '==', leadId).get()
          .then(function (snap) {
            var out = [];
            snap.forEach(function (doc) { var d = doc.data(); d.id = doc.id; out.push(d); });
            return out;
          }).catch(function () { return []; });

    return Promise.all([pTypeMap, pBookings]).then(function (res) {
      var typeMap = res[0] || {}, bookings = res[1] || [];
      /* Re-close d'une fiche DÉJÀ cliente (pastille restée cliquable, correction
         des cartes…) : on met à jour le close SANS dupliquer les commissions ni
         réécrire clientSince — promesse du récap « aucune commission dupliquée ». */
      /* 13/10/2026 : « déjà client » ne veut PAS dire « close déjà enregistré ».
         La signature du contrat passe la fiche en client toute seule
         (onWebhookInbox, signature_completed) AVANT que le closer valide le
         close : le close de Charlotte (Anthony) est parti sans aucune
         commission et sans résultat sur le RDV. Un close est enregistré quand
         la fiche porte closedData ou qu'un RDV est statué « close ». */
      var alreadyClient = !!((lead && lead.closedData) ||
        bookings.some(function (b) { return b && b.outcome === 'close'; }));
      /* Le RDV qui porte le close : sans résultat, ou resté sur « Offre »
         (pitché, client revenu signer) — un close remplace l'offre. */
      var cands = alreadyClient ? [] : bookings.filter(function (b) {
        return classifyBooking(b, typeMap) !== 'excluded' && classifyBooking(b, typeMap) !== 'admin'
          && (!b.outcome || b.outcome === 'offre') && b.status !== 'cancelled' && b.status !== 'no_show';
      });
      cands.sort(function (a, b2) {
        var ka = (a.date || '') + 'T' + (a.time || ''), kb = (b2.date || '') + 'T' + (b2.time || '');
        return ka < kb ? 1 : (ka > kb ? -1 : 0); // plus récent d'abord
      });
      if (cands.length) {
        /* Le RDV porte le close — pipeline complet (patch RDV + fiche + commissions).
           Si la fiche était déjà cliente, les commissions du close initial existent :
           on ne les recrée pas. */
        return setOutcome(cands[0], 'close', { closeData: closeData, lead: lead, typeMap: typeMap, note: opts.note, skipCommissions: alreadyClient || opts.skipCommissions })
          .then(function (r) { r.viaBookingId = cands[0].id; return r; });
      }
      /* — Close direct sur la fiche — */
      var m = me() || { uid: null, name: null };
      var sb = closeData.sb === true;
      var cd = {
        offre: closeData.offre || 'BP 12',
        subtype: closeData.subtype === 'pif' ? 'pif' : 'mensualise',
        contracte: Number(closeData.contracte) || 0,
        collecte: Number(closeData.collecte) || 0,
        paiement: closeData.paiement || null,
        closerSlug: closeData.closerSlug || null,
        setterSlug: closeData.setterSlug || null,
        sb: sb
      };
      var updates = {
        stage: sb ? 'closed_won_self' : 'closed_won_setting',
        status: 'client',
        isClient: true,
        closedData: cd,           // trace du close fiche (offre/encaissé déclaré)
        closedBy: m.uid, closedByName: m.name,
        updatedAt: ts(),
        timeline_history: arrayUnion({
          text: (alreadyClient ? '✎ Close mis à jour ' : '🏆 Close ') + (sb ? '(Self Booking)' : '(Setting NB)') + ' — ' + offreCode(cd.offre, cd.subtype) + ' · '
            + (cd.subtype === 'pif' ? 'PIF' : 'Mensualisé') + ' · encaissé ' + cd.collecte + ' € HT',
          date: frDateTime(), color: '#10b981'
        })
      };
      /* clientSince (référentiel du 25/11/2026, §8) : JAMAIS réécrit — posé
         seulement s'il manque. Avant, un close validé en direct sur une fiche
         déjà passée cliente par la SIGNATURE du contrat (pas encore de
         closedData ni de RDV closé) re-datait la vente au jour du clic : elle
         changeait de jour, voire de mois, sur tous les écrans. La décision se
         prend sur la fiche RELUE à l'instant ; si la relecture échoue (hors
         ligne), sur la copie de la page — le close n'est jamais bloqué. */
      var leadRef = _db.collection('leads').doc(leadId);
      return leadRef.get().then(function (snap) {
        return snap.exists ? (snap.data() || {}) : {};
      }, function (e) {
        console.warn('[AlteoreFlow] close fiche : relecture impossible, décision sur la copie de la page :', e && e.message);
        return lead || {};
      }).then(function (fiche) {
        /* Même verrou, même limite connue (D03) : voir propagateOutcomeToLead. */
        if (!alreadyClient && !fiche.clientSince) updates.clientSince = ts();
        return leadRef.update(updates);
      }).then(function () {
        var pseudo = { id: 'lead_' + leadId, prospect: {}, leadId: leadId };
        if (opts.skipCommissions || alreadyClient) return { ok: true, sb: sb, deals: [], direct: true, updated: alreadyClient };
        return createCommissionDeals(pseudo, cd, lead || null).then(function (deals) {
          return { ok: true, sb: sb, deals: deals || [], direct: true };
        });
      });
    });
  }

  /* ═══ Overrides rapports journaliers ═══════════════════════════════════
     rapport_overrides/{slug}/jours/{YYYY-MM-DD} :
       { day, setting:{champ:val}, closing:{champ:val}, note, updatedAt/By } */
  function saveDayOverride(slug, day, scope, values, note) {
    var m = me() || {};
    var patch = { day: day, updatedAt: ts(), updatedBy: m.uid || null, updatedByName: m.name || null };
    patch[scope] = values || {};
    var fields = ['day', 'updatedAt', 'updatedBy', 'updatedByName', scope];
    if (note !== undefined) { patch.note = note || null; fields.push('note'); }
    /* mergeFields : remplace le scope (setting|closing) EN ENTIER — vider un
       champ retire réellement sa correction — sans toucher l'autre scope. */
    return db().collection('rapport_overrides').doc(slug).collection('jours').doc(day)
      .set(patch, { mergeFields: fields });
  }
  /* Corrections ✎ d'un membre sur une plage de jours → { 'AAAA-MM-JJ': doc }.
     Lecture en échec → table VIDE portant `_erreur` (les chiffres affichés
     seraient alors ceux de la base, sans les corrections : à dire à l'écran).
     Rappel du référentiel (décision D9) : une correction ne s'applique plus
     qu'aux groupes téléphone, messages et actions de fiche
     (StatsCore.correctionAutorisee) ; ce chargeur rend TOUT ce qui est
     enregistré, c'est la page qui trie. */
  function loadOverrides(slug, fromDay, toDay) {
    return db().collection('rapport_overrides').doc(slug).collection('jours')
      .where('day', '>=', fromDay).where('day', '<=', toDay).get()
      .then(function (snap) {
        var out = {};
        snap.forEach(function (doc) { out[doc.id] = doc.data(); });
        return out;
      }).catch(function (e) {
        console.warn('[AlteoreFlow] overrides:', e && e.message);
        return marquer({}, '_erreur', 'corrections manuelles : ' + messageErreur(e));
      });
  }

  /* ═══ Loaders communs des rapports ═════════════════════════════════════ */
  /* Table des types de consultation { typeId: { isSetterOnly, isCoaching,
     label, formFields, slug } }. Lecture en échec → table VIDE portant
     `_erreur` : sans elle, un RDV du lien setter resté en source
     'self_booking' est classé Self Booking et un RDV coaching reconnu par son
     seul type entre dans les RDV de vente — la répartition Self Booking /
     Setting affichée peut être fausse, la page doit le dire. */
  function loadTypeMap() {
    return db().collection('booking_config').doc('_types').get().then(function (snap) {
      var map = {};
      ((snap.exists && snap.data().list) || []).forEach(function (t) {
        /* formFields : sert à sales-leads pour retrouver le libellé des
           réponses de formulaire des RDV antérieurs au champ formAnswers
           (posé sur les bookings depuis le 02/09/2026). */
        if (t && t.id) map[t.id] = { isSetterOnly: t.isSetterOnly === true, isCoaching: t.isCoaching === true, label: t.label || t.id, formFields: t.formFields || [], slug: t.slug || '' };
      });
      return map;
    }).catch(function (e) {
      console.warn('[AlteoreFlow] types de RDV illisibles :', e && e.message);
      return marquer({}, '_erreur', 'types de RDV : ' + messageErreur(e));
    });
  }

  /* Actions d'un membre sur une plage de jours (bornes incluses). Le champ
     `day` est le jour de PARIS de l'action (dayKey) depuis la mise en ligne de
     l'audit du 25/11/2026 ; les actions plus anciennes gardent le jour de
     l'appareil qui les a écrites (rien n'est réécrit).
     Lecture en échec → tableau VIDE portant `_erreur`. */
  function loadActions(slug, fromDay, toDay) {
    return db().collection('lead_actions').doc(slug).collection('items')
      .where('day', '>=', fromDay).where('day', '<=', toDay).get()
      .then(function (snap) {
        var out = [];
        snap.forEach(function (doc) { var d = doc.data(); d._id = doc.id; out.push(d); });
        return out;
      }).catch(function (e) {
        console.warn('[AlteoreFlow] actions:', e && e.message);
        return marquer([], '_erreur', 'journal d’actions : ' + messageErreur(e));
      });
  }

  /* Appels (call_logs) d'un membre, ou de toute l'équipe (fUid null, admin),
     sur une plage [from, to]. Renvoie TOUS les sens : c'est la page qui garde
     les sortants (« Appels » = sortants) et compte les décrochés par
     isAnswered. Les appels d'un ancien membre ne sont jamais retirés ici.

     Plus de plafond muet (audit du 25/11/2026) : lecture par pages de
     CALLS_PAGE jusqu'à épuisement ; au-delà de CALLS_MAX documents la lecture
     s'arrête et le tableau porte `_tronque = true`. Lecture en échec (droits,
     réseau) → tableau VIDE portant `_erreur` : une erreur n'est pas « zéro
     appel ».
       · admin (ou droit d'écoute) : plage de dates, triée, filtrée par uid ici ;
         le tableau porte `_sansAuteur` = nombre de sortants de la plage SANS
         userId (utilisateur Ringover non relié à un compte), qu'aucun onglet
         de personne ne peut donc recevoir ;
       · sales : ses propres appels sur la plage (userId + dates, index déjà
         utilisé par l'historique du Dialer et la page Appels). Si cet index
         manque, repli sur l'ancienne lecture « tous ses appels, filtrés par
         date ici » — désormais complète, plus coupée aux 5 000 premiers. */
  var CALLS_PAGE = 5000;
  var CALLS_MAX = 30000;
  var _callsIndexAbsent = false;   // mémorisé pour la session : pas de 2ᵉ essai voué à l'échec
  function loadCallsForMember(fUid, from, to, isAdminRole) {
    var _db = db();
    var fromMs = from.getTime(), toMs = to.getTime();
    var fromTs = firebase.firestore.Timestamp.fromDate(from);
    var toTs = firebase.firestore.Timestamp.fromDate(to);
    function fini(res) {
      var out = [], sansAuteur = 0;
      res.docs.forEach(function (doc) {
        var d = doc.data();
        var ms = d.initiatedAt && d.initiatedAt.toMillis ? d.initiatedAt.toMillis() : null;
        if (ms == null || ms < fromMs || ms > toMs) return;
        if (fUid && d.userId !== fUid) {
          if (!d.userId && d.direction === 'outbound') sansAuteur++;
          return;
        }
        out.push(d);
      });
      if (res.tronque) marquer(out, '_tronque', true);
      if (sansAuteur) marquer(out, '_sansAuteur', sansAuteur);
      return out;
    }
    function echec(e) {
      console.warn('[AlteoreFlow] calls:', e && e.message);
      return marquer([], '_erreur', 'appels : ' + messageErreur(e));
    }
    if (!isAdminRole && !fUid) return Promise.resolve(marquer([], '_erreur', 'appels : aucun compte relié à ce membre'));
    if (isAdminRole) {
      return lirePages(_db.collection('call_logs')
        .where('initiatedAt', '>=', fromTs).where('initiatedAt', '<=', toTs)
        .orderBy('initiatedAt', 'asc'), CALLS_PAGE, CALLS_MAX).then(fini).catch(echec);
    }
    var siens = _db.collection('call_logs').where('userId', '==', fUid);
    function toutSonHistorique() { return lirePages(siens, CALLS_PAGE, CALLS_MAX).then(fini); }
    if (_callsIndexAbsent) return toutSonHistorique().catch(echec);
    return lirePages(siens.where('initiatedAt', '>=', fromTs).where('initiatedAt', '<=', toTs)
      .orderBy('initiatedAt', 'desc'), CALLS_PAGE, CALLS_MAX)
      .then(fini, function (e) {
        var txt = String((e && (e.code || '')) + ' ' + (e && e.message || ''));
        if (!/failed-precondition|index/i.test(txt)) throw e;
        _callsIndexAbsent = true;
        console.warn('[AlteoreFlow] calls : index (userId, initiatedAt) indisponible — lecture de tout l’historique du membre.', e && e.message);
        return toutSonHistorique();
      }).catch(echec);
  }

  /* RDV dont la DATE (d._inDue) OU la CRÉATION (d._inCreated) tombe dans la
     plage — les deux axes du référentiel : « RDV » se compte à la date du RDV,
     « RDV pris » / « Sets » à sa création. Aucun filtre ici (classe, état,
     membre parti) : la page applique StatsCore. Pas de plafond de lecture.
     Lecture en échec → tableau VIDE portant `_erreur`. Tout ou rien, exprès :
     une seule des deux requêtes donnerait des chiffres plausibles mais faux
     (des RDV sans leurs prises, ou l'inverse). */
  function loadBookingsRange(fromDay, toDay, fromDate, toDate) {
    var _db = db();
    var byId = {};
    var qA = _db.collection('bookings').where('date', '>=', fromDay).where('date', '<=', toDay).get();
    var qB = _db.collection('bookings')
      .where('createdAt', '>=', firebase.firestore.Timestamp.fromDate(fromDate))
      .where('createdAt', '<=', firebase.firestore.Timestamp.fromDate(toDate)).get();
    return Promise.all([qA, qB]).then(function (res) {
      res.forEach(function (snap, idx) {
        snap.forEach(function (doc) {
          var d = byId[doc.id];
          if (!d) { d = doc.data(); d.id = doc.id; d._inDue = false; d._inCreated = false; byId[doc.id] = d; }
          if (idx === 0) d._inDue = true; else d._inCreated = true;
        });
      });
      return Object.keys(byId).map(function (k) { return byId[k]; });
    }).catch(function (e) {
      console.warn('[AlteoreFlow] bookings:', e && e.message);
      return marquer([], '_erreur', 'RDV : ' + messageErreur(e));
    });
  }

  /* Map personId (booking_config) → { firebaseUid, name } pour rattacher
     les RDV aux membres (closer). Lecture en échec → table VIDE portant
     `_erreur` : sans elle, l'hôte d'un RDV n'est plus résolu et ses RDV
     tombent en « Non attribué ». */
  function loadPersonsMap() {
    return db().collection('booking_config').get().then(function (snap) {
      var map = {};
      snap.forEach(function (doc) {
        var d = doc.data();
        if (d && d.__type === 'person') map[doc.id] = { firebaseUid: d.firebaseUid || null, name: d.name || doc.id };
      });
      return map;
    }).catch(function (e) {
      console.warn('[AlteoreFlow] fiches d’agenda illisibles :', e && e.message);
      return marquer({}, '_erreur', 'fiches d’agenda : ' + messageErreur(e));
    });
  }

  /* ── Verdict REVENUE d'un RDV closé (13/10/2026) — ANCIENNE LECTURE ──
     ⚠ La liste unique des closes est FunnelCore.loadCloses (référentiel du
     25/11/2026 : un close = un client gagné, daté du jour de la vente). Les
     écrans comptent Closes / Contracté / Collecté à partir d'elle. Cette
     fonction reste exportée pour les pages qui l'appellent encore ; elle ne
     doit plus servir à sommer des closes ni des montants.

     Règle REVENUE de funnel-core.js (FunnelCore.revClient) — jamais recopiée
     ici. Charge les paiements (collection entière) et les fiches des RDV
     closés, puis renvoie revOf(booking) →
     { cancelled, reason, paid, con, pending, hasPay, declCol } en HT.
     Un client n'est chiffré qu'UNE fois : un 2ᵉ RDV closé du même client
     renvoie le même verdict avec des montants à 0 (dup: true).

     Rien de muet (audit du 25/11/2026) :
       · plus de plafond : TOUTES les fiches des RDV closés sont lues, par
         lots (avant : les 200 premières, les suivantes chiffrées sans fiche) ;
       · une fiche FUSIONNÉE (_merged) n'est jamais utilisée : le verdict suit
         la fiche gardée (_mergedInto, 3 sauts au plus) — deux RDV closés
         portés par les deux fiches d'un même client ne font qu'un client ;
         sans fiche gardée lisible, le RDV est chiffré comme un RDV sans fiche ;
       · une lecture en échec se VOIT : la fonction renvoyée porte `_erreur`
         (texte à afficher, null si tout a été lu). Paiements illisibles ou
         funnel-core.js absent → revOf(b) renvoie null pour tout RDV : la
         page affiche « — » et le message, JAMAIS les montants déclarés aux
         cartes du close à la place. Fiches illisibles → verdict calculé sans
         la fiche (comme un RDV sans fiche), `_erreur` dit combien. */
  var CLOSE_REV_LOT = 30;   // fiches lues en parallèle par lot
  function loadCloseRevenue(bookings) {
    var FC = window.FunnelCore;
    function indisponible(message) {
      var f = function () { return null; };
      f._erreur = message;
      return f;
    }
    if (!FC || typeof FC.revClient !== 'function') {
      return Promise.resolve(indisponible('montants indisponibles : funnel-core.js n’est pas chargé sur cette page'));
    }
    var _db = db();
    var voulues = {};
    (bookings || []).forEach(function (b) { if (b && b.outcome === 'close' && b.leadId) voulues[b.leadId] = 1; });
    var ids = Object.keys(voulues);
    var cache = {}, leads = {}, illisibles = 0;
    function lire(id) {
      if (!cache[id]) {
        cache[id] = _db.collection('leads').doc(id).get().then(function (s) {
          if (!s.exists) return null;
          var d = s.data() || {}; d._id = s.id; return d;
        }, function (e) {
          illisibles++;
          console.warn('[AlteoreFlow] fiche illisible (' + id + ') :', e && e.message);
          return null;
        });
      }
      return cache[id];
    }
    /* La fiche VIVANTE derrière un identifiant (motif pickAlive). */
    function vivante(id, sauts) {
      return lire(id).then(function (d) {
        if (!d || d._merged !== true) return d;
        if (!d._mergedInto || sauts >= 3) return null;
        return vivante(String(d._mergedInto), sauts + 1);
      });
    }
    function lots(i) {
      if (i >= ids.length) return Promise.resolve();
      return Promise.all(ids.slice(i, i + CLOSE_REV_LOT).map(function (id) {
        return vivante(id, 0).then(function (d) { if (d) leads[id] = d; });
      })).then(function () { return lots(i + CLOSE_REV_LOT); });
    }
    var pPayments = _db.collection('payments').get().then(function (snap) {
      var out = [];
      snap.forEach(function (doc) { var d = doc.data(); d._id = doc.id; out.push(d); });
      return out;
    });
    return Promise.all([pPayments, lots(0)]).then(function (res) {
      var idx = FC.revIndex(res[0]);
      var memo = {};
      var revOf = function (b) {
        if (!b || b.outcome !== 'close') return null;
        var lead = b.leadId ? (leads[b.leadId] || null) : null;
        /* Client = la fiche gardée quand celle du RDV a été fusionnée. */
        var clientId = lead ? lead._id : (b.leadId || null);
        var pr = b.prospect || {};
        var email = (lead && lead.email) || pr.email || '';
        var emKey = String(email || '').toLowerCase().trim();
        var key = clientId || (emKey ? 'em_' + emKey : 'bk_' + b.id);
        if (memo[key]) return { cancelled: memo[key].cancelled, reason: memo[key].reason, paid: 0, con: 0, pending: 0, hasPay: memo[key].hasPay, declCol: 0, dup: true };
        var pays = FC.revPaymentsFor(idx, clientId, email, (lead && (lead.telephone || lead.phone)) || pr.telephone || pr.phone);
        /* Paiements restés rattachés à l'identifiant de la fiche absorbée. */
        if (b.leadId && clientId !== b.leadId) {
          FC.revPaymentsFor(idx, b.leadId, null, null).forEach(function (p) { if (pays.indexOf(p) < 0) pays.push(p); });
        }
        var rv = FC.revClient(pays, lead, b.closeData || (lead && lead.closedData) || null);
        memo[key] = rv;
        return rv;
      };
      revOf._erreur = illisibles
        ? illisibles + ' fiche' + (illisibles > 1 ? 's' : '') + ' illisible' + (illisibles > 1 ? 's' : '') + ' : verdict calculé sans la fiche (client stoppé non détecté)'
        : null;
      return revOf;
    }).catch(function (e) {
      console.warn('[AlteoreFlow] revenue:', e && e.message);
      return indisponible('module Paiements illisible : ' + messageErreur(e));
    });
  }

  function fmtDuration(sec) {
    sec = Math.round(Number(sec) || 0);
    if (sec <= 0) return '0min';
    var h = Math.floor(sec / 3600), min = Math.round((sec % 3600) / 60);
    if (h <= 0) return min + 'min';
    return h + 'h' + (min > 0 ? pad2(min) : '');
  }

  /* ═══ Export ═══════════════════════════════════════════════════════════ */
  startBusinessConfig();

  window.AlteoreFlow = {
    OUTCOMES: OUTCOMES,
    OUTCOME_ORDER: OUTCOME_ORDER,
    OFFRES: OFFRES,
    PAIEMENTS: PAIEMENTS,
    COMM_RULES: COMM_RULES,
    PIF_BONUS: PIF_BONUS,
    SET_ACTIONS: SET_ACTIONS,
    ANSWERED_MIN_SEC: ANSWERED_MIN_SEC,
    STATUS_TO_STAGE: STATUS_TO_STAGE,

    me: me,
    memberBySlug: memberBySlug,
    memberByFirebaseUid: memberByFirebaseUid,
    salesMembers: salesMembers,
    isSalesMember: isSalesMember,
    departedSetter: departedSetter,
    isDeparted: isDeparted,
    departedSlugs: departedSlugs,
    isSetterRole: isSetterRole,
    isCloserRole: isCloserRole,
    roleLabel: roleLabel,
    memberContract: memberContract,
    contractFixe: contractFixe,
    memberStartDate: memberStartDate,
    memberEndDate: memberEndDate,
    isBeforeStart: isBeforeStart,
    patchTeamMember: patchTeamMember,
    /* Ancien export, gardé pour compatibilité : c'est désormais LA liste
       commune StatsCore.PARTIS_HISTORIQUES (même objet, lecture seule). */
    DEPARTED: (typeof window !== 'undefined' && window.StatsCore && window.StatsCore.PARTIS_HISTORIQUES) || null,
    dayKey: dayKey,
    monthKey: monthKey,
    frDate: frDate,
    frDateTime: frDateTime,
    fmtDuration: fmtDuration,

    classifyBooking: classifyBooking,
    isSB: isSB,
    isPresent: isPresent,
    isPitched: isPitched,
    etatRdv: etatRdv,
    libelleRdv: libelleRdv,
    isAnswered: isAnswered,

    recordLeadAction: recordLeadAction,
    recordAssignment: recordAssignment,
    applyLeadStatus: applyLeadStatus,
    addLeadTimeline: addLeadTimeline,
    setOutcome: setOutcome,
    clearOutcome: clearOutcome,
    rescheduleCandidates: rescheduleCandidates,
    linkReschedule: linkReschedule,
    cancellationBlock: cancellationBlock,
    cancellationInfo: cancellationInfo,
    cancellationLabel: cancellationLabel,
    roleLabelAny: roleLabelAny,
    WIZARD_PRICING: WIZARD_PRICING,
    WIZARD_PRICING_BP_V2: WIZARD_PRICING_BP_V2,
    wizardPricing: wizardPricing,
    businessConfig: businessConfig,
    businessV2Active: businessV2Active,
    offreCode: offreCode,
    resolveClosingActors: resolveClosingActors,
    applyFicheClose: applyFicheClose,
    createCommissionDeals: createCommissionDeals,
    loadCommissionsConfig: loadCommissionsConfig,
    calcClosingComm: calcClosingComm,
    calcClosingBonus: calcClosingBonus,
    calcSettingComm: calcSettingComm,

    saveDayOverride: saveDayOverride,
    loadOverrides: loadOverrides,
    loadTypeMap: loadTypeMap,
    loadActions: loadActions,
    loadCallsForMember: loadCallsForMember,
    loadBookingsRange: loadBookingsRange,
    loadPersonsMap: loadPersonsMap,
    loadCloseRevenue: loadCloseRevenue
  };
})();
