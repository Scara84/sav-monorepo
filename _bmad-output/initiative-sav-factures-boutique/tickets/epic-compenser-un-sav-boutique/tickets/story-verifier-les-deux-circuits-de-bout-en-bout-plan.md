---
title: Vérifier les deux circuits de bout en bout
type: feature
ticket: 4
created: '2026-12-03'
status: built
baseline_revision: '38a9173779e9c26a8c9c7a36bed52d1ff64bf4a9'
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
deferred:
  - summary: >-
      Réouverture d’un dossier clos en cas d’échec bancaire tardif.
    evidence: >-
      Le suivi peut constater l’échec après clôture, tandis que les nouvelles émissions sont réservées aux dossiers éligibles. La réouverture du dossier administratif nécessite une règle métier.
    severity: medium
---

<intent-contract>

## Intent

Prouver que deux modes concurrents ne versent qu’une compensation. Rapprocher le résultat du fournisseur et celui du dossier. Conserver une recette locale reproductible et distinguer les observations Stripe simulées des contrôles externes.

## Boundaries & Constraints

Dossiers jetables, notifications locales, aucun envoi ou déploiement. Utiliser uniquement le navigateur intégré pour les essais web. La sandbox Stripe autorisée et la version déployée font l’objet d’une vérification distincte dès accès ou accord.

## I/O & Edge-Case Matrix

| Situation | Résultat observable |
|---|---|
| Code émis, réponse perdue ou double clic | Même code côté boutique et SAV |
| Remboursement refusé ou en attente | Montant, état et éventuelle référence réconciliés |
| Code et remboursement sur le même dossier en même temps | Un seul prestataire émet, un seul règlement dans le dossier |
| Remboursement créé, réponse coupée | Une référence retrouvée sur la charge et dans le dossier |
| Commande groupée | Avoir comptable numéroté sur le circuit historique |

</intent-contract>

## Code Map

Les handlers publics de client/api/_lib/shop-compensation/ orchestrent les RPC de réservation. Les suites de client/supabase/tests/rpc/ initialisent un PostgreSQL jetable et des dossiers synthétiques. Le test natif integrations/prestashop/tests/native_cart.py exerce les règles du panier. Partir de ces éléments pour un test d’intégration entre les deux handlers et le véritable registre SQL avec fournisseurs de test déterministes.

## Tasks & Acceptance

- Ajouter dans client/tests/integration/ une recette des deux handlers sur la même base PostgreSQL isolée, sans secrets de projet. Prévoir une commande reproductible et le nettoyage automatique.
- Sur un dossier réservé par un mode, quand le second mode est demandé concurremment, alors une seule émission existe chez les prestataires et la référence correspond à celle du dossier.
- Sur des dossiers distincts, quand la réponse est perdue après émission du code ou du remboursement, alors le rejeu retrouve l’unique effet externe.
- Sur un dossier avec refus, quand l’opérateur consulte le dossier, alors le montant et l’état correspondent à l’issue du fournisseur.
- Sur un dossier groupé, quand le gestionnaire confirme l’avoir, alors il voit un numéro comptable. Sur un panier invité, quand le code est saisi, alors le total baisse du montant prévu.

## Verification

Lancer la nouvelle recette d’intégration sur une base neuve, la suite SQL concurrente, le contrôle Vue/TypeScript et les tests ciblés. Recouper avec les preuves du navigateur pour les dossiers distincts et les tests natifs PrestaShop. Stripe sandbox et version déployée restent des contrôles ouverts tant que leurs prérequis manquent.

## Implementation Notes

## Plan Change Log

