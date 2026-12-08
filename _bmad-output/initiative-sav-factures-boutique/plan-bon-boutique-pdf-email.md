---
title: Envoyer au client son bon de réduction PrestaShop en PDF
type: feature
created: '2026-12-03'
status: built
baseline_revision: '43d44f74aeacc089686d40855770f0aa6ddb171f'
route: full
route_source: pinned
risk: high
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

Après émission du code par PrestaShop, le gestionnaire peut valider puis clôturer un SAV boutique. Le client reçoit à son adresse bénéficiaire un e-mail avec son bon de réduction en PDF. Le document porte le code exact, le montant arbitré, la référence du SAV et les conditions du bon. Une validation ou une reprise ne doit pas créer un deuxième code ou une deuxième notification. Utiliser le circuit transactionnel existant et tester seulement avec des données et des destinataires fictifs capturés localement. Commandes groupées, avoirs historiques et remboursements Stripe conservent leurs propres règles. Aucun déploiement, accès à un secret externe ou envoi réel.

</intent-contract>

## Code Map

- client/supabase/migrations, transition_sav_status et réservation — autoriser le code confirmé et figer les données et le destinataire du bon dans la notification de validation. Examiner aussi une émission sur un dossier déjà validé pour éviter un bon muet.
- client/src/features/back-office/views/SavDetailView.vue — bouton de validation adapté au code.
- client/api/_lib/cron-runners/retry-emails.ts, emails/transactional et pdf — produire un PDF lisible d’une page aux couleurs du SAV dans l’envoi existant, via un modèle spécifique. Ne pas expédier un courriel boutique sans sa pièce jointe. Conserver les protections de destinataire et la gestion des reprises. Vérifier les autres traitements spécifiques aux avoirs dans le runner et le gestionnaire de transition.

## Tasks & Acceptance

- Étant donné un code confirmé, lorsque le gestionnaire valide le dossier, la file contient un seul message à l’adresse d’origine, y compris si le compte a modifié son e-mail ; vérifier aussi que l’expédition au mauvais destinataire est impossible.
- Étant donné la notification, quand le worker traite le message, le client reçoit un PDF de bon boutique avec le code et son montant exact. Le texte du mail annonce ce bon. Le rejeu après erreur de génération conserve la notification sans émission d’un deuxième bon.
- Étant donné un code réservé ou refusé, quand le gestionnaire tente de valider, le circuit boutique ne permet pas la validation sur cette base. Un avoir groupé continue d’utiliser son propre PDF.
- Étant donné un dossier boutique validé par ce parcours, quand le gestionnaire le clôture, la clôture reste silencieuse.

## Verification

Tester la migration sur PostgreSQL jetable, la validation front, le traitement effectif du mail avec transport local simulé et la pièce jointe générée (texte extrait). Lancer les tests avec un environnement vierge, aucun fichier .env du projet. Utiliser exclusivement @Browser pour les vérifications web. Le répertoire partagé est /Users/antho/Dev/sav-monorepo, branche codex/sav-factures-prestashop. Exemple PDF fictif de recette à conserver hors dépôt pour présentation possible.

## Implementation Notes

Le bon est une remise transactionnelle indépendante de l’alerte de changement de statut. Le traitement existant des avoirs comptables reste réservé à son circuit. L’index unique du bon évite les doubles mises en file, y compris après échec ou envoi.

## Plan Change Log

Les dossiers validés avant émission reçoivent leur notification à la confirmation du code. Pour un code ancien déjà confirmé, le rejeu explicite peut réparer la mise en file. La migration n’expédie aucune campagne rétroactive.


## Review Triage Log

Revue rapide, six constats.
- Corrigé. La présence du membre et son anonymisation sont contrôlées dans la transaction puis au moment de la remise au transport.
- Écart réfuté. La clôture pendant une réservation est déjà empêchée par le déclencheur guard_reserved_shop_identity. La course entre réservation et clôture est couverte sur deux connexions.
- Corrigé. Lors d’un envoi du bon, le worker attend le résultat du transport doté de ses propres délais. Comme pour tout envoi SMTP, une perte d’accusé après acceptation laisse une incertitude sur la remise. Le rejeu du SAV ne crée qu’un seul bon et une seule notification.
- Corrigé. Les nouveaux champs sensibles du message sont effacés à l’anonymisation.
- Corrigé. La confirmation rejouée sur un dossier validé peut mettre le bon en file avec sa référence d’origine.
- Corrigé. Le mode de secours du traitement générique filtre les bons avant la limite de lecture.

## Auto Run Result

Livré sur la branche locale. Le navigateur intégré a montré le dossier avec code confirmé passant de « En cours » à « Validé » puis « Clos » sur un banc d’interface fictif. Une recette indépendante a relié la réservation et la transition sur PostgreSQL migré au worker applicatif et à un transport Nodemailer en mémoire. Après modification de l’adresse du compte et désactivation de ses alertes de statut, le message a été capturé à l’adresse de la commande, avec une seule pièce jointe PDF lisible d’une page contenant la référence, le code fictif exact et 15,00 €. Un second passage du worker et la clôture ont laissé exactement une notification. Le PDF extrait du message a été conservé comme exemple local.

Le contrôle Vue/TypeScript et 331 tests ciblés sur 18 suites passent. Le lanceur d’intégration de la compensation passe avec 70 tests, dont huit scénarios transversaux. Les essais SQL incluent la validation, la confidentialité, l’anonymisation et 18 courses concurrentes. L’expédition vers une boîte réelle et le déploiement restent ouverts.
