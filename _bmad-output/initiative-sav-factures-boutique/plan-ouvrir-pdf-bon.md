---
title: Ouvrir le PDF du bon boutique
type: feature
ticket: ''
created: '2026-12-08'
status: built
baseline_revision: '0da3920f40d68d0e0e590b5f88f82fcbcba3f6ed'
route: full
route_source: auto
risk: medium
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
Sur la fiche SAV boutique, afficher « Ouvrir le PDF du bon » à côté de la référence de tout code confirmé, ancien ou nouveau. Ouvrir en lecture seule dans un nouvel onglet le bon portant les mêmes données et présentation que la pièce jointe. Conserver les protections d’accès du dossier et d’anonymisation.
</intent-contract>

## Code Map

- client/api/sav.ts protège les opérations gestionnaires. client/vercel.json assure le routage.
- client/api/_lib/pdf/shop-voucher.ts contient le modèle du mail. client/supabase/migrations/20261203200000_shop_voucher_notification.sql décrit les données figées et les conditions du bon. Les réservations confirmées existent indépendamment du mail.
- client/src/features/back-office/views/SavDetailView.vue affiche la référence du bon.

## Tasks & Acceptance

- [x] client/supabase/migrations et client/api/_lib/shop-compensation — lire le bon du dossier, limiter les champs au document et gérer les cas indisponibles.
- [x] client/api/sav.ts, client/vercel.json — raccorder une lecture gestionnaire avec réponse PDF inline privée.
- [x] client/src/features/back-office/views/SavDetailView.vue — ajouter le lien à côté de la référence.
- [x] client/tests/unit — vérifier la route, le rendu et les conditions du lien.

Étant donné une fiche avec un ancien ou nouveau code confirmé, quand le gestionnaire ouvre le lien, alors le PDF affiche la référence SAV, le code, le montant et le bénéficiaire correspondants. Étant donné un remboursement ou un code en attente, quand la fiche apparaît, alors le lien est absent. Étant donné un lecteur non autorisé, quand il demande le PDF, alors le document est inaccessible. La lecture ne modifie ni le bon ni son envoi.

## Implementation Notes

Parcours complet retenu pour les changements de routage, base, affichage et tests.

## Plan Change Log

## Review Triage Log

### 2026-12-08 — Review pass

- verdicts: 2 findings — high 0, medium 1, low 0, false 1, maybe-false 0
- [false] [reject] Serveur local Express. Script ignoré par Git, absent du produit livré. Le démarrage local des fonctions utilise vercel dev et les réécritures du dépôt.
- [medium] [patch] Cohérence de la copie du courriel. La requête vérifie le dossier, le membre et le destinataire comme le traitement du mail. Test SQL étendu aux incohérences.

## Verification

Tests ciblés de fiche et de route avec données fictives, compilation. Vérification navigateur via @Browser uniquement, sans identifiant réel.

## Auto Run Result

Le lien ouvre le PDF en lecture seule. La route utilise les données du mail ou, en son absence, celles de la réservation confirmée.

- SavDetailView.vue et detail-handler.ts affichent le lien sur les bons consultables.
- sav.ts, vercel.json et voucher-pdf-handler.ts servent le document aux gestionnaires.
- voucher-document.ts et retry-emails.ts partagent la validation des données.
- types.ts et test-helpers.ts prennent en charge le contenu binaire.
- 20261208130000_read_shop_voucher.sql lit les données du bon. read_shop_voucher.test.sql vérifie les cas anciens, les permissions et l’anonymisation.
- voucher-pdf.spec.ts, detail.spec.ts et SavDetailView.workflow.spec.ts couvrent la consultation et ses conditions.

88 tests ciblés réussis. TypeScript, build et suite SQL réussis. Clic vérifié dans le navigateur intégré sur la fiche Vue avec une API de recette fictive et le modèle PDF réel. Le nouvel onglet portait le titre du bon. Le dossier réel reste à vérifier après déploiement de la migration et de l’application. Revue rapide terminée, une correction de niveau moyen, aucun report, aucune revue supplémentaire recommandée.
