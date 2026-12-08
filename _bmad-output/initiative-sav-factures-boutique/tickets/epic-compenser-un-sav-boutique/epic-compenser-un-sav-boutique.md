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

## Recette de clôture en preview

- Le 7 décembre 2026 à 11 h 04 (Paris), l’action « Clôturer » sur la fiche opérateur de SAV-2026-00004 (FA000742) passe le dossier à « Clos ». Après rechargement, le statut persiste et l’historique affiche `validated → closed`.
- La base locale de recette correspond au dossier et à l’horodatage de clôture affichés en preview. Le registre contient une seule compensation confirmée, HIRUMPG1 de 13,90 €. La file d’envoi contient un seul message `sav_shop_voucher`, envoyé à 10 h 20 avec zéro relance. Antho a confirmé la réception du bon PDF. La clôture ne crée aucune seconde compensation ni aucun second envoi dans le SAV.
- Clôture administrative du parcours bon boutique validée en preview. Le plan de 2.4 conserve le contrôle du remboursement via le relais Stripe sandbox et les vérifications de mise en service.

## Verdict avant mise en service du 7 décembre 2026

Branche `codex/sav-factures-prestashop`, révision locale `940372f`. Mise en service bloquée. La recette de SAV-2026-00004 avec HIRUMPG1 s’appuyait sur la boutique locale via un relais temporaire fermé depuis. Aucun accès de production utilisable en lecture n’a été trouvé dans les intégrations ou sessions ouvertes. La boutique cible, l’état de son webservice, la version installée et les droits réels restent non observés.

### Lecture des factures — À confirmer

- Le serveur Vercel doit joindre directement l’URL HTTPS canonique du webservice de la boutique (`/api`, sans redirection) via `PRESTASHOP_API_URL`. `PRESTASHOP_API_KEY` désigne la clé dédiée. Le lecteur demande uniquement `GET` sur `order_invoices`, `orders`, `customers`, `order_details` et `taxes`. La TVA automatique dépend de `taxes`. Le lecteur filtre sur le numéro, vérifie l’adresse du client et ne retient que les lignes de la facture.
- Dans le back-office PrestaShop, **Paramètres avancés → Webservice**, vérifier que le service est actif et que le compte de lecture est limité à ces cinq droits et à la boutique voulue. Dans **Vercel → projet SAV → Settings → Environment Variables → Production**, vérifier la cible et la présence de la clé dédiée. Utiliser une intégration autorisée pour le diagnostic depuis le déploiement, en limitant la restitution à l’hôte, à la boutique et aux méthodes autorisées. Sur une facture témoin explicitement autorisée, confirmer la référence imprimée, la correspondance e-mail et les lignes TTC/TVA, sans soumettre de dossier.

### Émission des bons via savvouchers — Bloqué

- `SHOP_CODE_CONNECTOR_URL` accepte une adresse HTTP sur la boucle locale du serveur. Le mode `preview-function` invoque `sav-voucher` via Supabase et est réservé à Vercel Preview. Le test confirme le refus HTTP 503 en production avant réservation pour ce mode. Une URL HTTPS distante est également refusée par le code actuel. La configuration seule ne fournit donc pas de relais distant utilisable depuis Vercel Production.
- Prévoir un relais serveur durable et authentifié, joignable depuis Vercel Production et compatible avec le SAV. Le relais doit transmettre le POST JSON à l’URL HTTPS canonique `/api/sav_vouchers?output_format=JSON` et restituer le statut et le JSON du module pour préserver les reprises. Dans **Modules → Gestionnaire de modules**, relever l’état actif de `savvouchers`, sa version attendue `1.3.1` et la compatibilité avec PrestaShop `8.2.x`, la surcharge `CartRule` et les modules effectivement installés. Dans **Paramètres avancés → Webservice**, vérifier un compte distinct, `POST` uniquement sur `sav_vouchers`, associé à une seule boutique. Le module refuse `GET` et `HEAD` sur cette ressource. La matrice des droits et les métadonnées peuvent être contrôlées en lecture. Elles ne prouvent pas le passage effectif du POST, son interprétation par le module ni l’application en panier. Rejouer ces étapes via le futur relais sur une copie isolée fidèle à la production, avec la référence actuellement imprimée par la boutique.

Sur une instance PrestaShop 8.2.8 neuve et isolée, module 1.3.1, le POST réel du banc avec un compte jetable limité à `sav_vouchers:POST` a créé un code. Le rejeu a rendu le même code. Le panier invité a vérifié le bénéficiaire et le reliquat. Les sept étapes natives, le contrat PHP et les 51 tests ciblés SAV ont réussi. L’essai natif a utilisé un sous-réseau dédié après l’échec de l’allocation Docker automatique. Le banc a été nettoyé. Aucun défaut d’exécution reproduit sur les parcours isolés et aucun changement applicatif. Le raccordement de production reste à réaliser.

- [Configuration Webservice PrestaShop](https://devdocs.prestashop-project.org/8/webservice/tutorials/creating-access/)
- [Variables d’environnement Vercel](https://vercel.com/docs/environment-variables/managing-environment-variables)

## Relais authentifié préparé en local le 7 décembre 2026

- Le SAV peut appeler le nouveau relais en HTTPS avec un jeton dédié. La clé Webservice limitée à `POST sav_vouchers` est portée par le relais seul. Le mode temporaire décrit dans le verdict de `940372f` reste réservé à la preview.
- La recette avec le vrai traitement SAV, PostgreSQL jetable et PrestaShop 8.2.8 a confirmé le refus des appels non authentifiés et l’émission unique après reprise d’une réponse perdue. Le panier invité a utilisé le bon de 19,90 € et son reliquat de 15,90 €. Les ressources de recette ont été nettoyées.
- Émission prête en recette isolée. Mise en service en attente de l’hébergement du relais, de son raccordement au SAV et du contrôle des droits et versions de la boutique cible. [Plan et preuves de recette](../../plan-relais-authentifie-bons.md)

## Émission HTTPS directe préparée en local le 7 décembre 2026

- Antho choisit l’appel direct depuis le SAV. Le mode `prestashop-direct` vise la même URL HTTPS que le lecteur et utilise une seconde clé, limitée à `POST sav_vouchers`. Le relais dédié reste disponible comme mode distinct.
- Sur la boutique jetable PrestaShop 8.2.8, le compte GET a pu lire les factures et a reçu 401 sur le POST. La reprise après une réponse perdue a retrouvé le même bon de 19,90 €. Le panier invité a utilisé 4 €, puis a appliqué le reliquat de 15,90 €.
- Mise en service en attente du contrôle du module et des droits de la boutique cible, de la configuration Vercel et d’un déploiement autorisé. [Plan et preuves de recette directe](../../plan-emission-prestashop-directe.md)

## Notes

- Decision: 2026-12-03 — Premier parcours témoin en 2.1, du dossier boutique affiché au refus d’émission par le serveur. Premier code consommable en panier en 2.2.
- Decision: 2026-12-03 — Conserver les quatre stories approuvées. Les corrections relevées en revue appartiennent à leur story ; aucun chantier de refonte distinct au découpage.

- Decision: 2026-12-03 — Antho approuve les quatre stories dans cet ordre. La story 2.1 utilise le résultat local de 1.3 et précède la mise en service du parcours boutique.
- Open question: Qui décide entre réduction et remboursement, et qui peut confirmer ce choix ? À trancher avant d’activer les actions.
- Open question: Quelle durée de validité et quelles conditions d’utilisation pour le code ? À préciser en 2.2.
- Open question: Dans quels cas et pour quel montant autoriser un remboursement partiel ? À préciser en 2.3.
