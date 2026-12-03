---
title: Retrouver le dossier dans le SAV avec la bonne facture
type: feature
ticket: 3
created: '2026-12-03'
status: built
baseline_revision: '971cfd931434e7f88865a6876f25421d1c13ec88'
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

Persister chaque sélection dans le SAV commun, avec sa source, sa référence imprimée et ses quantités. Le gestionnaire retrouve les deux demandes lorsque le client utilise la même adresse dans les deux circuits. Un dossier boutique possède une identité distincte sans client ni groupe Pennylane.

## Boundaries & Constraints

Accès serveur GET à la boutique, notifications interceptées dans le banc isolé. Compatibilité des anciens dossiers et des soumissions existantes. Aucune action sur la boutique, remboursement, messagerie ou émission d’avoir. Accord de déploiement distinct. La clôture de l’epic exige la recette sur la version déployée.

## I/O & Edge-Case Matrix

| Situation | Résultat |
|---|---|
| Deux sources, même e-mail, deux ordres d’arrivée possibles | Deux identités et dossiers, seule la commande groupée a un client/groupe Pennylane |
| Numéro de client boutique identique à un identifiant Pennylane étranger | Aucune association croisée |
| Client boutique sans source envoyée mais référence #FA/#IN | Reconnaissance serveur du circuit, aucun chemin de capture historique par e-mail |
| Source explicitement contradictoire ou ligne étrangère à la facture boutique | Refus avant création |
| Soumission historique sans source | Compatibilité des dossiers et identités déjà enregistrés |

</intent-contract>

## Code Map

- `client/api/webhooks/capture.ts`, `client/api/_lib/schemas/capture-webhook.ts`, `client/shared/invoice-reference.ts`, `client/api/_lib/clients/prestashop.ts`. Valider la source côté serveur (ref et sélection) et reprendre les données facturées du serveur. Préserver la quantité effectivement réclamée et son unité, les articles distincts et les pièces jointes. Écarter les identifiants Pennylane et les surcharges de prix, de référence ou de groupe du navigateur pour la boutique.
- `client/supabase/migrations/20260618223000_wallet_external_customer_id.sql` est la définition active de capture_sav_from_webhook. Elle réutilise le membre trouvé par e-mail et son groupe. Écrire une nouvelle migration atomique reprenant le contrat actuel ; conserver les droits, protections et correspondances historiques. Isoler les membres selon la source (unicité concurrente e-mail + circuit) avec identité boutique sans groupe ni identifiant Pennylane/externe. Les insertions historiques doivent continuer à fonctionner.
- `client/api/_lib/auth/member.ts` cherche un membre par adresse pour le lien de connexion. Préserver la sélection historique pour une adresse partagée et l’accès individuel si le membre boutique est seul. Vérifier les appelants live et les outils d’upsert sur email affectés par le schéma (notamment `client/scripts/cutover/smoke-test.ts`).
- `client/api/_lib/sav/detail-handler.ts`, `client/src/features/back-office/composables/useSavDetail.ts`, `client/src/features/back-office/views/SavDetailView.vue` exposent la facture et les lignes du dossier. Rendre l’origine visible en fiche, préserver la liste et les dossiers anciens dont la source est inconnue.

## Tasks & Acceptance

- [x] Adapter la capture, la migration et les lectures concernées pour la séparation des circuits et la conservation des données. Reprendre le serveur de factures de 1.2 pour contrôler l’origine des lignes boutique lors d’une soumission.
- [x] Compléter les tests ciblés de capture, d’identité, de lecture et les vérifications SQL sur base isolée pour les deux ordres, les collisions et les anciens dossiers. Versionner une vérification qui exécute réellement la fonction SQL.
- Étant donné le même e-mail, quand un dossier est déposé pour chaque circuit, alors le gestionnaire retrouve chaque référence, article, quantité facturée et quantité réclamée avec l’origine correcte dans la liste et la fiche commune.
- Étant donné une collision numérique ou un membre groupé déjà présent, quand la demande boutique arrive, alors elle conserve une identité boutique sans groupe et le membre Pennylane reste inchangé.
- Étant donné une ligne qui n’appartient pas à la facture boutique ou une source contradictoire, quand une capture arrive, alors aucun dossier erroné n’est créé.
- Étant donné des anciens dossiers et des requêtes historiques, quand le gestionnaire les consulte et que le parcours Pennylane est utilisé, alors leurs références, identités et rattachements restent corrects.

## Implementation Notes

