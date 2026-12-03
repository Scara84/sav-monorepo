---
title: Retrouver les produits dans le formulaire commun
type: feature
ticket: 2
created: '2026-12-03'
status: built
baseline_revision: '1433c104274587e87f4252031a08c1391ad0d249'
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

Intégrer la recherche PrestaShop au formulaire et au point de recherche existants. La preuve 1.1 établit un numéro numérique avec six chiffres imprimés et deux préfixes selon la langue du PDF. La même facture peut porter les deux préfixes. Continuer à transmettre la sélection à la soumission.

## Boundaries & Constraints

Garder les clés côté serveur et PrestaShop en GET. Préserver les données Pennylane attendues. Chaque échec fonctionnel doit masquer la présence de la facture et de ses lignes. Essais locaux, sans connexion ni notification externe.

## I/O & Edge-Case Matrix

| Entrée | Résultat |
|---|---|
| F-AAAA suivi d’un tiret et de 1 à 8 chiffres | Pennylane seul, contrat de succès préservé |
| #FA ou #IN et six chiffres | PrestaShop seul, lignes et quantités de la facture |
| Commande à deux factures | Seules les lignes de la facture demandée, double contrôle commande/facture |
| Numéro inconnu ou mauvaise adresse | Même refus public sans données |
| Format invalide | Aucune source appelée |
| Panne de la source choisie | Échec générique, aucune tentative sur l’autre source |

</intent-contract>

## Code Map

- `client/api/invoices.ts` porte la validation, le rate-limit, la recherche et la réponse sans cache. La recherche Pennylane passe déjà par findInvoiceByNumber.
- `client/scripts/prestashop-proof/shop.ts` fournit le parcours démontré par GET. Promouvoir la logique dans `client/api/_lib/clients/prestashop.ts`, conserver la protection locale du banc et mutualiser les formats dans `client/shared/`.
- `client/src/features/sav/views/Home.vue` valide la saisie et navigate vers InvoiceDetails. Le composant de soumission existant utilise invoice_number et line_items. Ne pas mettre les identifiants client boutique dans les champs Pennylane.
- `client/tests/unit/api/invoices/lookup.spec.ts`, `client/src/features/sav/views/__tests__/Home.spec.js`, `client/scripts/prestashop-proof/shop.test.ts` couvrent les couches.

## Tasks & Acceptance

- [x] Adapter les fichiers ci-dessus pour router, normaliser les lignes et transmettre la source avec la référence au parcours de sélection. Mutualiser la protection de confidentialité des refus. Documenter les deux variables serveur, l’origine HTTPS (HTTP uniquement en test local) et les quatre droits GET.
- [x] Tester chacune des lignes de la matrice, l’absence d’appel intermédiaire à Pennylane, les deux rendus et la correspondance facture et commande. Tester la requête sur une commande avec deux factures.
- Étant donné les deux rendus d’une facture, quand le client cherche chacun avec sa bonne adresse, alors il voit les mêmes articles et quantités et peut en sélectionner un.
- Étant donné une commande à plusieurs factures, quand il cherche une facture, alors aucun produit de l’autre ne figure dans sa sélection.
- Étant donné des références Pennylane, boutique et invalides, quand le formulaire cherche chacune, alors seule la source appropriée est appelée, ou aucune pour une référence invalide.
- Étant donné un numéro inconnu ou une autre adresse, quand la recherche se termine, alors le client voit le même refus sans détail.

## Implementation Notes

La route conserve les champs Pennylane et transmet la source dans la facture jusqu’au composant de soumission. Le lecteur boutique vérifie l’adresse du client de la commande avant de lire les lignes filtrées sur la facture et la commande. Le banc de preuve conserve ses restrictions locales et son témoin unique.

## Plan Change Log

## Review Triage Log

### 2026-12-03 — Revue exhaustive

- [medium] [patch] Quatre délais successifs dépassaient la durée Vercel. Partager une échéance.
- [medium] [patch] Le diagnostic de clé Pennylane révoquée utilisé par le runbook avait disparu. Rétablir les catégories techniques.
- [medium] [patch] Les refus fonctionnels ne produisaient plus de journal. Consigner le motif sans données en clair.
- [medium] [patch] La validation de capture effaçait la source. Accepter le discriminant aux valeurs contrôlées.
- [false] [reject] L’écran « Non payée » pour la boutique avait déjà été corrigé dans InvoiceDetails et son test avant la fin de l’implémentation.
- [medium] [patch] Données de facture dans la nouvelle URL boutique. Transmettre dans l’état de navigation et garder la lecture des anciens liens.
- [low] [patch] Le tableau vide natif devait être testé depuis le transport.
- [medium] [patch] Une panne entre facture et vérification d’adresse pouvait trahir la présence du numéro. Garder la réponse neutre pendant cette vérification.
- [medium] [patch] Source effacée par la validation, même constat du lecteur précédent.
- [medium] [patch] Motifs techniques perdus, même constat du lecteur précédent.
- [low] [patch] Collection native vide à tester à travers le point de recherche.
- [low] [patch] Couvrir no-store lors du refus 429.
- [low] [patch] Couvrir la configuration de production par le point d’entrée réel.
- [medium] [patch] Pennylane passait de 500 à 503 sur erreur interne. Rétablir le contrat historique hors refus fonctionnels.
- [false] [reject] La preuve navigateur complète manquait au diff seul. Le pilote a observé #FA000735, #IN000735 et F-2026-735 sur la route normale. Les rendus boutique montrent deux avocats et une papaye, Pennylane simulé affiche les poires. Numéro inconnu et mauvaise adresse donnent le même refus ; le format invalide donne une aide sans article.

## Verification

Depuis client lancer Vitest sur les suites du lecteur boutique, de lookup, du formulaire, du composant et du composable useApiClient. Vérifier la compilation. Le pilote de l’epic effectue l’essai sur les routes normales dans @Browser avec PrestaShop local et Pennylane simulé ; aucun accès distant. La persistance et la recette gestionnaire suivent en 1.3.

Vérification locale du développement le 3 décembre 2026 : 8 suites et 110 tests réussis, contrôle TypeScript et compilation Vite réussis. La vérification navigateur relève du pilote de l’epic.

## Auto Run Result

Recherche commune livrée dans le formulaire, le lecteur boutique, la route invoices et la transmission à la capture. Les tests et le README couvrent les nouvelles conventions. Revue thorough à quatre lectures, corrections appliquées aux délais, aux erreurs, aux journaux, à la validation de la source et au transfert des données hors URL. Aucun point reporté. Après corrections, 9 suites et 147 tests réussis, typecheck et build réussis. L’essai navigateur du point de recherche normal a utilisé le véritable webservice local et un fournisseur Pennylane simulé. Une seconde facture synthétique, 999735, a été ajoutée à la commande 848 dans le clone. Le formulaire ne montrait que son unique article de quantité quatre. La facture 735 conservait ses deux articles d’origine. Après revue, l’URL affichée était /invoice-details sans donnée de facturation. La séparation des identités et la lecture des dossiers restent l’objet de la story 1.3.
