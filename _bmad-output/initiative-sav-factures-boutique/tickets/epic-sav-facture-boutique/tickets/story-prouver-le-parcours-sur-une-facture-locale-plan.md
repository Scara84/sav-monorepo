---
title: Prouver le parcours sur une facture locale
type: feature
ticket: 1
created: '2026-12-03'
status: built
baseline_revision: '4fc04c76d54462097e0cbae1f83670a7c8539b86'
route: full
route_source: pinned
risk: medium
review: thorough
review_source: pinned
lenses_ran: [blind-hunter, edge-case-hunter, verification-gap, intent-alignment]
review_loop_iteration: 0
followup_review_recommended: false
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

Comparer une facture imprimée par la boutique locale aux lectures du webservice et suivre un de ses articles depuis le formulaire jusqu’au dossier isolé. Ce témoin détermine le format à généraliser en 1.2.

## Boundaries & Constraints

Accès serveur avec un compte technique local limité à GET. Aucune donnée personnelle, clé ou PDF dans Git. Capturer les notifications localement. Les raccordements de recette restent isolés de la version déployée. Utiliser uniquement le navigateur intégré pour les essais web.

## I/O & Edge-Case Matrix

| Situation | Résultat |
|---|---|
| Référence et e-mail du témoin | Lignes et quantités identiques à la facture imprimée |
| Même référence et autre adresse | Refus sans information sur la facture |

</intent-contract>

## Code Map

- `client/src/features/sav/views/Home.vue` contrôle la saisie avant la requête.
- `client/api/invoices.ts` héberge le point de recherche. Utiliser les champs minimums de order_invoices, orders, customers et order_details côté serveur.
- `client/src/features/sav/components/WebhookItemsList.vue` construit la sélection et la soumet à la capture. Aucun identifiant boutique dans customer.id.
- `client/api/webhooks/capture.ts` fournit le contrat de création du dossier. Prévoir stockage et notifications de test locaux.
- Copie installée de PrestaShop sous /Users/antho/SItes/presta-local, données du projet prestasho_local. Générer le PDF avec le moteur natif sur une copie isolée.

## Tasks & Acceptance

- [x] `client/scripts/prestashop-proof/` et tests associés — brancher le témoin sur le formulaire et le flux de sélection existants dans un banc local. Typage des données et refus sans article en cas d’adresse différente.
- [x] Consigner dans ce plan la comparaison indépendante PDF/API, les références de lignes et quantités, la persistance du dossier et les observations dans le navigateur.
- Étant donné la facture locale, quand le serveur lit le webservice, alors le numéro affiché, les libellés et les quantités concordent avec le PDF.
- Étant donné cette référence et l’adresse du client, quand il choisit un article dans le formulaire et soumet sa demande, alors le dossier isolé contient cet article, la référence et la quantité demandée.
- Étant donné une autre adresse, quand la recherche est répétée dans le formulaire, alors aucun produit ni détail de facture ne s’affiche.

## Implementation Notes

Le banc charge le formulaire, la sélection et la confirmation existants sur la boucle locale. Il accepte une seule référence témoin, configurée au lancement. Le serveur lit le webservice en GET, vérifie l’adresse de la commande avant la lecture des articles et filtre les détails par facture et commande. Le modèle transmis à la sélection contient le code produit et l’ID de ligne, sans ID client boutique.

La capture valide le schéma utilisé par le SAV. Le reçu, le contenu du dossier et une notification simulée sont écrits ensemble dans un fichier privé du répertoire temporaire indiqué au lancement. Le jeton de soumission et le lien de partage sont simulés localement. Le serveur de recette n’est pas une route de déploiement.

Pour rejouer depuis `client/`, fournir `PRESTASHOP_API_URL`, `PRESTASHOP_API_KEY`, `PRESTASHOP_PROOF_INVOICE` et la langue du PDF (`PRESTASHOP_PROOF_PDF_LANGUAGE`, français par défaut, valeurs `fr` ou `en`), puis lancer `./node_modules/.bin/tsx scripts/prestashop-proof/server.ts`. L’accueil est servi sur `http://127.0.0.1:5187`.

## Plan Change Log

## Review Triage Log

### 2026-12-03 — Revue exhaustive

14 constats individuels, dont quatre signalements du même défaut de contrôle de code ou de persistance. Décisions par lecteur :

