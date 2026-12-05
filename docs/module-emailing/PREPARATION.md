# Module e-mailing Team — remplacement d'ActiveCampaign (préparation)

> Statut au 05/12/2026 : **préparation seulement, rien n'est construit.** Ce document garde les
> décisions prises avec Adrien et tout ce qu'il faut pour démarrer le chantier dans une prochaine
> session sans refaire l'analyse.

## Objectif

Un module dans Team qui reprend ce que l'on utilise sur ActiveCampaign (contacts, tags, listes,
champs, segments, automatisations avec objectifs, éditeur d'e-mails glisser-déposer, newsletter,
rapports), avec la même logique et une ergonomie proche, pour **résilier ActiveCampaign**.
Livré complet : les automatisations actives d'AC reconstruites à l'identique, les contacts
importés, puis activé par Adrien. Les contacts sont replacés à leur position exacte au moment de
l'activation.

## Décisions validées par Adrien

| # | Décision | Date |
|---|---|---|
| 1 | Envoi par **Amazon SES, région Paris (`eu-west-3`)**, choisie dès la création (identités, DKIM, quota, liste de suppression sont par région : ne jamais changer ensuite) | 05/12/2026 |
| 2 | Expéditeurs : **contact@adrienemily.com** (newsletter + automatisations marketing), **coaching@adrienemily.com** (onboardings, rappels coaching). **strategie@** reste sur Gmail pour les e-mails sales un à un. Pas de sous-domaine visible ; un sous-domaine technique (`mail.adrienemily.com`) sert seulement de MAIL FROM pour les rebonds (alignement SPF) | 05/12/2026 |
| 3 | **Autorisation d'écrire dans de nouvelles collections `mk_*` uniquement**, pour l'import (aucune donnée existante modifiée, aucun envoi) | 05/12/2026 |
| 4 | Travail en autonomie sur branche + préversion Vercel, module éteint par défaut ; Adrien voit le module fini, puis autorise la mise en production et l'activation | 05/12/2026 |

## Recommandations adoptées d'office (règle 7 du CLAUDE.md), à rappeler au démarrage

- Éditeur glisser-déposer : **GrapesJS + MJML** chargés sans build (dépendance à confirmer au démarrage).
- Périmètre : ce qui est réellement utilisé dans les automatisations actives. Non repris : suivi du
  site, envoi à l'heure prédite, deals (Team les a), formulaires AC (aucun), génération IA.
- E-mails existants : HTML importé tel quel (rendu identique), puis refait dans l'éditeur au fil
  de l'eau, en priorité la newsletter et les tunnels Elite / Business.
- Séquences déjà dans Team (`_parcoursSuite`, Relances, SMS NRP) : inchangées pendant ce chantier.
- Bascule automatisation par automatisation (petits volumes d'abord, newsletter en dernier = montée
  en charge naturelle), AC gardé un mois en lecture seule après la dernière bascule.
- Contacts : collection dédiée reliée à la fiche lead (`leadId`) quand elle existe.
- Rendu ergonomique proche d'AC (flux vertical, « + » entre les blocs), pas une copie au pixel.

## Inventaire ActiveCampaign (lu le 05/12/2026, lecture seule)

- **7 996 contacts** ; **50 tags** ; **0 formulaire AC** (tout entre par Team, Make, les tunnels).
- **7 listes** : [PROSPECTS] 4 269 actifs / 5 648, Prospects Elite 645, [CLIENTS] 53, CLIENTS ELITE 10,
  Ancien Clients 9, [NURTURING] 0 actif, Campagnes 0 actif.
- **33 automatisations**, dont environ 17 actives (statut 1). Principales : Newsletter 2k26 (id 29),
  [LW] Webinaire evergreen dimanche (9) et mercredi (16), Leads tunnel VSL Business (26) / Elite (32),
  Leads post-optin VSL Elite (35), Leads tunnel Skool (30), RDV Coaching 1:1 (7) et Elite (33),
  rappels coaching GR (15, 25), OnBoarding Business (4), On Boarding Elite (31), BP 2K (24),
  Start Phénix (11), Infos client BP12 (34), Ebook-8Clés (8), réponse « QuestionRespond » (18).
  Les 43 à 49 (« ✅ Frein … après RDV ») sont éteintes : séquences reprises par Team le 24/11/2026.
- Déclencheurs utilisés : ajout de tag, inscription à une liste, réponse à un e-mail, aucun (entrée manuelle / API).

## Ce que l'API donne (vérifié via le connecteur ActiveCampaign de la session)

