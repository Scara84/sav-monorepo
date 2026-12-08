---
title: Émettre les bons directement en HTTPS depuis le SAV
type: feature
created: '2026-12-07'
status: built
baseline_revision: e1926a8796bfbe07075dd2a2f1388c40f6341654
risk: high
review: quick
lenses_ran: [quick]
---

## Objectif

Le SAV appelle directement le webservice de la même boutique que son lecteur de factures. Le mode explicite `SHOP_CODE_CONNECTOR_URL=prestashop-direct` utilise `PRESTASHOP_API_URL` et une clé d’émission distincte, `SHOP_CODE_PRESTASHOP_API_KEY`.

## Périmètre

- `client/api/_lib/shop-compensation/connector.ts` et `code-handler.ts` ajoutent le POST Basic Auth de serveur à serveur vers `/api/sav_vouchers?output_format=JSON`. Seule une base HTTPS sans identifiants, paramètres ni fragment est admise. Une clé d’émission identique à la clé de lecture est refusée. Les redirections restent interdites.
- Les modes de relais existants restent disponibles. La gestion de la réservation, du refus certifié et de la reprise est commune aux différents transports.
- Le banc `client/tests/integration/shop-compensation/run.py` réutilise la boutique native jetable et PostgreSQL privé. Un contrôle compare les droits distincts des comptes de recette et vérifie l’application du bon dans le panier.
- La configuration est documentée dans `integrations/prestashop/compensation.md`. Les manipulations de production et le déploiement restent hors de ce travail.

## Critères d’acceptation

- Avec l’URL HTTPS de la boutique et la clé autorisée pour le seul `POST sav_vouchers`, le vrai handler SAV émet un bon natif, le confirme en base et le bénéficiaire l’utilise en panier.
- Lorsqu’une réponse d’émission est perdue, une reprise retrouve le même code. La boutique et le SAV conservent une seule émission pour la réservation.
- Une clé manquante ou identique à la clé de lecture, ou une cible HTTP, entraîne un refus avant la réservation. Une clé de lecture dédiée ne peut pas émettre de bon sur le banc.

## Revue et recette

- La revue a imposé un HTTP 200 exact pour confirmer un bon et un corps amont de 4 Kio maximum en mode direct. Les réponses incertaines laissent la même réservation reprenable. Les tests ajoutés couvrent le 202 et le dépassement de taille sur une confirmation ou un refus.
- `python3 client/tests/integration/shop-compensation/run.py --native-direct --subnet 10.245.249.0/28` a réussi. Le SAV réel a utilisé PostgreSQL jetable et appelé le module natif `savvouchers` 1.3.1 sur PrestaShop 8.2.8 en HTTPS. Les 42 tests Vitest, les 4 contrôles SQL et les contrôles du panier sont passés.
- La clé de lecture a reçu 200 en lecture et 401 sur le POST. La clé absente ou commune et l’URL HTTP sont refusées avant réservation. Après la perte simulée de la réponse réelle, le SAV a repris la même réservation et récupéré le même code. Une seule règle a été créée. Un panier invité a utilisé 4 € sur 19,90 €, puis a appliqué le reliquat de 15,90 €.
- La recette avec relais, les tests du relais et le contrôle TypeScript ont aussi réussi. Les ressources jetables ont été nettoyées et aucun courriel n’a été envoyé.
