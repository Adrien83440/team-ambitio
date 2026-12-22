# Espace élève : contrôle à blanc — plan

> Exécution : dans la session, tâche par tâche (superpowers:executing-plans).

**Goal:** compter les élèves reliés sans ambiguïté à leurs paiements et factures, sans rien écrire.
**Architecture:** l'Academy sort ses comptes sous forme d'empreintes ; Team les rapproche avec une règle pure,
qui servira ensuite à la vraie page ; seuls des totaux sortent.
**Tech Stack:** Vercel Functions (Team, CommonJS), Next.js 15 (Academy), Firestore Admin SDK, node:test.
**Spec:** docs/superpowers/specs/2026-12-22-espace-eleve-design.md

## Global Constraints
- Aucune écriture. Aucun nom, e-mail, téléphone ni identifiant de document en sortie.
- Routes temporaires : clé `ESPACE_AUDIT_KEY` en en-tête, posée dans Vercel pour la seule branche
  `espace-eleve` en preview ; absente ou fausse → 404. Jamais fusionnées sur `main`.

## Review Focus
- Deux élèves sur la même fiche de facturation → douteux pour les deux.
- E-mail changé dans l'Academy → relié par l'ancienne adresse.
- Contrat réservé aux admins → ne relie jamais.
- Fiche partagée par deux signataires, paiement sans contrat noté → douteux.
- Client EI sans paiement → « ei », pas « introuvable ».

### Task 1 : règle de rapprochement
**Files:** Create `api/_espaceEleve.js` ; Test `scripts/test-espace-eleve.js`
**Produces:** `indexer(tables) → index`, `rapprocher(emails, index) → { etat, raisons, contrats, paiements,
customers, fiches, factures }`, `croiser(resultats)` (douteux si une fiche ou un client GoCardless est partagé).
États : `relie`, `relie_email`, `ei`, `sans_finance`, `douteux`, `introuvable`.
- [ ] Tests des cinq cas ci-dessus + chemin nominal ; les voir échouer ; écrire la règle ; les voir passer ; commit.

### Task 2 : routes temporaires
**Files:** Create `api/espace-audit.js` (Team, POST `{ eleves: [{ h, v, acces, off }] }` → totaux) ;
Create `src/app/api/espace-audit/route.js` (Academy, GET → `{ eleves }`).
**Consumes:** Task 1. Empreinte commune : HMAC-SHA256(clé, e-mail en minuscules), hexadécimal.
- [ ] Même empreinte des deux côtés (test) ; vérifier l'absence d'écriture ; commit.

### Task 3 : passage
- [ ] Pousser les branches, poser la clé, attendre les previews, vérifier 404 sans clé, lancer, lire les totaux.
- [ ] Retirer la clé une fois les totaux validés.
