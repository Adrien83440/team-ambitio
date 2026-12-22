# Espace élève : factures, paiements et contrat — plan

> Exécution : dans la session (superpowers:executing-plans).

**Goal:** l'élève du nouveau parcours voit ses prélèvements, ses factures et son contrat signé.
**Architecture:** Team rapproche (règle auditée `_espaceEleve.js`), lit GoCardless en direct et répond à
l'Academy ; l'Academy contrôle la session, puis affiche. Aucune copie, aucune écriture.
**Tech Stack:** Vercel Functions CommonJS (Team), Next.js 15 (Academy), node:test, `node tests/parcours/run.mjs`.
**Spec:** docs/superpowers/specs/2026-12-22-espace-eleve-design.md

## Global Constraints
- Lecture seule. L'adresse vient de la session. Élève et administrateurs seulement, jamais les coachs.
- Liste fermée de champs : ni IBAN, ni mandat, ni identifiant GoCardless, ni note interne.
- Interrupteur `espace_finances` de `config/parcours.flags`, éteint par défaut.
- Jamais de rouge ; un échec se dit « Non abouti ».

## Review Focus
- GoCardless muet → factures affichées, l'échéancier dit « pas disponible pour le moment ».
- Team muet → pas de rubrique, le reste du parcours marche.
- Rejet rattrapé → une seule fois dans « Reste à payer ».
- Identifiant de facture d'un autre élève → 404.
- Coach qui ouvre le dossier d'un client → 403, pas de rubrique.

### Task 1 : Team — `api/_espaceFinances.js`, actions de `api/academy-espace.js`
**Test:** `scripts/test-espace-finances.js`
**Produces:** POST `{action:'finances', emails}` → `{ ok, etat, prelevements:[{id,date,montant,statut,facture,
factureEnPreparation}], echeancierIndisponible, factures:[{id,numero,date,montant,pdf}], contrats:[{id,nom,date,pdf}],
autresAdresses:[…] }` (`autresAdresses` : serveur à serveur, jamais renvoyé au navigateur) ;
`{action:'facture_pdf'|'contrat_pdf', emails, id}` → PDF binaire, sinon 404.
Pures : `prelevementsPourEleve(gc, factures, paiements, aujourdhui)`, `facturesPourEleve(factures)`.
- [ ] Tests, échec, code, succès, commit.

### Task 2 : Academy — `/api/espace/finances`, `/api/espace/finances/pdf`, écran, menu des outils
**Test:** `tests/parcours/test.mjs`, `tests/espace-finances/run.mjs` (droits des deux routes, doublures).
- [ ] `peutVoirFinances(ctx, estAdmin)` et `pageOuverte(flags,'finances')` ; routes ; VuePaiements ; VueDossier ; outils.

### Task 3 : preuve
- [ ] Construction Next, écran en données fictives sur ordinateur et téléphone, relecture neuve, go d'Adrien.
