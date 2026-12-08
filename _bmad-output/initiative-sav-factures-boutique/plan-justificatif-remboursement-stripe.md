---
title: Remettre le justificatif PDF du remboursement Stripe et clôturer le SAV
type: feature
created: '2026-12-03'
status: built
baseline_revision: '2dfe975285f323a7486bf80e536feeb547a7ec41'
route: full
route_source: pinned
risk: high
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

Comme pour le bon boutique, le gestionnaire peut valider un SAV après confirmation du remboursement Stripe, ce qui envoie à l’adresse de la commande un e-mail avec son justificatif PDF. Il peut ensuite clôturer le dossier. Pour une confirmation intervenant sur un dossier déjà validé, mettre en file à la confirmation. Le montant et la référence proviennent exclusivement du remboursement enregistré ; le document distingue le mode test et ne garantit pas la date de crédit bancaire. Les remboursements non aboutis ne donnent aucun justificatif. Respecter les restrictions existantes sur Stripe en mode test, les destinataires, l’anonymisation et les envois réels. Éprouver le tout sur des fixtures jetables, sans secret externe ou fichier .env.

</intent-contract>

## Code Map et tâches

- client/supabase/migrations, transition_sav_status et les RPC observe/reconcile Stripe : autoriser la validation avec remboursement confirmé, consigner atomiquement une notification par opération/référence (y compris confirmation sur dossier déjà validé), conserver la clôture silencieuse. Traiter le retour bancaire tardif avant expédition pour éviter une attestation périmée. Aucun envoi de masse pour les anciens dossiers, protéger les reprises et la confidentialité comme pour les bons.
- client/api/_lib/cron-runners/retry-emails.ts, clients/smtp.ts, emails/transactional, pdf : reprendre le worker et l’identité Fruitstock, joindre le PDF avec titre spécifique, montant TTC vérifié, référence SAV, référence remboursement et date si fiable. Préserver l’adresse figée, la reprise sur erreur PDF, le blocage de redirection et les règles RGPD. Ne pas déclencher le portefeuille, la génération d’avoir ou un nouveau paiement.
- client/src/features/back-office/views/SavDetailView.vue et API de transition : adapter les boutons et le texte du parcours en gardant les voies existantes.
- Tests ciblés SQL privés, du worker et de la fiche. Conserver les protections et les tests existants des deux modes. Dépôt /Users/antho/Dev/sav-monorepo, données fictives et @Browser uniquement pour les vérifications web. Le pilote réalisera la capture locale du mail/PDF et la vérification navigateur puis la mise à jour du brain.

## Tasks & Acceptance

- Étant donné un remboursement en attente, en échec ou nécessitant une intervention, si l’opérateur tente une validation fondée sur ce remboursement, le serveur la refuse et aucun justificatif n’est envoyé.
- Étant donné un remboursement confirmé, lorsque le gestionnaire valide le dossier, le client reçoit un document d’une page contenant le montant et la référence correspondants. Sur le circuit de test le document et son courriel doivent annoncer la simulation.
- Étant donné le même remboursement, quand l’observation est rejouée ou le dossier clôturé, il ne se crée pas une deuxième notification. Un autre remboursement réellement distinct après échec doit pouvoir disposer de son propre justificatif.
- Étant donné une erreur de génération, aucun e-mail incomplet ne part. Étant donné un retour bancaire appris avant le traitement de la notification, ne pas annoncer un remboursement désormais en échec. Conserver la possibilité de notifier une nouvelle réussite valide.

## Verification

Tester les deux voies, la transition et la clôture, le traitement de la notification et une capture locale du document. Utiliser PostgreSQL privé, Vue/TypeScript et les tests ciblés. Aucun déploiement.

## Implementation Notes

La validation inscrit le document dans la file transactionnelle. Le worker vérifie de nouveau le remboursement après la génération du PDF, avant de remettre le message au transport de courrier. La file peut reprendre une erreur temporaire.

## Plan Change Log

Le dossier doit rester ouvert si Stripe retire sa confirmation avant clôture. Les confirmations historiques sans preuve d’une opération Stripe ne justifient pas de courrier.

## Review Triage Log

- Les écritures historiques manuelles devaient être exclues. La migration vérifie la tentative enregistrée ainsi que les références de charge et de remboursement avant de délivrer le justificatif.
- Le passage à un statut bancaire non confirmé après validation devait bloquer la clôture. La base et la fiche tiennent désormais compte de la pièce ayant permis de valider le SAV et d’une éventuelle compensation de remplacement.
- Une notification suspendue après clôture doit pouvoir repartir si Stripe confirme à nouveau le remboursement. Une acceptation SMTP déjà connue ou ambiguë doit en revanche survivre à ces changements de statut.

## Auto Run Result

La contre-revue a identifié une acceptation SMTP concurrente à une suspension. La base conserve désormais le succès ou son accusé ambigu pour cette opération ; les deux séquences sont testées avec reconfirmation. Les contrôles portent sur l’enregistrement de la remise au transport. Une panne entre acceptation par le serveur SMTP et réception de sa réponse reste par nature ambiguë.

Vérifications locales du 3 décembre 2026 : contrôle Vue/TypeScript réussi, 901 tests unitaires passés et 10 ignorés par la suite, 70 tests du banc d’intégration passés, suite SQL sur PostgreSQL privé et 18 paires concurrentes réussies. Dans le navigateur intégré, l’attente masquait la validation. Le dossier confirmé a été validé. Un retrait de confirmation a bloqué la clôture, puis une nouvelle confirmation l’a permise. Un seul courriel a été capturé pour l’adresse de commande, avec une pièce jointe d’une page de 12,50 € identifiée comme simulation. L’activation de Stripe et les vérifications de réception sur les services externes restent à réaliser avant mise en production.
