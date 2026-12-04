# Compenser un SAV boutique

## Remboursement manuel

Le gestionnaire assigné ou un administrateur ouvre le paiement d’origine dans Stripe, vérifie la commande et le montant TTC arbitré, puis effectue le remboursement. Quand Stripe affiche le remboursement comme réussi, l’opérateur copie sa référence `re_…` dans le SAV et atteste le montant affiché. La confirmation valide le dossier et déclenche l’envoi du justificatif PDF à l’adresse de commande. La clôture est disponible après remise au serveur de courrier.

Sur Vercel, conserver le mode de recette par défaut pour les essais. Les PDF et les courriels y portent la mention de simulation. Pour un environnement où les opérateurs attestent des remboursements réels, la variable serveur `SHOP_MANUAL_REFUND_MODE=live` active les justificatifs réels. La confirmation manuelle utilise la base du SAV et la messagerie transactionnelle du projet. Elle fonctionne sans clé Stripe, sans n8n et sans connexion au paiement PrestaShop.

Pour un ancien dossier dont l’adresse de commande ne peut pas être établie, la fiche signale l’inéligibilité avant la confirmation. Si la messagerie est temporairement indisponible après confirmation, le dossier reste validé. Utiliser **Actualiser l’envoi** pour consulter son état après la reprise.

## Bons de réduction

Installer le module `savvouchers` sur la boutique de recette. Le lecteur de factures et la création de bons utilisent des autorisations distinctes. `SHOP_CODE_CONNECTOR_URL` désigne le relais local qui transmet le POST JSON à la ressource PrestaShop `sav_vouchers` et restitue son statut et son JSON. Accorder uniquement le POST sur cette ressource pour cette connexion.

## Anciens remboursements automatiques de test

La fiche conserve le suivi des opérations déjà enregistrées. Pour actualiser un état historique disposant d’une référence Stripe, `STRIPE_TEST_CONNECTOR_URL` peut pointer vers le relais local de la sandbox d’origine. Ce parcours relit la charge et le remboursement ; le relais renvoie les champs prévus par le client et l’en-tête `X-SAV-Stripe-Projection: refund-test-v1`. Une opération historique au résultat incertain doit être rapprochée avant de choisir une autre compensation.
