---
title: Rembourser le paiement Stripe d’origine
type: feature
ticket: 3
created: '2026-12-03'
status: built
baseline_revision: '979efacd081c7e576c08a9601d9f8424cca7bd9e'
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

Le gestionnaire assigné ou l’administrateur confirme les centimes TTC arbitrés sur le paiement Stripe d’origine. Un remboursement partiel de ce paiement est admis. Le montant reste inférieur ou égal au disponible sur ce paiement, remboursements précédents déduits. La trésorerie du compte marchand ne limite pas la demande. Les états Stripe sont suivis jusqu’au résultat certain.

## Boundaries & Constraints

Mode test uniquement. Connexions par relais local authentifié hors du processus SAV, aucun accès aux secrets externes ou de portée incertaine par le code ou les outils, aucune requête réelle à Stripe si cette intégration manque. Les tests emploient des fixtures fictives et des environnements ne chargeant aucun fichier .env du projet. Aucune action sur le témoin historique et aucun déploiement. Notifications uniquement locales. Navigateur intégré pour toute vérification web.

## I/O & Edge-Case Matrix

| Situation | Résultat |
|---|---|
| Paiement EUR unique encaissé en mode test, relié à la facture | Remboursement du TTC arbitré, état et référence consultables |
| Paiement absent, ambigu, incohérent, déjà trop remboursé | Refus explicite avant émission |
| Compte marchand sans provision | Aucune lecture du solde marchand ; conserver un état en attente selon Stripe |
| Nouvelle tentative après succès externe, résultat incertain, deux choix simultanés | Même opération et rapprochement ; aucune deuxième compensation |
| Remboursement refusé, en attente ou échoué | État fidèle dans le dossier, référence du prestataire quand disponible |

</intent-contract>

## Code Map

- La réservation PostgreSQL de 2.2 porte déjà montant, mode, permissions et exclusion mutuelle. Un volet SQL dédié étend les transitions Stripe.
- Le module PrestaShop reçoit un volet distinct en lecture seule pour le lien facture → commande → paiement. Le lecteur de factures reste inchangé.
- Le volet serveur Stripe utilise deux relais locaux configurés séparément : résolution du paiement boutique et opérations Stripe de test. Utiliser uniquement des ressources Stripe strictement permises, sans lecture des secrets ou du solde marchand. Pour les données Stripe, vérifier livemode=false, charge, devise, montant et preuve d’appartenance. Réconciliation de tous les résultats par identifiant stable de réservation, y compris au-delà de la fenêtre d’idempotence. Ne jamais recréer à l’aveugle après expiration du délai.
- Le pilote raccorde la route, la fiche et les états. La confirmation affichée correspond au résultat externe. UI sans action si la connexion manque, sans demande côté client.

## Tasks & Acceptance

- [x] Résoudre le paiement natif et refuser les correspondances non uniques.
- [x] Réserver, épingler le paiement, observer les transitions et rapprocher les reprises.
- [x] Tester refus, solde du paiement, concurrence, réponse perdue et non-régression de la remise.
- [ ] Observer directement le paiement dans Stripe test via intégration autorisée.

Étant donné un paiement test relié au SAV, quand le gestionnaire confirme un montant disponible, alors une seule référence de remboursement apparaît côté prestataire et dans le dossier. Étant donné un paiement absent, ambigu ou trop remboursé, quand le gestionnaire confirme, alors l’état de refus est visible. Étant donné une réponse interrompue, quand il reprend, alors la même opération est retrouvée. Étant donné un solde marchand insuffisant, quand Stripe accepte la demande en attente, alors le gestionnaire peut en suivre l’évolution.

## Implementation Notes

Le module rapproche la facture imprimée d’un seul paiement natif. Le client Stripe exige une réponse projetée de sandbox et contrôle la charge, le paiement encaissé, la devise et les liens avec la commande. Le serveur réserve les centimes avant tout POST et réconcilie la liste paginée des remboursements.

## Review Triage Log

- Blind hunter, élevé, corrigé. La RPC de refus certifié manquait dans le diff initial. La migration et ses tests enregistrent le refus sans référence fictive.
- Blind hunter et edge-case hunter, élevé, corrigé pour chaque signalement. Après 23 heures, une lecture de la preuve de non-création peut libérer une clé fermée durablement par le relais. Sans preuve, seul le rapprochement reste possible.
- Blind hunter, moyen, traité. Le contrat de traduction du GET de facture est documenté et le relais de recette a renvoyé la facture en JSON ainsi que l’erreur native 23001 pour un numéro absent.
- Blind hunter, moyen, traité. La référence complète est vérifiée avec le moteur de numérotation PDF pour les langues de la boutique.
- Edge-case hunter, élevé. Protéger la RPC historique de confirmation et distinguer un rejeu du choix explicite de réessayer après échec.
- Verification gap, moyen. Vérifier côté fiche que le premier clic peut être annulé sans envoi.
- Intent alignment, moyen. Afficher l’intervention demandée par Stripe séparément de la simple attente.


## Plan Change Log

## Verification

Doubles Stripe pour les réponses et le transport, PostgreSQL isolé pour les transitions, PrestaShop jetable pour la correspondance, navigateur intégré pour la restitution. Toute observation authentique sur Stripe est consignée séparément.

### Recette dans le navigateur intégré

Le banc relie la fiche gestionnaire, le serveur SAV, PostgreSQL, le lecteur de paiement PrestaShop et un simulateur HTTP Stripe. Sur le paiement fictif de 24 €, les dossiers distincts montrent un remboursement de 3,50 € en attente puis confirmé sous la même référence re_SavTest1, un échec de 4 € avec re_SavTest2, un remboursement de 5,15 € retrouvé sous re_SavTest3 après coupure de la réponse, et un refus de 25 €. Le simulateur a compté exactement trois créations, une par montant admissible. Sur le dossier groupé, le même navigateur a confirmé un avoir local de 9 € et a affiché AV-2026-00001, PDF en préparation.

Le suivi d’un remboursement dans le Dashboard de la sandbox reste à vérifier avec une intégration autorisée. La recette ne sollicite aucune trésorerie réelle.

## Auto Run Result

Code livré localement. Les deux handlers SAV, la migration Stripe et la fiche distinguent une reprise d’une nouvelle décision après refus. Une demande explicite garde un successeur unique, même si sa réponse est perdue. Seule une observation Stripe peut confirmer un remboursement. Le statut d’intervention requise conserve son montant réservé et sa référence. Le module et ses tests vérifient la référence PDF complète avant l’émission comme avant le remboursement. Les droits et projections des connecteurs sont documentés dans integrations/prestashop/compensation.md.

Revue complète, neuf signalements traités (quatre du blind hunter, trois du contrôle des cas limites, un de couverture et un d’alignement). La traduction du relais, absente des tests permanents du premier diff, a été vérifiée sur le banc jetable. Le fournisseur Stripe authentique reste un contrôle externe ouvert. Vérification finale du code local : contrôle Vue/TypeScript réussi, 446 tests sur 33 suites, deux suites SQL de réservation et 15 scénarios concurrents PostgreSQL réussis, sept étapes natives PrestaShop réussies.
