# Espace élève : « Mes séances » — plan

> Exécution : dans la session (superpowers:executing-plans).

**Goal:** l'élève du nouveau parcours voit toutes ses séances, avec coach, compte rendu, vidéo et devoirs.
**Architecture:** l'Academy garde ses séances (compte rendu, devoirs) et y ajoute ce que Team répond à
l'ouverture (vidéo, coach, statut, séances jamais envoyées). Team muet → la page marche sans les vidéos.
**Tech Stack:** Vercel Functions CommonJS (Team), Next.js 15 (Academy), harnais `node tests/parcours/run.mjs`.
**Spec:** docs/superpowers/specs/2026-12-22-espace-eleve-design.md

## Global Constraints
- Aucune écriture, aucune copie. L'adresse vient de la session.
- Jamais les notes du coach, ni la synthèse d'une séance que le coach n'a pas envoyée à l'Academy.
- Interrupteur `espace_seances` de `config/parcours.flags`, éteint par défaut.

## Review Focus
- Team en panne ou lent → séances de l'Academy affichées, sans vidéo, avec un mot d'explication.
- Séance connue des deux côtés → une seule ligne.
- E-mail changé → `emailsPrecedents` transmis.
- Deux fiches coaching → rien pris dans Team.
- Lien vidéo refusé par Google Drive → l'élève sait à qui le demander.

### Task 1 : route Team
`api/academy-espace.js`, `scripts/test-academy-espace.js`. Produit `{ id, numero, annee, date, coach, statut, lienReplay }`.
- [ ] Tests, route, commit.
### Task 2 : fusion et route Academy
`src/lib/ep/espace.js` : `fusionnerSeances(academy, team) → seances[]` (les plus récentes d'abord),
`pageOuverte(flags, nom, ctx) → bool`. `GET /api/espace/seances?client=` (admin seul pour un autre élève).
- [ ] Tests du harnais, route, commit.
### Task 3 : page et menu
`src/app/parcours/seances/page.js` ; `Cadre` reçoit `espace`, `/api/ep/etat` le renvoie.
- [ ] Page, menu, harnais, construction Next.js, commit.
### Task 4 : ouverture
- [ ] Version de test, puis accord d'Adrien : route Team en production, page Academy en production éteinte,
      deux ou trois élèves, tous.
