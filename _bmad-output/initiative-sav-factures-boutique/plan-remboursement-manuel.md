---
title: Confirmer un remboursement Stripe effectué par l’opérateur
type: feature
status: built
route: full
route_source: estimated
risk: high
baseline_revision: 437192b2ed2e35abc28a90ff3fdfd72bb440e151
created: '2026-12-04'
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 1
followup_review_recommended: false
context: []
warnings: []
deferred: []
---

<intent-contract>
L’opérateur effectue le remboursement dans Stripe, saisit la référence dans le SAV et confirme. Cette confirmation envoie un seul justificatif PDF à l’adresse de commande, puis le SAV peut être clôturé. Pas de premier mail. Fonctionne sur Vercel sans n8n ni connexion paiement à Stripe ou PrestaShop. Maintenir le code boutique et les dossiers antérieurs.
</intent-contract>

## Réalisation

- Dans la fiche SavDetailView.vue et l’API du SAV, proposer une saisie de référence de remboursement re_…, montant TTC arbitré visible et attestation du succès dans Stripe. Les nouveaux remboursements sont exclusivement manuels, y compris via API. Les anciens suivis automatiques peuvent rester consultables/actualisables en lecture. Interdire l’écrasement d’une opération incertaine, le double mode et les opérateurs non habilités.
- Dans une nouvelle migration, enregistrer atomiquement opérateur, référence unique, montant, date et origine manuelle explicite, valider le dossier et inscrire une seule notification à la confirmation. Gérer les relectures et doubles clics ainsi que les erreurs sans validation partielle. Reprendre le calcul et les gardes du montant du SAV, le plafonnement aux informations disponibles et les verrous existants. Ne pas traiter les dossiers manuels historiques comme de nouvelles attestations.
- Dans le worker, les modèles du mail et PDF, préserver les notifications de simulation existantes. Pour le manuel, distinguer la recette du réel (décision de configuration serveur de confiance, défaut test). Éviter la promesse de crédit bancaire immédiat. Préserver la remise nominative, l’anonymisation et les protections de reprise.

## Acceptation

- Étant donné un SAV boutique arbitré et ouvert, quand le gestionnaire ou administrateur confirme une référence valide après le remboursement externe, le SAV affiche référence, montant et confirmation. Un seul mail avec PDF correspondant est mis en file ; la clôture est ensuite disponible sans autre validation ou nouveau courrier.
- Étant donné un rejeu, une référence déjà attribuée, un dossier incompatible, des lignes non arbitrées, un montant différent ou un opérateur non autorisé, alors aucun autre remboursement ni courrier n’est généré. Un ancien POST automatique ne peut plus créer de remboursement Stripe.
- Étant donné un achat invité, le destinataire est l’adresse de la commande et le même circuit boutique de bons reste opérationnel. Vérifier texte, PDF et comportement test/réel sans interaction avec des services externes.

## Vérification

SQL jetable, tests d’API, d’interface et du traitement des mails, typage, puis essai fonctionnel dans le navigateur intégré sur dossier fictif. Aucun déploiement, secret externe, envoi réel ni modification du dossier FA000741.

## Vérifications de recette

Sur PostgreSQL privé et une boîte SMTP locale, la fiche Vue a confirmé un remboursement fictif de 12,50 €. Un seul message est arrivé. Son PDF a été ouvert et relu, avec le montant TTC, les références du dossier et du remboursement, la date et la mention de simulation. Une nouvelle soumission de la même référence a rendu le même résultat après clôture, avec un seul message dans la boîte.

Une seconde recette a simulé une panne SMTP. Le dossier restait validé, le justificatif apparaissait en attente et la clôture était bloquée. Après reprise, le bouton d’actualisation a permis de constater la remise et de clôturer.

## Revue

La revue a porté sur la preuve de l’adresse de commande, l’éligibilité affichée avant intervention dans Stripe et la durée de la requête HTTP sur Vercel. Les dossiers sans preuve de destinataire sont inéligibles, le formulaire contrôle le plafond et l’envoi est déclenché en arrière-plan avec suivi dans la fiche.

## Résultat

La contre-revue a aussi identifié les copies de SAV et l’affichage d’éligibilité avant un remboursement externe. Un test couvre la duplication après changement d’adresse. La fiche signale les dossiers sans preuve de l’adresse de commande. Le mode émis est configuré côté serveur et visible avant la confirmation.

Vérification finale sur la branche locale : 861 tests passés et 10 ignorés dans la sélection de régression, 23 tests passés dans le banc d’intégration (avec chevauchement de tests unitaires), suite SQL et contrôle Vue/TypeScript réussis. Les deux variantes du PDF ont été extraites de mails distincts reçus uniquement en boîte SMTP locale sur des données fictives. Aucun appel de paiement, envoi à un client ou déploiement. Le contrôle final depuis Vercel dépend d’un déploiement autorisé incluant la migration.