- `list_automation_blocks` : structure complète bloc par bloc (`start`, `sub`, `update` champ,
  `wait` durée, `send` → `campaignid`, `addtag`, `goal` avec `segmentid` / `position` / `unmet`,
  `layer` = action d'app tierce). Arbre via `parent` + `ordernum`.
- `get_campaign_message_source` (`structured: 1`, `messageId: 0`) : **objet + HTML final** de chaque
  e-mail. Le HTML vient de l'éditeur Stripo intégré à AC.
- Les liens du HTML sont réécrits en liens de suivi AC (`…emlnk9.com/lt.php`) : retrouver les URL
  d'origine par `get_campaign_links` avant import. Retirer aussi le pixel AC, le pied
  « Envoyé à / Se désabonner » d'AC (remplacé par celui du module) et la variable d'adresse postale.
- `list_contact_automations` (`seriesid`, `status: 1`, `lastblock`, `adddate`) : position de chaque
  contact → replacement au bon bloc avec l'attente restante.
- Segments des objectifs : `get_segment` (à lire pendant l'audit).
- **Non exposé** : le texte des SMS Twilio (bloc `layer`, seul le titre remonte) → lecture dans le
  navigateur d'Adrien (Chrome, Mac relié à la session) le moment venu.

## Reprise intégrale des données des contacts (demande d'Adrien, 05/12/2026)

**Tout ce qu'AC sait d'un contact doit se retrouver dans Team.** Rien n'est perdu à la résiliation.

À reprendre pour chacun des 7 996 contacts (actifs, désinscrits, rebonds compris) :

| Donnée | Source API v3 | Remarque |
|---|---|---|
| Fiche : e-mail, prénom, nom, téléphone, organisation, dates de création / mise à jour, statut, score, compteur d'envois, dernières ouverture / clic, rebonds | `contacts` | Téléphone au format AC (`33XXXXXXXXX`) → E.164 `+33XXXXXXXXX` (champ `telephone`, règle du projet) |
| 33 champs personnalisés (valeurs) | `fieldValues` | Surtout webinaire / coaching (jour, date, heure, liens live et replay, Meet, WhatsApp, fuseau, `LEAD_VSL_ELITE_20`…). Plusieurs ont une **valeur par défaut** (liens WhatsApp, Meet, booking) utilisée par les variables `%PERSTAG%` des e-mails : le module doit gérer ces variables et leurs valeurs par défaut |
| Tags, avec date d'ajout | `contactTags` | |
| Listes : statut (actif / désinscrit / rebond / non confirmé), dates d'abonnement et de désinscription, raison | `contactLists` | **Les désinscriptions sont la donnée la plus sensible** : elles deviennent la liste de suppression du module (obligation légale, jamais réécrite) |
| Automatisations : entrées, sorties, position actuelle, date d'entrée, objectifs atteints | `contactAutomations`, `contactGoals` | Sert au replacement à l'activation |
| Historique e-mails : envoyés, ouverts, cliqués (lien), rebonds | `activities` / `trackingLogs` / `bounceLogs` | Gros volume → sous-collection par contact (limite 1 Mo par document) |
| Notes, deals, scores, géolocalisation, événements suivis, conversions | `notes`, `deals`, `scoreValues`, `geoIps`, `trackedEvents`… | Repris s'ils existent. Le champ `ip` des contacts vaut souvent 127.0.0.1 (sans valeur) |

**Méthode :**
- Script côté serveur (route Vercel avec la clé `ACTIVECAMPAIGN_API_KEY` déjà posée), **jamais via le
  connecteur de la session** : environ 8 000 contacts × une dizaine d'appels ≈ 60 000 à 80 000
  requêtes ; AC limite à environ 5 requêtes / s → plusieurs heures, découpées en passages reprenables
  (curseur), relançables sans doublon. Les données personnelles ne passent pas par la conversation :
  l'agent ne voit que des comptes.
- Rangement : `mk_contacts/{acId}` (fiche + champs + tags + listes + statut), sous-collection
  d'historique, et **copie brute** de tout ce qu'AC renvoie (`mk_ac_archive`) pour ne rien perdre de ce
  qui n'est pas encore mappé.
- Rapprochement avec `leads` par e-mail puis téléphone E.164 (`leadId` posé sur le contact, motif
  `pickAlive` : jamais un lead `_merged`). **Aucune écriture sur `leads`** pendant l'import.
- Un premier import complet pendant la construction, puis un **import des changements** juste avant
  l'activation (nouveaux contacts, tags, désinscriptions, positions).
- Contrôle : comptes par liste, tag, statut et automatisation comparés à AC, affichés dans le module.
- Rien n'est supprimé, ni chez AC ni dans Team. Couvert par l'autorisation `mk_*` (décision 3).

## Délivrabilité — points à tenir

- Gmail Workspace : environ 2 000 envois / jour / boîte et envoi de masse interdit → jamais de
  newsletter par l'API Gmail.
- Enregistrements DNS (une fois, valeurs données par SES) : 3 CNAME DKIM sur `adrienemily.com`,
  MX + TXT SPF sur `mail.adrienemily.com` (MAIL FROM), DMARC au moins `p=none` s'il n'existe pas.
  Ne pas toucher au MX ni au SPF principal de Google.
- **À vérifier** : AC signe-t-il aujourd'hui en DKIM avec `adrienemily.com` ou avec son propre
  domaine ? (le DNS n'était pas lisible depuis la session : `dns.google` refusé par le proxy).
- Règles Gmail / Yahoo : désinscription en un clic (`List-Unsubscribe` + `List-Unsubscribe-Post`),
  signature alignée, taux de plainte < 0,3 %, rebonds et plaintes vers la liste de suppression
  (notifications SES → route Vercel).
- Envoyer seulement aux contacts actifs (statut AC 1).

## Localisation

SES Paris garde file d'envoi, journaux et suppression en France. La remise finale se fait toujours
au serveur du destinataire (Gmail, Orange, Outlook…), comme avec tout service. Team n'a pas de
région fixée (`vercel.json`, `firebase.json`) → fonctions aux régions par défaut (États-Unis) ;
emplacement Firestore non vérifié. Déplacer Team en Europe = chantier séparé, non recommandé ici.

## À faire par Adrien avant le démarrage (environ 15 min, guidé)

1. Créer un compte AWS (carte bancaire), choisir la région **Europe (Paris) eu-west-3**.
2. SES → « Create identity » → domaine `adrienemily.com`, Easy DKIM 2048, MAIL FROM `mail.adrienemily.com`.
3. Demander l'accès production (sortie du bac à sable) : usage = e-mails marketing et
   transactionnels à des prospects / clients B2B inscrits, désinscription en un clic, gestion des
   rebonds et plaintes. Réponse en général sous 24 à 48 h.
4. Créer un utilisateur IAM limité à SES (envoi + lecture des statistiques) et poser ses clés en
   variables Vercel (noms prévus : `AWS_SES_ACCESS_KEY_ID`, `AWS_SES_SECRET_ACCESS_KEY`,
   `AWS_SES_REGION=eu-west-3`). SES signe en SigV4 : la clé ne peut pas passer par l'injection
   de jeton du proxy de session, elle vit dans Vercel.
5. Ajouter les enregistrements DNS fournis par SES.

## Plan de construction (quand on attaque)

0. Audit complet en lecture : automatisations actives bloc par bloc, segments, e-mails + liens
   d'origine, tags, listes, champs, positions des contacts, et tout ce qui alimente AC (grep du code
   Team : `api/_activeCampaign.js`, `_parcoursRdv.js`, `_parcoursSuite.js`… ; scénarios Make).
   Sortie : carte de migration dans ce dossier. **Lancer dès ce moment l'import intégral des contacts
   (section « Reprise intégrale »)**, qui tourne en tâche de fond pendant la construction.
1. Envoi SES (signature SigV4 sans dépendance, notifications rebonds / plaintes, désinscription en
   un clic) + contacts / tags / listes / champs / segments + éditeur d'e-mails.
2. Moteur d'automatisation (cron, idempotence, multi-entrée, objectifs, conditions, attentes)
   + constructeur visuel.
3. Campagnes / newsletter (programmation, lissage) + rapports.
4. Import des automatisations actives à l'identique, double fonctionnement, synchro finale des
   positions, bascule automatisation par automatisation, remplacement des appels Team → AC.

Estimation : 6 à 8 semaines calendaires, environ 20 à 30 sessions. Opus pour conception, moteur
et constructeur ; Sonnet pour les parties mécaniques (conversion, import).

## Questions encore ouvertes

1. Qui héberge le DNS d'`adrienemily.com` ?
2. Forfait Claude d'Adrien (cadence des sessions) et date de renouvellement d'ActiveCampaign.
3. Confirmation de la dépendance GrapesJS + MJML (chargée par CDN, sans build).
