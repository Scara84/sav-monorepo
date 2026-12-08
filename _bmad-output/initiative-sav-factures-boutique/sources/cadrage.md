# Cadrage du 3 décembre 2026

## Demande

Antho souhaite conserver le formulaire numéro de facture et adresse e-mail. Une commande groupée relève de Pennylane, une commande individuelle de PrestaShop. Le numéro détermine la source. Le client choisit ses produits puis déclare son SAV au même endroit.

## Connaissances vérifiées

- Le formulaire client/src/features/sav/views/Home.vue et le serveur client/api/invoices.ts reconnaissent actuellement le format Pennylane F-AAAA suivi d’un tiret et de 1 à 8 chiffres. Le serveur compare l’adresse e-mail avant de retourner la facture.
- La copie de la boutique PrestaShop 8.2.8 configure les préfixes #FA en français et #IN en anglais. Le webservice est activé dans cette copie. L’activation, les permissions et le rendu des numéros en production restent à vérifier.
- Le numéro imprimé inclut un préfixe. L’API expose un numéro de facture et le lien à la commande. Les lignes portent un identifiant de facture. Une commande pouvant comporter plusieurs factures, la preuve locale doit comparer les produits à ceux de la facture choisie.
- La soumission dans client/src/features/sav/components/WebhookItemsList.vue interprète customer.id comme un identifiant Pennylane. La capture actuelle peut retrouver le membre par e-mail. Le test doit couvrir un acheteur présent dans les deux circuits et contrôler le rattachement du dossier.
- L’import des conversations étudié initialement correspond à une autre entrée. Ici le client initie une demande à partir de sa facture. Le parcours de recherche ne nécessite aucune écriture boutique.

## Références PrestaShop

- [Factures](https://devdocs.prestashop-project.org/8/webservice/resources/order_invoices/)
- [Lignes de commande](https://devdocs.prestashop-project.org/8/webservice/resources/order_details/)
