---
title: Relais authentifié pour les bons PrestaShop
type: feature
created: '2026-12-07'
status: built
baseline_revision: 940372f208aef0b6337628da5fd5ee9380d69dca
risk: high
review: quick
lenses_ran: [quick]
---

## Objectif

Permettre au SAV d’utiliser un relais durable et authentifié pour appeler la ressource PrestaShop d’émission. Vérifier la chaîne sur un dossier fictif et une boutique jetable.

## Périmètre

- `client/api/_lib/shop-compensation/connector.ts` et `code-handler.ts` valident le nouveau raccordement HTTPS et transmettent le jeton du relais. Le traitement d’une réservation et son identifiant de reprise restent communs à tous les modes.
- `integrations/prestashop/voucher-relay.mjs` expose uniquement `POST /sav-vouchers`. Le relais authentifie le SAV, contacte un webservice PrestaShop HTTPS configuré au démarrage et détient seul la clé dédiée à `sav_vouchers:POST`. Les refus définitifs et réponses incertaines restent distingués.
- Les tests unitaires valident la configuration et les en-têtes. Les bancs natifs et SQL sont réutilisés pour vérifier le vrai POST, une reprise et la consommation en panier sur données fictives.
- `integrations/prestashop/compensation.md` décrit les réglages et les deux identités techniques. Toute opération distante reste hors de la tâche.

## Critères d’acceptation

- Étant donné un relais HTTPS et les droits minimaux, une réservation SAV confirmée reçoit un code PrestaShop enregistré et utilisable en panier.
- Étant donné un appel sans jeton correct, le relais refuse avant de joindre la boutique. Une redirection ou une réponse incertaine laisse la réservation reprenable. Une reprise retrouve le même bon.
- Les modes de recette existants passent leurs tests. La recette crée uniquement des ressources et données jetables.

## Vérification

- `node --test integrations/prestashop/tests/voucher-relay.test.mjs` vérifie les refus, la requête transmise et le résultat retourné par le relais.
- `python3 client/tests/integration/shop-compensation/run.py --native-relay` vérifie les RPC PostgreSQL, le serveur SAV, les deux liaisons HTTPS, le module et le panier sur une instance isolée. L’option `--subnet` permet d’utiliser un réseau privé libre si les plages automatiques Docker sont saturées.
- `vue-tsc --noEmit` depuis `client` vérifie le contrat TypeScript.

## Revue

- Le démarrage refuse désormais les ports vides, aléatoires ou hors plage. Cinq réglages invalides ont été contrôlés.
- Un contrôle HTTPS isolé supplémentaire a confirmé le refus d’une redirection 307 sans atteindre sa destination et l’arrêt à six secondes devant un corps amont suspendu. Le relais rend HTTP 502 dans les deux cas.

## Résultat de recette

- 30 tests Vitest, dont le trajet vrai handler SAV, PostgreSQL migré, relais HTTPS, PrestaShop 8.2.8 en HTTPS avec `savvouchers` 1.3.1. Quatre contrôles SQL, deux tests du relais et sept étapes du banc natif d’origine ont réussi. Contrôle TypeScript réussi.
- Deux appels sans jeton valide ont reçu 401. Après la perte de la réponse à une émission réelle du banc, le SAV a reçu 503. La reprise a confirmé la même réservation et le même code de 19,90 €. Une seule règle a été créée. Un panier invité a consommé 4 € et généré un reliquat de 15,90 €. Une autre adresse a été refusée.
- Aucune notification envoyée. Ressources jetables nettoyées. Déploiement et contrôle des accès de production restent ouverts.
