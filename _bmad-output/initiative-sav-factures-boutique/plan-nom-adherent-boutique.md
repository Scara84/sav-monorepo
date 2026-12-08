---
title: Rétablir le nom de l’adhérent boutique
type: bugfix
ticket: ''
created: '2026-12-08'
status: built
baseline_revision: '0f55b09e7f5dd43f52ce11e5cd8c5c45f24db431'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

Afficher dans le suivi SAV le prénom et le nom vérifiés du client boutique. Couvrir les nouveaux dossiers et les adhérents boutique déjà enregistrés comme « (Inconnu) », dont le dossier ouvert par l’opérateur. La liste lit la fiche adhérent partagée.

## Boundaries & Constraints

Garder la recherche publique limitée aux champs actuels. Utiliser uniquement la facture correspondant à l’adresse et la source de facturation du membre. Préserver les noms connus et le traitement des autres circuits. Aucune opération en production. Tests sur données fictives uniquement, aucune lecture de secrets réels, partagés ou incertains, y compris via le chargement automatique de fichiers d’environnement.

## I/O & Edge-Case Matrix

| Situation | Résultat |
|---|---|
| Nouveau SAV boutique, nom disponible | La capture enregistre l’identité vérifiée, même si le navigateur en transmet une autre. |
| Ancien membre inconnu, ouverture d’un de ses dossiers boutique | La fiche opérateur reçoit le nom et la fiche adhérent est corrigée pour la liste au prochain chargement. |
| Boutique indisponible ou identité non vérifiée à l’ouverture | Le dossier reste consultable et la fiche adhérent est préservée. |
| Nom déjà renseigné ou dossier Pennylane | Aucune réparation de ce nom. |

</intent-contract>

## Code Map

- `client/api/_lib/clients/prestashop.ts` sélectionne les colonnes du webservice selon le schéma Zod. La recherche publique renvoie directement sa projection. Limiter les champs d’identité au chemin interne.
- `client/api/_lib/sav/verify-capture-invoice.ts` reconstruit actuellement un client avec le seul e-mail avant la RPC. Celle-ci accepte firstName et lastName. Sur conflit elle conserve les noms existants, y compris le marqueur inconnu. Couvrir aussi la nouvelle capture d’un client déjà inconnu.
- `client/api/_lib/sav/detail-handler.ts` a déjà un bloc boutique après contrôle opérateur. Utiliser une réparation conditionnelle et persistante, protégée contre les écritures concurrentes, limitée à l’identité boutique correspondante.
- `client/api/_lib/sav/list-handler.ts` lit les noms de members. Aucun appel distant par ligne de liste.
- Adapter les tests existants du lecteur, du webhook et du détail, ajouter un test ciblé si nécessaire.

## Tasks & Acceptance

- [x] Adapter le lecteur et la capture ci-dessus pour persister le nom boutique vérifié.
- [x] Réparer les anciens membres lors de l’ouverture, protéger les noms connus et tester les situations de la matrice.
- Quand le client soumet un SAV, le gestionnaire retrouve son nom à partir de la capture. Quand il ouvre un ancien dossier, la liste rechargée bénéficie de la correction persistée.

## Implementation Notes

La route complète couvre plusieurs composants serveur et leurs tests, dont la concurrence lors de la réparation.

## Plan Change Log

## Review Triage Log

### 8 décembre 2026 — Revue rapide

Une observation de concurrence, de gravité moyenne, corrigée. Si seul le prénom change pendant la vérification, une seconde écriture conditionnelle complète le nom sans écraser ce prénom. Le test dédié passe. Aucun point reporté ou rejeté.

## Verification

Depuis client, lancer Vitest ciblé sur tests/unit/api/invoices/lookup.spec.ts, tests/unit/api/webhooks/capture.spec.ts, tests/unit/api/sav/detail.spec.ts et tout test de régression ajouté. Exécuter avec configuration de test isolée des secrets et sans service réel.

## Auto Run Result

Le lecteur PrestaShop demande les noms lors des lectures internes. La vérification de capture les transmet à la base. La migration de capture complète atomiquement les anciens membres lors d’une nouvelle déclaration. Le détail opérateur répare le membre inconnu dès l’ouverture du dossier. Les trois suites Vitest de la section Vérification et le test SQL de source couvrent ces parcours.

69 tests Vitest réussis. Les deux suites SQL de capture passent après application de la migration sur PostgreSQL jetable. Sur une boutique simulée reliée au serveur SAV et à une base de recette, le navigateur intégré affiche « (Inconnu) », puis « Camille Recette » à l’ouverture et au retour dans la liste. Une correction de gravité moyenne en revue, aucune autre passe recommandée. Mise en production et contrôle du dossier réel en attente.