- [medium] [patch] Code produit accepté même différent de celui de la ligne.
- [low] [patch] Décodage UTF-8 séparé des fragments.
- [low] [patch] JSON invalide signalé comme une panne boutique.
- [low] [patch] Association témoin/langue incohérente acceptée au démarrage.
- [low] [patch] Aide de saisie inadaptée au témoin.
- [medium] [patch] Manque de vérification automatique du reçu et de sa persistance.
- [medium] [patch] Comparaison du code manquante, même défaut de capture.
- [low] [patch] Caractères multioctets décodés par fragment, même défaut de lecture.
- [low] [patch] JSON illisible classé 502, même défaut de réponse.
- [low] [reject] Jetons abandonnés conservés pendant la session du banc temporaire, faible impact pour le parcours local à un témoin.
- [medium] [patch] Ajouter une vérification automatique du mode témoin du formulaire.
- [medium] [patch] Vérifier le fichier du dossier après confirmation, même lacune de test.
- [medium] [patch] Vérifier le code à la capture, même défaut que les deux premiers lecteurs.
- [medium] [patch] Référence témoin livrée dans le navigateur. Accepter le format en mode recette et garder le témoin uniquement côté serveur.

L’auditeur confirme la distinction entre la preuve PDF/API, les observations navigateur et la capture simulée. La persistance réelle dans le SAV commun relève de 1.3.

## Verification

Exécuter les tests du banc, du formulaire, de lookup et du composant de soumission avec Vitest depuis client. Contrôler dans @Browser les deux recherches et la demande créée. Distinguer les réponses de la boutique, les services simulés et les observations navigateur.


### Comparaison PDF et webservice du clone

Le moteur PDF natif a imprimé la facture 741 de la commande 848. Le numéro brut de `order_invoices` est 735. Les deux rendus de cette même facture portent **#FA000735** en français et **#IN000735** en anglais. La langue choisie au rendu détermine le préfixe et les six chiffres représentent le numéro de facture. Les préfixes du banc reprennent les réglages vérifiés sur le clone. Les deux lectures du banc avec leur langue de rendu ont produit ces numéros. Le rendu anglais provient de la même commande française.

| Ligne API | Code sur le PDF et dans l’API | Libellé identique | Qté PDF | Qté API |
|---|---|---|---:|---:|
| 1606 | 3001-2K | AVOCAT BACON (CN) 2KG | 2 | 2 |
| 1605 | 6554-5K | PAPAYE SWEET SENSE BIO (5KG) | 1 | 1 |

Le serveur a retrouvé les deux articles avec l’adresse synthétique de la copie. Avec une autre adresse, il a renvoyé un résultat vide. Les tests vérifient que cette branche s’arrête avant la lecture des articles. Le PDF natif, les secrets et les enregistrements privés restent hors du dépôt.

### Parcours observé dans le navigateur intégré

1. Avec une autre adresse et la référence du témoin, le formulaire a affiché « Référence facture incorrecte. ». Aucun article ni détail de facture n’était visible.
2. Avec l’adresse du témoin, la sélection montrait une papaye et deux avocats. La déclaration d’une pièce manquante sur la ligne avocat a abouti à la confirmation **SAV-LOCAL-1**.
3. Relecture du fichier privé après confirmation : facture `#FA000735`, ligne `1606`, code `3001-2K`, libellé `AVOCAT BACON (CN) 2KG`, quantité facturée 2, quantité réclamée 1, unité `piece`, motif `manquant`. Une notification locale `sav.received` était consignée. Le champ client contenait uniquement l’adresse synthétique.

Les six suites Vitest ciblées du banc, du formulaire, du lookup historique et du composant de soumission ont réussi (56 tests). Le contrôle TypeScript strict des trois fichiers du banc a réussi. Le banc dépend de la copie temporaire et de sa clé GET pour les essais réels.

## Auto Run Result

Banc isolé et lecture boutique dans client/scripts/prestashop-proof, validation de saisie dans Home.vue, couverture du formulaire dans Home.spec.js. Les corrections listées en revue ont été appliquées et vérifiées. Aucun report de correction. Le seul constat rejeté porte sur la durée de conservation des jetons du banc temporaire. Après correction, 8 suites et 80 tests passent. Rejeu du parcours dans @Browser, refus générique et dossier SAV-LOCAL-1 confirmé. Le numéro témoin reste côté serveur. Les trois contrôles signalés en revue (code produit, écriture du dossier et distinction des refus) sont couverts. Aucune incertitude supplémentaire identifiée pour ce banc à un témoin. La capture commune et le back-office restent à vérifier en 1.3.
