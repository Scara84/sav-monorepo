# Compenser un SAV boutique

## Remboursement manuel

Le gestionnaire assigné ou un administrateur ouvre le paiement d’origine dans Stripe, vérifie la commande et le montant TTC arbitré, puis effectue le remboursement. Quand Stripe affiche le remboursement comme réussi, l’opérateur copie sa référence `re_…` dans le SAV et atteste le montant affiché. La confirmation valide le dossier et déclenche l’envoi du justificatif PDF à l’adresse de commande. La clôture est disponible après remise au serveur de courrier.

Sur Vercel, conserver le mode de recette par défaut pour les essais. Les PDF et les courriels y portent la mention de simulation. Pour un environnement où les opérateurs attestent des remboursements réels, la variable serveur `SHOP_MANUAL_REFUND_MODE=live` active les justificatifs réels. La confirmation manuelle utilise la base du SAV et la messagerie transactionnelle du projet. Elle fonctionne sans clé Stripe, sans n8n et sans connexion au paiement PrestaShop.

Pour un ancien dossier dont l’adresse de commande ne peut pas être établie, la fiche signale l’inéligibilité avant la confirmation. Si la messagerie est temporairement indisponible après confirmation, le dossier reste validé. Utiliser **Actualiser l’envoi** pour consulter son état après la reprise.

## Bons de réduction

Le SAV transmet chaque réservation à un relais serveur dédié. Le relais utilise un compte Webservice propre, associé à une seule boutique, avec le seul droit `POST` sur `sav_vouchers`. Le lecteur de factures conserve son compte distinct.

| Serveur | Variable | Réglage |
| --- | --- | --- |
| SAV | `SHOP_CODE_CONNECTOR_URL` | URL HTTPS du relais, chemin exact `/sav-vouchers` |
| SAV et relais | `SHOP_CODE_RELAY_TOKEN` | Même jeton aléatoire dédié, au moins 32 octets encodés en base64url, injecté par le gestionnaire de secrets de chaque hébergeur |
| Relais | `SHOP_VOUCHER_PRESTASHOP_API_URL` | URL HTTPS canonique du webservice de la boutique, terminée par `/api` |
| Relais | `SHOP_VOUCHER_PRESTASHOP_KEY` | Clé PrestaShop dédiée à l’émission |
| Relais | `PORT` | Port HTTP interne fourni par l’hébergeur, `8080` par défaut |

Préparer le compte dans **PrestaShop → Paramètres avancés → Webservice** et contrôler le module dans **Modules → Gestionnaire de modules**. Exécuter `node integrations/prestashop/voucher-relay.mjs` avec Node.js 22 derrière le frontal HTTPS de l’hébergeur. Réserver le port HTTP aux échanges avec ce frontal, qui transmet l’en-tête `Authorization` et écarte les corps de demande et cet en-tête des journaux. Configurer le SAV dans **Vercel → projet SAV → Settings → Environment Variables**. Chaque environnement doit avoir sa propre boutique et ses propres identifiants. Le processus du relais échoue au démarrage si sa configuration est invalide.

Le relais accepte le `POST` JSON uniquement avec le jeton du SAV et vise une seule URL PrestaShop configurée. Il refuse les redirections, renvoie uniquement le code confirmé ou le refus explicite `22001`, et signale les autres réponses comme incertaines. En cas d’interruption le SAV reprend la même réservation et le module restitue le même code. Le mode de recette avec relais HTTP en boucle locale et le mode `preview-function` restent disponibles.

## Anciens remboursements automatiques de test

La fiche conserve le suivi des opérations déjà enregistrées. Pour actualiser un état historique disposant d’une référence Stripe, `STRIPE_TEST_CONNECTOR_URL` peut pointer vers le relais local de la sandbox d’origine. Ce parcours relit la charge et le remboursement ; le relais renvoie les champs prévus par le client et l’en-tête `X-SAV-Stripe-Projection: refund-test-v1`. Une opération historique au résultat incertain doit être rapprochée avant de choisir une autre compensation.
