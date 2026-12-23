# Payer par carte une échéance refusée — plan de construction

**But :** un élève règle par carte, depuis son espace Academy, une échéance GoCardless refusée (+ 40 €) ; elle n'est
plus jamais prélevée et les suivantes ne bougent pas. Livré ÉTEINT.

**Conception (fait foi) :** https://claude.ai/artifact/SE3KSp4QReFk5emz4efWbE (validée le 23/12/2026).
**Exécution :** dans une seule session, tests d'abord.

## Contraintes
- `_config/paiement_carte` : `actif` faux, `modeTest` vrai, `frais` 40, `echeancesValidees` {}. Interrupteur Academy
  distinct (`paiement_carte`), éteint par défaut.
- Le navigateur n'envoie qu'un identifiant opaque : jamais un montant, jamais un identifiant GoCardless.
- Seul le Qonto dont le titulaire est AMBITIO CORP et l'IBAN celui de `_config/qonto` est accepté.
- Frais hors facture et hors Collecté. Aucun remboursement automatique. Facture numérotée jamais réécrite.
- Aucune écriture si `finances()` est seulement lue.

## Lots
1. **Règles** `api/_paiementCarte.js` (pures) : `idDe`, `config`, `adapter(gc, o)`, `eligibilite`, `unSeul`,
   `resteAPlanifier`. Branchées dans `api/_espaceFinances.js` (`lignesCarte`). Test `scripts/test-paiement-carte.js`.
2. **Qonto** `api/_qontoLiens.js` : jetons chiffrés, `verifierTitulaire`, `creer`, `paiements`, `desactiver`,
   `signatureValide` (vecteur de la documentation) ; `api/qonto-oauth.js`, `api/qonto-webhook.js`.
3. **Actions** `api/_paiementCarteActions.js` : `ouvrir`, `verifier`, `confirmer`, `suites`, `filtrerEvenements`,
   `passage` ; `api/_factureReglee.js` (extrait d'`invoice-mark-paid`) ; `api/paiement-carte-cron.js`.
4. **Garde-fous** dans `gocardless-webhook`, `invoice-rejets`, `gocardless-status`, `gocardless-lookup`,
   `payments.html`, `admin-facturation.html`.
5. **Admin** `api/paiement-carte-admin.js` + `admin-paiement-carte.html` : réglages, connexion Qonto, liste des refus
   existants (lecture seule, validation ligne par ligne), retrait des frais.
6. **Academy** : interrupteur, route `/api/espace/finances/payer`, bouton et états dans `VuePaiements`.

## Cas à éprouver
Double clic · confirmation reçue deux fois · montant falsifié · dossier d'un autre · coach / admin · nouvel essai lancé
pendant puis après le paiement · abandon · carte refusée · facture brouillon / numérotée / absente · mandat annulé ·
premier refus avec Academy fermée · mauvais titulaire Qonto · annulation GoCardless refusée · frais retirés pendant
qu'un lien est ouvert · deux liens payés · resynchro GoCardless après paiement.

## Seconde livraison, avant l'ouverture à tous
E-mail à l'élève ; nouvelle autorisation signée depuis l'espace avec plan préparé (ici : alerte + reste calculé).
