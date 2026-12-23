# Espace élève France — conception

Approuvée par Adrien le 22/12/2026 (topo + cinq décisions + « Oui, lance »).

## But
L'élève retrouve dans l'Academy, avec son compte actuel, ses séances, ses factures, ses prélèvements et
son contrat. Lecture seule. Team reste la seule source. Lecture de l'agent, à corriger au besoin : éviter
que les clients réclament ces documents.

## Approches
1. **Team répond à chaque ouverture de page (retenue)** : une seule vérité ; dépend de la disponibilité de Team.
2. Copier les données dans l'Academy : plus rapide, mais deux vérités et des écarts sur de l'argent.
3. Un espace élève dans Team : un second compte pour l'élève.

## Décisions d'Adrien
- Prélèvements non aboutis affichés, ton neutre et contact.
- Finances visibles par l'élève et les admins ; jamais les coachs.
- Contrat signé en PDF, sauf `audience: 'admin'`.
- Élèves de l'ancien espace vidéo inclus, avec la même page de factures et paiements.
- Pas de transcriptions.

## Pages
- **Mes séances** : toutes, avec date, coach, compte rendu, vidéo, devoirs. Le lien vidéo est lu dans Team
  (`visioUrl`) : aucune séance n'est renvoyée. Ouvre d'abord aux élèves du nouveau parcours.
- **Mes factures et paiements** : total, payé, reste, prochaine date ; Prévu / En cours / Payé / Non abouti ;
  factures validées avec PDF ; « facture en préparation » pour un prélèvement payé sans facture validée.
- **Mon dossier** : identité, société, SIRET, adresse, programme, dates, coach, contrat, « Demander une
  correction ». Remplace « Mon profil ».

## Règles
- L'e-mail vient de la session, jamais de la requête. L'Academy transmet aussi `emailsPrecedents`.
- Rapprochement : contrat signé → paiement (`contractRequestId`, sinon `leadId`) → client GoCardless →
  fiche de facturation → factures. En cas de doute : aucun montant, message neutre, équipe prévenue.
- Clients EI : la page dit que leurs factures sortent d'un autre outil.
- Routes Team : clé du pont, liste fermée de champs, ni coordonnées bancaires ni notes internes, aucune
  écriture. `api/gocardless-status.js` n'est pas ouvert aux élèves (il écrit).
- Anciens abonnements : échéances lues en direct chez GoCardless.
- Chaque PDF : appartenance revérifiée au téléchargement.
- Un interrupteur par page, éteint par défaut ; deux ou trois élèves d'abord.

## Choix de l'agent (à corriger au besoin)
- Contact d'un prélèvement non abouti : coaching@adrienemily.com.
- Un rattachement obtenu par le seul e-mail, sans contrat, est compté à part : la décision de l'afficher
  se prend après le contrôle à blanc.

## Hors périmètre
Transcriptions, paiement en ligne, modification des données de facturation par l'élève, copie en base.

## Ordre
Contrôle à blanc → Mes séances → Mes factures et paiements → Mon dossier → notes du coach partagées.
Un plan par livraison.

## Après le contrôle à blanc (22/12/2026)
- 110 élèves actifs : 15 reliés par contrat, 45 par la seule adresse e-mail, 5 douteux, 1 EI, 44 sans rien.
- Décision d'Adrien : **les élèves reliés par la seule adresse e-mail voient aussi leurs finances** ;
  un cas contradictoire reste masqué. Le nom ne relie jamais un élève : il sert seulement à repérer des
  cas à vérifier par une personne.
- Second passage, sur les 44 élèves actifs sans rien : 37 n'ont aucun nom correspondant en facturation,
  39 ont un contrat de 2024 ou 2025. 7 sont à vérifier à la main (même nom qu'une fiche ou un paiement).
- La règle rattache 200 des 228 factures émises ; 21 portent le nom d'un élève non relié ou douteux.
- 21 élèves reliés par e-mail ont un paiement encaissé et aucune facture émise (dont 5 avec brouillon).
- Routes `espace-audit` retirées, clé `ESPACE_AUDIT_KEY` neutralisée (code dans l'historique de la branche).

## Livraison « factures, paiements et contrat » : décisions d'Adrien (22/12/2026, « tes recos »)
- Montants **TTC** : le montant réellement prélevé (sans TVA pour un client exonéré).
- Client EI ou cas contradictoire : **la rubrique n'apparaît pas** (remplace la phrase d'explication et le
  message neutre prévus plus haut). Le contrat signé, lui, reste visible : c'est la signature de l'élève.
- Prélèvement payé sans facture émise : « Facture en préparation » pendant **45 jours**, puis plus rien.
- Nouveau parcours d'abord ; l'ancien espace vidéo dans une livraison suivante.
- Un prélèvement non abouti n'apparaît plus s'il est rattrapé par un prélèvement ponctuel (montant à 1 % près) ou
  repris dans un nouvel abonnement / échéancier créé après lui, l'ancien ayant été arrêté (contrôle du 23/12/2026).
- Choix de l'agent : un
  prélèvement remboursé compte pour son montant net ; pas de relevé de compte ; ni échéancier ni facture
  si une adresse trouvée dans ces finances appartient à un autre compte Academy.
