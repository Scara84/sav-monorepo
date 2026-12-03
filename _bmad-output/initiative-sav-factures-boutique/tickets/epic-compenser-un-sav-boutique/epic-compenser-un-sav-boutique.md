---
type: epic
title: Compenser un SAV boutique
parent: initiative-sav-factures-boutique
covers: [R5, R6, R7, R8]
sources: [_bmad-output/initiative-sav-factures-boutique/initiative-sav-factures-boutique.md]
companions: []
after: []
refined: true
risk: high
---

# Compenser un SAV boutique

## Description

Après arbitrage d’un dossier boutique, le gestionnaire suit le règlement prévu pour son origine. Sur le dossier témoin SAV-2026-00020 le bouton « Émettre l’avoir » était disponible après calcul de la ligne. La story 2.1 protège ce point avant la mise en service.

## Outcome

Le client utilise sa réduction au prochain achat ou retrouve son remboursement sur le paiement initial. Le gestionnaire peut expliquer le montant et l’état depuis le dossier.

## Requirements

- R1 (parent R5) Le gestionnaire dispose des actions adaptées à l’origine du dossier. Pour une facture boutique, le serveur interdit l’émission de l’avoir comptable du SAV commun. Les commandes groupées conservent leur circuit.
- R2 (parent R6) Le client peut appliquer sur sa prochaine commande boutique un code correspondant au montant retenu. Reprendre une émission retrouve le même code.
- R3 (parent R7) Le remboursement boutique est rattaché au paiement Stripe d’origine et respecte son solde remboursable. Son état est consultable après une interruption ou une nouvelle tentative.
- R4 (parent R8) Le dossier conserve le mode, le montant et l’état de la compensation. Deux actions concurrentes ou une reprise ne peuvent compenser deux fois le même montant.

## Constraints

Les essais utilisent la boutique isolée et Stripe en mode test. Le lecteur de factures conserve ses droits de lecture. Prévoir des droits distincts pour créer un code. Les opérations réelles et le déploiement nécessitent une autorisation distincte.

## Done when

- Le parcours boutique et le parcours groupé sont vérifiés après intégration, y compris les refus côté serveur.
- Sur la boutique de test, le panier applique la réduction prévue. En mode test Stripe, le paiement d’origine porte le remboursement prévu.
- Le gestionnaire peut rapprocher le dossier, le montant et la référence externe après succès, refus ou interruption. Les reprises et les actions concurrentes conservent une compensation unique.
- Après accord de mise en service, vérifier les contrôles de routage et de suivi sur la version déployée.

## Boundaries

L’epic 1 fournit l’origine, la facture et les lignes du dossier. Cette dépendance porte sur la livraison locale de 1.3. La clôture en production de l’epic 1 attend le contrôle de 2.1. Le grand livre et les obligations comptables éventuelles restent à instruire séparément du mécanisme de compensation client.

## References

- Initiative et exigences R5 à R8 dans `../../initiative-sav-factures-boutique.md`.
- Accord d’Antho dans `../../sources/compensation-boutique.md`.

## Notes

- Decision: 2026-12-03 — Premier parcours témoin en 2.1, du dossier boutique affiché au refus d’émission par le serveur. Premier code consommable en panier en 2.2.
- Decision: 2026-12-03 — Conserver les quatre stories approuvées. Les corrections relevées en revue appartiennent à leur story ; aucun chantier de refonte distinct au découpage.

- Decision: 2026-12-03 — Antho approuve les quatre stories dans cet ordre. La story 2.1 utilise le résultat local de 1.3 et précède la mise en service du parcours boutique.
- Open question: Qui décide entre réduction et remboursement, et qui peut confirmer ce choix ? À trancher avant d’activer les actions.
- Open question: Quelle durée de validité et quelles conditions d’utilisation pour le code ? À préciser en 2.2.
- Open question: Dans quels cas et pour quel montant autoriser un remboursement partiel ? À préciser en 2.3.
