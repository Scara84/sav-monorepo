# Raccorder la compensation SAV en recette

Installer le module `savvouchers` sur une boutique de test. Utiliser trois connexions distinctes pour le lecteur de factures existant, la création de bons et la lecture du paiement d’origine. Les URL ci-dessous désignent des relais HTTP sur la boucle locale du serveur SAV. L’intégration qui héberge le relais assure l’authentification auprès du prestataire. Le navigateur et le serveur SAV ne reçoivent aucune clé prestataire.

| Paramètre du serveur SAV | Opération du relais |
|---|---|
| `SHOP_CODE_CONNECTOR_URL` | Transmettre le POST JSON à la ressource PrestaShop `sav_vouchers` et restituer son statut et son JSON. Accorder uniquement le POST sur cette ressource. |
| `SHOP_PAYMENT_CONNECTOR_URL` | Traduire le GET avec `?invoice_ref=%23IN000005` en GET PrestaShop `/api/sav_original_payments/IN000005?output_format=JSON`. Valider la forme de la référence et conserver le statut et le JSON. Accorder uniquement le GET sur cette ressource. |
| `STRIPE_TEST_CONNECTOR_URL` | URL de base d’un relais rattaché à une sandbox Stripe. Il doit lire les charges, intentions de paiement et remboursements et créer des remboursements. |

Le relais Stripe doit répondre avec l’en-tête `X-SAV-Stripe-Projection: refund-test-v1` et projeter uniquement les champs utilisés par le [client de remboursement](../../client/api/_lib/shop-compensation/stripe-refund-client.ts). Les données brutes Stripe peuvent contenir des secrets client. Pour les métadonnées, transmettre seulement `id_cart`, `id_order`, `order_reference` et `sav_operation_id`. Conserver les identifiants, montants en centimes, devises, états, pagination et marqueurs de mode test. Le POST `/v1/refunds` doit transmettre sans modification la clé d’idempotence, le montant, la charge et la métadonnée de réservation. Les permissions Stripe nécessaires portent sur les paiements et remboursements du seul environnement de test.

Pour actualiser un remboursement connu, le relais doit aussi servir les GET projetés de la charge et du remboursement à partir de leurs identifiants. Le gestionnaire peut actualiser un remboursement déjà confirmé si la banque renvoie ensuite les fonds. Cette action relit la référence conservée dans le dossier.

Après une erreur de transport, le SAV conserve la réservation. Un relais capable de fermer durablement une clé sans création peut retourner le certificat `SAV_STRIPE_REFUND_NOT_CREATED` avec `operation_id`, `charge`, `amount`, `currency: eur` et `livemode: false`. Cette preuve est acceptée sur un POST refusé avec HTTP 400 ou, après 23 heures, par lecture de `GET /sav-refund-closures/{operation_id}` avec HTTP 200. Une absence momentanée dans la liste des remboursements ne prouve pas cette fermeture. En l’absence de preuve, le montant reste réservé et la reprise continue de rechercher une référence existante.

Le dépôt fournit le module boutique et le client SAV. La recette intégrée utilise des relais locaux jetables. Le raccordement à la sandbox requiert une intégration autorisée qui respecte ce contrat et un hébergement permettant au SAV de joindre les relais. Vérifier la référence du remboursement sur le paiement Stripe de test avant toute mise en service.