La capture relit la facture boutique par référence et e-mail. Pour chaque ligne sélectionnée, elle conserve le produit, la quantité facturée et le prix TTC du serveur ainsi que la quantité, l’unité et le motif déclarés. La contrainte unique (e-mail, circuit) sépare les identités même en cas de soumissions concurrentes. L’accès par lien donne la priorité au membre historique si les deux circuits partagent une adresse.

Les tests ciblés couvrent la lecture des prix boutique, la gratuité, les champs absents, le total TTC Pennylane `currency_amount`, le refus des lignes étrangères et la projection gestionnaire. Le test SQL versionné exerce les deux ordres d’arrivée sur la vraie RPC.

## Plan Change Log

## Review Triage Log

### 2026-12-03 — Revue exhaustive

- [false] [reject] Un jeton consommé ne bloque pas une nouvelle soumission depuis le formulaire. submitSavWebhook demande un jeton neuf à chaque tentative.
- [medium] [patch] En cas de panne intermédiaire à la capture, distinguer indisponibilité de la lecture et refus fonctionnel sans modifier la confidentialité de la recherche publique.
- [medium] [patch] Fermer le repli historique sur les références boutique mal formées. Un jeton anonyme atteste une soumission unique ; le serveur relit la facture boutique pour la référence et l’adresse du dépôt. Les clients historiques sans contrat boutique conservent leur ancienne entrée.
- [medium] [patch] Un ID de ligne ne constitue pas un code catalogue. Éviter la correspondance produit en l’absence de code réel.
- [medium] [patch] Préférer un montant de ligne TTC vérifié au champ Pennylane ambigu pour les nouvelles données. Conserver les valeurs unitaires couvertes par le contrat historique.
- [low] [reject] Un total de ligne absent reste indisponible : la multiplication du prix arrondi ne prouve pas le total facturé après remise.
- [low] [reject] Le champ de TVA PrestaShop est masqué par le webservice natif. Aucun taux inventé. Si la ligne doit servir à un calcul d’avoir ultérieur, son taux reste à renseigner dans ce circuit.
- [medium] [patch] Conserver la nouvelle origine lors de la duplication d’un dossier.
- [low] [patch] Vérifier le conflit d’unicité sur plusieurs connexions. Quatre captures intercalées sur la base de recette donnent une identité par circuit et deux dossiers par identité.
- [false] [reject] Les PDF anglais et français de 1.1 portent effectivement les références #IN et #FA pour cette même facture ; la référence présentée par le client est conservée.
- [medium] [patch] Le montant total TTC historique peut être disponible dans amount ; couvrir le calcul unitaire et la priorité de ce montant.
- [medium] [patch] Corriger et tester l’arrondi du demi-centime décimal.
- [false] [reject] L’exigence gestionnaire est satisfaite par la liste commune et la fiche détaillée, comme vérifié avec les deux dossiers. Le tableau de liste permet d’identifier la facture et le circuit.
- [low] [patch] Tester le libellé de chaque circuit sur la bonne ligne du tableau.
- [low] [patch] Tester les références et origines renvoyées par la véritable RPC de recherche.
- [low] [patch] Tester la panne amont de capture avec absence de création.
- [low] [patch] Vérifier des articles distincts sur les deux dossiers SQL pour détecter une inversion.
- [low] [patch] Compléter la preuve navigateur du prix par une assertion sur la fiche gestionnaire.
- [low] [reject] La fiche gestionnaire expose le PU TTC facturé et les quantités. Le formulaire montre le total réel de chaque ligne, y compris les arrondis boutique ; Antho demandait l’affichage des prix des produits.

## Verification

Vitest ciblé sur capture, identité, détail et composant. Typecheck et build. Le pilote dispose d’un Supabase local isolé, du vrai webservice du clone, d’un double Pennylane, d’un serveur SMTP Mailpit et de @Browser pour la recette commune. Il appliquera la migration sur le conteneur supabase_db_sav-facture-epic, vérifiera les deux dossiers et les notifications locales et consignera les observations. La production reste à vérifier après déploiement autorisé.

### Recette gestionnaire sur la copie isolée

Le 3 décembre, le navigateur intégré a déposé deux demandes avec la même adresse de test. Webservice PrestaShop natif du clone pour la boutique ; réponse de facturation Pennylane simulée. La création utilise les véritables handlers, la RPC PostgreSQL et un back-office local avec un opérateur fictif authentifié. Le partage OneDrive est simulé. Le bac Supabase vierge a reçu les migrations historiques via son administrateur local car son rôle de migration par défaut ne pouvait pas appliquer le réglage historique app.actor_operator_id. La migration de la story a ensuite été appliquée sur le schéma contenant le dossier historique de contrôle.

