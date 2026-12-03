---
title: Émettre et utiliser un code boutique
type: feature
ticket: 2
created: '2026-12-03'
status: built
baseline_revision: '6a3788e637e30cab88b6500232d6a0d61db6875a'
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

Réserver le montant boutique une seule fois avant l’appel au prestataire. La même opération retrouve son identifiant et sa référence après une interruption. Un essai concurrent dans l’autre mode doit échouer.

## Boundaries & Constraints

Antho demande de poursuivre les travaux indépendants pendant les décisions métier. Première tranche autonome de 2.2 = réservation commune et suivi côté serveur. Les droits du décideur, les conditions commerciales du code et les remboursements partiels doivent être décidés par Antho. Cette tranche reste interne, sans action exécutable ni appel réel au prestataire. Conserver les dossiers historiques et les lecteurs existants. Respecter AGENTS.md. Aucun accès aux valeurs d’authentification réelles, partagées ou incertaines, même en mémoire. Utiliser uniquement des fixtures synthétiques et un PostgreSQL jetable créé pour cette tâche. Interdire toute connexion externe ou consultation des environnements ou coffres existants.

## I/O & Edge-Case Matrix

| Situation | Résultat |
|---|---|
| Dossier boutique arbitré, réservation du montant retenu | Le mode, les centimes TTC et un identifiant stable sont conservés |
| Même demande simultanée ou rejouée | Même réservation |
| Mode concurrent, ou même mode avec un montant contradictoire | Refus sans deuxième réservation |
| Réponse perdue après réussite | Réservation conservée, référence externe enregistrable une seule fois et retrouvable |
| Origine ou arbitrage incompatible | Refus avant écriture |

</intent-contract>

## Code Map

- `client/api/_lib/credit-notes/compute-totals-from-sav-lines.ts` et moteur commun de calcul pour les arrondis des lignes arbitrées.
- `client/supabase/migrations/` pour stockage protégé et opérations atomiques sur dossier et réservation ; seuls les appels internes du serveur sont autorisés.
- `client/supabase/tests/rpc/` pour vérifier comptabilité en centimes, exclusion, deux sessions concurrentes, idempotence et rapprochement.

## Tasks & Acceptance

- [x] Ajouter la réservation boutique atomique, vérifier le montant retenu sur les lignes persistées, conserver le mode, le montant, la référence et l’état. Le mode, l’identité et le montant d’une réservation ne peuvent être écrasés par une reprise.
- [x] Prouver sur PostgreSQL jetable les deux choix concurrents, le rejeu, la perte de réponse avant et après enregistrement de référence et le rejet d’un montant, d’une source ou de lignes invalides.
- [x] Après décisions métier, raccorder les actions et vérifier le code en panier sur le clone avec un droit dédié.

Étant donné un montant déjà réservé, quand une autre action veut réserver ce même montant, alors elle retrouve la réservation identique ou reçoit un refus pour un choix incompatible. Étant donné un code créé, quand le serveur perd la réponse puis reprend, alors le même code apparaît dans le dossier. Étant donné un panier éligible sur la copie isolée, quand le client y applique le code, alors la remise est égale aux centimes TTC retenus.

## Implementation Notes

La migration `20261203170000_shop_compensation.sql` conserve une réservation par SAV dans un schéma privé. Les trois RPC de réservation, de confirmation et de lecture sont accessibles au rôle serveur. La réservation accepte un dossier boutique en traitement ou validé, dépourvu d’avoir existant, dont toutes les lignes sont arbitrées. Elle recalcule la TVA pour chaque ligne avant de sommer les centimes TTC. L’identifiant UUID reste disponible pour la future clé d’idempotence du prestataire.

Décision Antho du 3 décembre : le client ne peut pas demander une compensation. Aucune action de demande dans le parcours client.

## Plan Change Log

## Review Triage Log

## Verification

Suites SQL de réservation et test concurrent sur deux sessions. La tranche autonome prépare les critères de reprise du fournisseur ; elle ne suffit pas à valider le panier ni la story.