La vérification du suivi a révélé qu’un retour bancaire tardif peut faire évoluer un remboursement déjà annoncé réussi. Ajouter une actualisation explicite en lecture seule sur la référence Stripe connue, et un test de régression. Un rejeu ordinaire conserve le résultat enregistré. Le rapprochement ne peut créer aucun remboursement. [États du remboursement chez Stripe](https://docs.stripe.com/refunds#requires-action)


## Review Triage Log

- Blind hunter, moyen. Aligner les actions de modification, clôture et annulation sur la protection SQL lorsqu’une intervention Stripe est requise.
- Blind hunter et edge-case hunter, moyen pour chacun. Le rejeu par montant d’un remboursement en attente emprunte désormais le rapprochement de la référence connue, ce qui évite de tenter une observation de création périmée.
- Blind hunter et contrôle de couverture, moyen pour chacun. La CI appelle la recette des handlers sur PostgreSQL jetable avec les dépendances du client déjà installées.
- Contrôle de couverture, moyen. Tester le GET de détail avec le seul relais Stripe pour confirmer la disponibilité du bouton de suivi.
- Edge-case hunter, moyen, différé. Un échec bancaire tardif peut être enregistré sur un dossier clos. Le remplacement de la compensation sur un dossier déjà clos dépend du circuit de réouverture et des règles métier de clôture. Les opérations d’émission restent réservées aux dossiers éligibles.
- Alignement d’intention. Les deux vérifications externes restent ouvertes et sont identifiées ci-dessous.


## Observations de recette locale

| Dossier ou surface jetable | Action | Résultat observé |
|---|---|---|
| Code de 7,50 € | Confirmer sur la fiche et saisir le code dans un panier invité de 24 € | Total de 16,50 € dans le navigateur intégré |
| Autre dossier, code de 8,75 € | Couper la réponse après la création PrestaShop, puis reprendre la réservation | Une seule règle créée et un seul code dans la fiche. Panier de 24 € ramené à 15,25 € |
| Remboursement simulé de 3,50 € | Confirmer puis actualiser le suivi | En attente puis confirmé, même référence re_SavTest1 |
| Remboursement simulé de 4 € | Faire échouer le remboursement chez le simulateur | Échec avec référence re_SavTest2 dans la fiche et dans le registre |
| Autre dossier, 5,15 € | Couper la réponse après création puis reprendre | Montant réservé, puis confirmé avec la référence re_SavTest3. Une seule création côté simulateur |
| Remboursement de 25 € sur paiement de 24 € | Confirmer dans la fiche | Compensation refusée, aucune référence et aucun POST de création |
| Commande groupée de 9 € | Confirmer l’émission dans le dialogue de la fiche | Avoir local AV-2026-00001 émis, préparation du PDF annoncée. Aucun transfert vers Pennylane ou OneDrive |

Le registre PostgreSQL a été relu indépendamment des écrans et rapproché du compteur de créations du simulateur. La boîte d’envoi de ce banc contenait zéro message envoyé. Le dossier historique est préservé.

Sur PrestaShop 8.2.8 avec données fictives, une commande de 4 € sur un code de 19,90 € génère un reliquat de 15,90 € avec la même échéance. Une nouvelle session invitée peut le dépenser avec l’adresse du bénéficiaire. Un achat sous une autre adresse est refusé. Un panier réparti en plusieurs colis est refusé pour préserver le reliquat. Les sept étapes natives ont aussi réussi avec les classes Cart, CartRule, OrderInvoice, PaymentModule et la surcharge Order de l’archive locale de la boutique. Une huitième vérification a observé un seul changement d’état après deux appels à la surcharge et à son service de verrouillage. Le thème, l’ensemble des modules et les données de l’installation de l’utilisateur ne faisaient pas partie de cette recette.

### Contrôles encore ouverts

- Observer un remboursement sur un paiement de sandbox Stripe via le relais autorisé et rapprocher sa référence de la fiche SAV. La recette HTTP actuelle simule Stripe.
- Vérifier les accès, les montants, le panier, les références et le circuit groupé sur la version déployée après autorisation. L’émission de l’avoir comptable dans cette recette locale a été observée jusqu’à son numéro. La génération externe du PDF relève du contrôle déployé.

Le bouton « Actualiser le remboursement » d’un dossier déjà confirmé a aussi été vérifié dans le navigateur intégré avec une réponse de test. L’état est devenu « Intervention requise » avec la même référence re_RetourFictif. Le banc n’acceptait que l’identifiant du remboursement à relire.

Le statut de compensation est distinct de la clôture administrative du dossier. Pour les dossiers boutique en cours, le circuit historique de validation exige encore un PDF d’avoir. L’epic couvre le règlement et sa consultation, et la règle de clôture administrative boutique reste à définir.

## Auto Run Result

La recette intégrée branche les deux handlers SAV sur un registre PostgreSQL neuf et deux fournisseurs simulés. Le lanceur, la configuration de test et les scénarios résident dans client/tests/integration/shop-compensation/. La préparation SQL est partagée avec les essais concurrents dans client/supabase/tests/rpc/. La CI dispose de la même commande de reproduction. La migration de rapprochement, le client Stripe et la fiche permettent de relire une référence connue après confirmation et protègent le dossier contre une observation obsolète.

Vérification finale sur la branche locale du 3 décembre 2026.

- Contrôle Vue/TypeScript et 459 tests ciblés sur 33 suites réussis.
- Commande d’intégration réussie avec 8 scénarios transversaux et 62 tests unitaires associés (déjà inclus dans le périmètre ciblé). Les quatre contrôles SQL de l’avoir comptable réussissent.
- Trois suites SQL et 18 scénarios à deux connexions PostgreSQL réussis, dont conflit entre deux rapprochements, réponse de création tardive et nouvelle tentative après refus.
- Revue complète réalisée. Les corrections de couverture, des gardes de la fiche et de la reprise par montant ont été vérifiées. La réouverture administrative d’un dossier clos demeure différée. Le lancement sur GitHub, le contrôle dans la sandbox Stripe et la recette déployée n’ont pas été effectués.
