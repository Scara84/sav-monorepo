---
type: initiative
title: Déclarer un SAV depuis une facture boutique
sources: [_bmad-output/initiative-sav-factures-boutique/sources/cadrage.md]
companions: []
after: []
risk: medium
---

# Déclarer un SAV depuis une facture boutique

## Description

Les acheteurs de la boutique et des commandes groupées utilisent le formulaire SAV existant. L’app choisit la source de facturation.

## Outcome

Un acheteur sélectionne un produit facturé et le gestionnaire retrouve sa demande dans l’app.

## Requirements

- R1 (cadrage) Un même formulaire accepte les références des deux circuits. À la recherche, seule la source correspondant au format est interrogée.
- R2 (cadrage) Les produits sont affichés uniquement si la facture et l’adresse du client correspondent. Une erreur de correspondance ne révèle ni la facture ni ses produits.
- R3 (cadrage) Chaque ligne proposée correspond à la facture saisie, avec ses produits et quantités facturés, y compris si la commande comporte plusieurs factures.
- R4 (cadrage) Le client soumet sa sélection et le gestionnaire retrouve le dossier et sa facture dans le SAV commun. Les identifiants boutique et Pennylane restent distincts, même pour une adresse partagée entre circuits.

## Constraints

Le parcours Pennylane existant reste opérationnel. L’accès à PrestaShop se fait côté serveur en lecture seule.

## Done when

- Une facture de chaque circuit permet de sélectionner un produit puis de retrouver le dossier correspondant dans le back-office.
- Avec une adresse différente ou une référence inconnue, aucun détail de facture n’est affiché.
- Pour une commande à plusieurs factures, les produits d’une autre facture sont exclus.
- Un acheteur présent dans les deux circuits obtient un dossier correctement rattaché, sans confondre les identifiants clients.

## Boundaries

L’epic validé couvre la recherche, la sélection et la création du dossier. L’import de messagerie, le remboursement boutique et l’émission automatique d’un avoir relèvent de décisions distinctes.

- PrestaShop et Pennylane fournissent les données de facturation. L’epic 1 porte leur intégration dans le formulaire et le dossier SAV.

## References

- Cadrage et éléments vérifiés — _bmad-output/initiative-sav-factures-boutique/sources/cadrage.md

## Notes

- Assumption: L’API native en lecture seule suffit. Une facture locale comparée à sa réponse API doit le confirmer.
- Open question: Les numéros imprimés et les droits API de la boutique en service correspondent-ils à la copie locale ? À vérifier avant mise en service.
- Decision: 2026-12-03 — Antho valide un epic unique et les trois étapes proposées. Le formulaire, la capture et le back-office existent déjà. La preuve locale ouvre le développement.
