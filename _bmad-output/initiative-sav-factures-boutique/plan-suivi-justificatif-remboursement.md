---
title: Suivi du justificatif de remboursement boutique
type: feature
ticket: ''
created: '2026-12-13'
status: built
baseline_revision: '5a158fd1541d1f4796f3799732b9a45c09ab8978'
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

**Problem** La compensation Stripe de la fiche SAV indique seulement un statut, sans document ni heure.
**Approach** Reproduire le suivi du bon boutique pour le justificatif de remboursement, y compris les anciens envois documentés.

## Boundaries & Constraints

**Always** Lecture seule réservée au gestionnaire, heure de Paris, régénération depuis les données de l’envoi correspondant au dossier et à sa compensation confirmée. Maintenir les règles de clôture et le suivi des bons.
**Never** Aucun renvoi, opération Stripe, changement de données, déploiement ou exposition du contenu du journal dans le JSON.

## I/O & Edge-Case Matrix

| Situation | Entrée | Résultat | Repli |
|---|---|---|---|
| Envoyé | données complètes | lien PDF et date | sans date, statut seul |
| En attente, échec, annulation | journal | état réel | aucun faux succès |
| Journal absent ou inaccessible | aucun relevé fiable | préserver le statut connu | aucun lien sans document |
| Données invalides, anonymisées ou étrangères | GET | aucun PDF | erreur contrôlée |

</intent-contract>

## Code Map

Sous client, api/_lib/shop-compensation/voucher-pdf-handler.ts et tests/unit/api/shop-compensation/voucher-pdf.spec.ts illustrent les droits et le routage. api/_lib/cron-runners/retry-emails.ts valide refundSnapshot et appelle renderShopRefundPdf. api/_lib/sav/detail-handler.ts lit get_shop_compensation_detail et email_outbox. manualDelivery pilote aussi la clôture.

## Tasks & Acceptance

**Execution**
- [x] Extraire le schéma commun de client/api/_lib/cron-runners/retry-emails.ts dans client/api/_lib/shop-compensation/refund-document.ts et contrôler les correspondances avant génération.
- [x] Dans client/api/_lib/sav/detail-handler.ts et client/src/features/back-office/composables/useSavDetail.ts exposer disponibilité, statut et date uniquement.
- [x] Ajouter client/api/_lib/shop-compensation/refund-pdf-handler.ts avec accès GET opérateur privé via client/api/sav.ts et client/vercel.json.
- [x] Adapter client/src/features/back-office/views/SavDetailView.vue pour afficher lien et suivi dans l’encart sans doublon.
- [x] Couvrir la matrice dans client/tests/unit/api/shop-compensation/refund-pdf.spec.ts, client/tests/unit/api/sav/detail.spec.ts et client/tests/unit/features/back-office/SavDetailView.workflow.spec.ts.

**Acceptance Criteria**
- Given un gestionnaire consultant un SAV remboursé avec journal complet, When il ouvre la fiche puis le lien, Then il voit l’heure de Paris, le PDF du dossier avec montant et référence, sans nouvel envoi.
- Given des données manquantes ou incohérentes, When la fiche est ouverte, Then elle reste consultable sans proposer de justificatif invalide.
- Given une personne sans droit, When elle ouvre le lien direct, Then elle ne reçoit aucun PDF.

## Implementation Notes

Parcours complet retenu pour la route protégée et les tests sur plusieurs couches, plus de 100 lignes estimées.

## Plan Change Log

## Review Triage Log

### 2026-12-13 — Review pass
- verdicts: 3 findings — high 0, medium 1, low 2, false 0, maybe-false 0
- findings:
  - [low] [patch] TVA incohérente possible sur données altérées. Vérification du montant arrondi par ligne avant lecture.
  - [medium] [patch] Annulation masquée après retour bancaire. Lecture du suivi même sans confirmation, PDF toujours réservé au remboursement confirmé.
  - [low] [patch] Clôture temporairement bloquée en cas de changement entre lectures. Même statut récent pour le libellé et le bouton.

## Verification

Depuis une copie isolée sans fichiers d’environnement sous client, lancer node_modules/.bin/vitest run tests/unit/api/shop-compensation tests/unit/api/sav/detail.spec.ts tests/unit/features/back-office/SavDetailView.workflow.spec.ts et les tests retry-emails. Tous doivent passer.

## Auto Run Result

Suivi du remboursement disponible dans la fiche SAV.

- refund-document.ts et retry-emails.ts partagent la validation des données de génération.
- refund-pdf-handler.ts, sav.ts et vercel.json assurent la consultation privée.
- detail-handler.ts, useSavDetail.ts et SavDetailView.vue affichent le suivi et le lien.
- refund-fixture.ts, refund-pdf.spec.ts, detail.spec.ts et SavDetailView.workflow.spec.ts couvrent le parcours et les refus.

Trois corrections appliquées (0 haute, 1 moyenne, 2 faibles), aucun report ou rejet. Nouvelle revue non recommandée.
177 tests ciblés réussis, vue-tsc sans erreur. Navigateur intégré sur fiche fictive avec API simulée, heure de Paris 12 h 25 et ouverture du justificatif généré dans un nouvel onglet. Route testée séparément avec moteur simulé. La présence des données historiques sur le service réel reste à vérifier après déploiement.
