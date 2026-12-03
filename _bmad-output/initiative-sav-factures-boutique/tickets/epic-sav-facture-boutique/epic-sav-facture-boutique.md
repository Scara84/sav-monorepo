---
type: epic
title: Déclarer un SAV depuis une facture boutique
parent: initiative-sav-factures-boutique
covers: [R1, R2, R3, R4]
sources: [_bmad-output/initiative-sav-factures-boutique/initiative-sav-factures-boutique.md]
companions: []
after: []
refined: true
risk: medium
---

# Déclarer un SAV depuis une facture boutique

## Description

Les acheteurs de la boutique et des commandes groupées utilisent le formulaire SAV existant. L’app choisit la source de facturation.

## Outcome

Un acheteur sélectionne un produit facturé et le gestionnaire retrouve sa demande dans l’app.

## Requirements

- R1 (parent R1) Un même formulaire accepte les références des deux circuits. À la recherche, seule la source correspondant au format est interrogée.
- R2 (parent R2) Les produits sont affichés uniquement si la facture et l’adresse du client correspondent. Une erreur de correspondance ne révèle ni la facture ni ses produits.
- R3 (parent R3) Chaque ligne proposée correspond à la facture saisie, avec ses produits et quantités facturés, y compris si la commande comporte plusieurs factures.
- R4 (parent R4) Le client soumet sa sélection et le gestionnaire retrouve le dossier et sa facture dans le SAV commun. Les identifiants boutique et Pennylane restent distincts, même pour une adresse partagée entre circuits.

## Constraints

Le parcours Pennylane existant reste opérationnel. L’accès à PrestaShop se fait côté serveur en lecture seule.

## Done when

- Une facture de chaque circuit permet de sélectionner un produit puis de retrouver le dossier correspondant dans le back-office.
- Avec une adresse différente ou une référence inconnue, aucun détail de facture n’est affiché.
- Pour une commande à plusieurs factures, les produits d’une autre facture sont exclus.
- Un acheteur présent dans les deux circuits obtient un dossier correctement rattaché, sans confondre les identifiants clients.

- Après mise en service autorisée, vérifier le parcours intégré sur la version déployée.

## Boundaries

L’epic validé couvre la recherche, la sélection et la création du dossier. L’import de messagerie, le remboursement boutique et l’émission automatique d’un avoir relèvent de décisions distinctes.

- PrestaShop et Pennylane fournissent les données de facturation. L’epic 1 porte leur intégration dans le formulaire et le dossier SAV.

## References

- Initiative et exigences R1 à R4 — _bmad-output/initiative-sav-factures-boutique/initiative-sav-factures-boutique.md
- Formats et points d’intégration — _bmad-output/initiative-sav-factures-boutique/sources/cadrage.md

## Notes

- Decision: 2026-12-03 — Le premier essai suit une facture locale du formulaire au dossier de test pour vérifier la chaîne. Les deux stories suivantes généralisent la recherche puis le rattachement.
- La mise en service demandera de confirmer les préfixes et les droits en lecture, puis de vérifier le parcours intégré après déploiement autorisé.
- Le risque moyen tient au rapprochement de deux sources de factures et de clients partageant parfois la même adresse.
