---
title: Références des ventes fournisseur
type: feature
ticket: ''
created: '2026-12-21'
status: built
baseline_revision: '5a158fd1541d1f4796f3799732b9a45c09ab8978'
route: oneshot
route_source: auto
risk: low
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

**Problem.** La demande de remboursement affiche un inventaire limité aux références sans correspondance SAV.

**Approach.** Remplacer cette rubrique par « Références des ventes fournisseur », une liste repliable des références distinctes de FACTURE_GROUPE, dans l’ordre du fichier, avec leur désignation disponible. Après import manuel ou automatique, les références appariées et non appariées sont consultables au même endroit. La rubrique est masquée si le fichier ne contient aucune référence. L’arbitrage et la génération utilisent leurs données actuelles.

</intent-contract>

## Implementation Notes

Route oneshot. La vue `SupplierClaimView.vue` reçoit déjà les lignes du classeur via `parseResult`. Modifier la rubrique dans cette vue et adapter les vérifications existantes dans `SupplierClaimView.arbitrage.spec.ts`.

La rubrique se déplie à la demande. Elle utilise le code produit comme référence et affiche la désignation française du fichier, avec la désignation espagnole en secours. Les tests de la vue vérifient le compteur, les doublons, les références appariées et non appariées, et le fichier de ventes vide.

## Plan Change Log

## Review Triage Log

### 2026-12-21 — Review pass

- verdicts: 1 finding — high 0, medium 1, low 0, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` Le rapprochement pouvait cacher la liste malgré un import réussi. La rubrique se trouve désormais dans le résultat de l’import et un test vérifie sa présence si le rapprochement renvoie une erreur.

## Verification

- Exécuter les suites SupplierClaimView et la compilation Vite.
- Ouvrir la recette locale de demande fournisseur dans le navigateur intégré. Déplier la rubrique et vérifier le compteur, les références affichées et la disparition de l’ancien intitulé.

## Auto Run Result

- La demande fournisseur affiche toutes les références distinctes de FACTURE_GROUPE dans une rubrique repliable, dès le résultat de l’import.
- [SupplierClaimView.vue](../../client/src/features/back-office/views/SupplierClaimView.vue) affiche la liste. [Les tests de la vue](../../client/src/features/back-office/views/SupplierClaimView.arbitrage.spec.ts) vérifient son contenu et sa disponibilité.
- Revue rapide. Un correctif de sévérité moyenne, aucun report ni rejet. Nouvelle revue non recommandée.
- Les 126 tests ciblés passent et la compilation Vite réussit. Le navigateur intégré a affiché les deux références du classeur fictif après dépliage. L’ancien intitulé est absent.
- Vérification sur classeur fictif. Changement local.
