---
title: Orienter la compensation selon la facture
type: feature
ticket: 1
created: '2026-12-03'
status: built
baseline_revision: '001039361d1692980cf16b54ca0c48b1fde0a6af'
route: full
route_source: pinned
risk: high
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

Router les actions de règlement selon l’origine enregistrée dans le dossier. Prévenir toute numérotation comptable pour la boutique.

## Boundaries & Constraints

Respecter les règles AGENTS.md du projet et de confidentialité fournies par Antho. Aucun accès aux secrets réels, partagés ou incertains, même par script ou en mémoire. Utiliser uniquement des doubles ou des instances isolées avec données fictives et identifiants créés pour cet essai. Vérifications web exclusivement via @Browser. Aucune action externe, publication ou déploiement. Utiliser des dossiers jetables, préserver SAV-2026-00020. Les deux modes boutique restent indisponibles en 2.1.

## I/O & Edge-Case Matrix

| Dossier | Action | Résultat |
|---|---|---|
| Boutique | Émission directe | Refus avant numéro ou effets annexes |
| Boutique | Ouvrir la fiche | Deux modes indiqués comme indisponibles |
| Groupé arbitré | Émission | Numéro selon le circuit existant |

</intent-contract>

## Code Map

- `client/api/_lib/credit-notes/emit-handler.ts` charge le SAV puis appelle issue_credit_number.
- `client/supabase/migrations/20260519120000_security_w13_actor_guc_reset_7_rpcs.sql` définit le chemin de numérotation.
- `client/src/features/back-office/views/SavDetailView.vue` affiche l’action et sa confirmation.

## Tasks & Acceptance

- [x] Dans le handler et la fonction de numérotation, vérifier la source persistée avant toute émission.
- [x] Adapter la fiche et ses indications au circuit.
- [x] Étendre les tests du handler, de la fiche et de la numérotation.

- Étant donné un SAV boutique arbitré, quand le gestionnaire demande un avoir directement au serveur, alors il reçoit un refus et aucun numéro n’est consommé.
- Étant donné ce même circuit, quand le gestionnaire ouvre la fiche, alors il voit le code et le remboursement indisponibles et aucune commande d’émission comptable.
- Étant donné une commande groupée éligible, quand le gestionnaire confirme l’émission, alors le serveur attribue le numéro et le dossier retrouve son avoir.

## Implementation Notes

## Plan Change Log

## Review Triage Log

## Verification

Tests ciblés emit.spec.ts, SavDetailView et issue_credit_number sur base isolée. Vérification des deux fiches via le navigateur intégré.

## Auto Run Result

Protection au niveau de la fiche, du handler HTTP et de la fonction SQL, avant la mise à jour du compteur. Les tests exercent les trois types de bon, le refus même avec un avoir existant et la poursuite du circuit groupé. Les dossiers historiques sans origine gardent leur fonctionnement.

### Revue approfondie

- Historique avec PDF (blind et edge) — préservé dans la fiche et testé avec une ligne arbitrée.
- Refus après ouverture (blind et edge) — fermeture, relecture du dossier et message de refus.
- Aperçu masqué (blind) — rétabli sous « Aperçu de la compensation ».
- Confirmation initialement fermée (blind) — test de refus dans une confirmation ouverte.
- Couverture de la validation historique (verification-gap) — test avec et sans avoir.
- Projection de la source (verification-gap) — double sensible aux colonnes réellement demandées et refus prioritaire vérifié.
- Présentation des modes (intent-alignment) — indications textuelles tant que les deux modes sont indisponibles, conformément au périmètre de la story.

### Vérification locale

165 tests ciblés réussis au dernier passage (11 suites), contrôle TypeScript réussi. Les deux suites SQL de numérotation passent sur PostgreSQL 15.15 jetable après migrations. Le navigateur intégré a affiché les deux modes indisponibles, l’aperçu boutique et la confirmation de l’avoir groupé sur deux dossiers fictifs, avec API simulée. La production reste à contrôler après autorisation.