| Dossier | Facture et origine affichées | Article | Facturé | Demandé | Groupe |
|---|---|---|---:|---:|---|
| SAV-2026-00002 | #FA000735 · Boutique | 3001-2K, AVOCAT BACON (CN) 2KG | 2 | 1 pièce | Aucun |
| SAV-2026-00003 | F-2026-735 · Commande groupée | GROUPE-1, Poires de la commande groupée | 3 | 2 pièces | Groupe témoin |

Les deux lignes de la liste et les deux fiches ont été observées dans @Browser. La relecture SQL confirme un membre boutique distinct, dépourvu de client Pennylane, d’identifiant externe et de groupe. Le client Pennylane homonyme reste le membre 1, ID Pennylane 862 et groupe 1. L’ID client de la boutique 746 correspond aussi à l’ID Pennylane d’un autre membre (2), toujours inchangé. Le dossier historique SAV-2026-00001 conserve le membre 1, le groupe 1, la facture et les quantités d’origine. Mailpit affiche quatre notifications locales, un accusé client et une alerte interne pour chaque facture.

### Précision d’Antho pendant la recette

Le premier essai affichait des tirets dans les colonnes de prix. Vérifier également l’affichage du prix unitaire et du total TTC par ligne dans le formulaire et le PU TTC du dossier. Comparer les lignes de la boutique au PDF en tenant compte des montants HT imprimés, de la TVA et des arrondis. Utiliser des prix connus dans le double Pennylane. La relecture serveur détermine les prix du dossier boutique.

Après correction, @Browser affiche pour l’avocat 19,90 € TTC/unité et 39,80 € TTC la ligne de deux, et pour la papaye 38,90 € TTC/unité et la ligne. Les prix proviennent des deux montants TTC distincts de order_details. Le PDF natif présente les prix HT, respectivement 18,86/37,73 € et 36,87/36,87 €, TVA 5,5 %. Le total TTC est celui enregistré par la boutique, sans le recalculer depuis le HT déjà arrondi. Le double Pennylane retourne 18,60 € TTC pour trois poires ; le formulaire affiche 6,20 €/unité. @Browser a confirmé les nouveaux dossiers SAV-2026-00009 (boutique, 19,90 € facturés par pièce) et SAV-2026-00010 (commande groupée, 6,20 € par pièce), avec les références, origines, articles, quantités et groupes prévus.

## Auto Run Result

Les quatre lectures de revue ont été traitées. Les correctifs couvrent les prix TTC après remise, les arrondis au centime, les lignes sans code catalogue, la reprise après une panne boutique et la conservation de la source à la duplication.

Après corrections, 159 tests ciblés réussis. Suite complète de 271 fichiers, 3 693 tests réussis et 33 ignorés. Les cinq tests d’intégration de capture réussissent sur Supabase isolé. Les cinq scripts SQL de capture, prix, recherche et duplication réussissent après application de toutes les migrations sur une seconde base vierge. Contrôle TypeScript et compilation Vite réussis.

Dernier passage dans @Browser avec la même adresse. Le dossier SAV-2026-00020 contient un avocat demandé sur deux facturés à 19,90 € TTC chacun, facture #FA000735, origine boutique et aucun groupe. SAV-2026-00021 contient deux poires demandées sur trois à 6,20 € TTC chacune, facture F-2026-735, groupe témoin. Les totaux affichés avant dépôt étaient 39,80 € et 18,60 €. La vérification des préfixes, des droits réels et des deux demandes sur la version déployée reste requise pour clore l’epic.

### Complément de recette du 3 décembre 2026

Sur la branche locale, `586f0b7` affiche le code article dans la désignation et `da0fef7` complète la TVA boutique. La migration a été appliquée sur le banc jetable. Le test SQL de capture et de conservation de l’origine a réussi. Le navigateur intégré a confirmé après rechargement du dossier SAV-2026-00020 une pièce retenue à 19,90 € TTC, soit 18,86 € HT et 1,04 € de TVA au taux de 5,5 % saisi depuis la facture. Aucun avoir émis. La récupération automatique du taux requiert le droit GET sur la ressource taxes et reste à vérifier avec les droits de la boutique en service. La recette sur version déployée reste ouverte.