Vérification locale du 3 décembre 2026 avec `python3 client/supabase/tests/rpc/shop_compensation_concurrency.py`. Toutes les migrations appliquées à un PostgreSQL 15 jetable, accessible uniquement par socket privé. La suite SQL vérifie les arrondis par ligne, les refus et les droits des rôles. Dans trois essais sur connexions distinctes, PostgreSQL signale la seconde session en attente du verrou de la première. Code puis remboursement et remboursement puis code donnent un seul gagnant. Deux demandes de code retrouvent le même UUID. Après chaque commit, une nouvelle connexion retrouve l’UUID puis la référence fictive confirmée. Instance supprimée après exécution. Le prestataire et le panier restent à vérifier après les décisions métier.

## Affinage du code boutique

Antho valide 12 mois, sans minimum, un usage pour le bénéficiaire et conservation du solde. Un invité doit pouvoir utiliser son code dans une nouvelle commande sans compte. Vérifier code + adresse d’origine dans une nouvelle session, refuser une adresse différente, conserver cette restriction sur le reliquat. Les règles natives lient la restriction à id_customer, et le module de paiement émet une nouvelle règle de reliquat. Une intégration dans la boutique est donc requise pour le contrôle de l’invité. Livrer dans le dépôt un module PrestaShop installable sur le clone et une opération dédiée idempotente et limitée à la création des codes SAV ; le rapprochement du bénéficiaire doit être fait à partir de la facture native. Aucun changement dans la boutique en service. Les opérations du SAV passent par un connecteur autorisé qui gère l’authentification hors du code applicatif. Dans les tests tout reste fictif et les notifications sont locales.

Antho confirme que le gestionnaire assigné ou l’administrateur peut choisir et confirmer. Le client ne demande pas le mode.

## Auto Run Result

Le gestionnaire assigné ou un administrateur actif confirme le montant vérifié par la base. Le serveur réserve les centimes, appelle un relais local dédié au POST sav_vouchers, puis enregistre le code. Le propriétaire du SAV peut lire ce code initial sans compte boutique. Une autre adresse est refusée au panier. Le relais gère l’identité prestataire hors du processus SAV. L’accès de lecture des factures demeure distinct.

### Revue complète et corrections

Origine, identité, arbitrage et transitions de clôture protégés pendant la réservation ; une mutation de sav_id était déjà interdite par la migration du 4 mai. Identité et e-mail du bénéficiaire figés pour une reprise. Un refus définitif du module est écrit avant accusé et permet une nouvelle opération. Une réponse incertaine garde la réservation. Tests complémentaires pour avoir historique, dates, références normalisées, double choix, perte de droits, panne de lecture du suivi et reprise depuis la fiche. En libre-service la fiche distingue le montant du code initial du solde communiqué par la boutique. PrestaShop ne crée son reliquat natif que pour une commande unique. Le module refuse un panier réparti en plusieurs colis et invite le client à le regrouper. La production et la compatibilité des surcharges propres au site déployé restent à vérifier.

### Recette

- 251 tests ciblés sur 18 suites et contrôle TypeScript réussis. Dix courses entre deux connexions PostgreSQL jetables vérifiées.
- PrestaShop 8.2.8 vierge de même version que la copie, données fictives. Six étapes du test natif reproductible, incluant la nouvelle session invitée, le refus d’une autre adresse et la commande partielle. Pour un code de 19,90 €, un achat de 4,00 € crée un code de solde de 15,90 € avec la même échéance.
- Dans le navigateur intégré, confirmation par le gestionnaire via le véritable handler SAV et PostgreSQL, code appliqué dans un panier invité de 24,00 € ramené à 16,50 €. Second dossier indépendant, réponse HTTP 200 du module coupée après création. La fiche montre la réservation puis la confirmation après reprise. Une seule opération et un seul code de 8,75 € côté PrestaShop, panier de 24,00 € ramené à 15,25 €. Authentification et relais de test locaux ; aucune opération externe.
