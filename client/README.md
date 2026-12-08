# Vue SAV Application

Application de gestion des demandes SAV avec export Excel et intégration OneDrive.

## Structure du projet

```
api/                # Fonctions serverless Vercel (MSAL + Graph)
├── _lib/           # graph, onedrive, auth, sanitize, mime
├── upload-session.js       # POST — négocie une upload session OneDrive
└── folder-share-link.js    # POST — crée un lien de partage dossier

src/
├── assets/           # Ressources statiques (images, polices, etc.)
├── components/       # Composants génériques réutilisables
│   ├── atoms/       # Atomes (boutons, inputs, etc.)
│   ├── molecules/   # Molécules (composés d'atomes)
│   └── organisms/   # Organismes (composés de molécules et/ou atomes)
├── composables/     # Fonctions de composition réutilisables
├── features/        # Fonctionnalités de l'application
│   └── sav/         # Fonctionnalité SAV
│       ├── components/  # Composants spécifiques à la fonctionnalité
│       ├── composables/ # Logique de composition spécifique
│       ├── services/    # Services métier
│       └── views/       # Vues de la fonctionnalité
├── router/          # Configuration du routeur
├── stores/          # Gestion d'état (Pinia)
├── styles/          # Fichiers de style globaux
└── utils/           # Utilitaires et helpers

tests/              # Tests
├── unit/           # Tests unitaires (inclut tests/unit/api/* pour les serverless)
└── e2e/            # Tests end-to-end
```

## Configuration requise

- Node.js 16+
- npm 8+

## Diagnostic local kDrive

Dans `client/.env.local` (ignoré par Git), renseignez `KDRIVE_TOKEN` avec un jeton autorisé pour le scope `drive` et `KDRIVE_ID` avec l’identifiant numérique du drive. Les variables déjà exportées dans le terminal ont priorité. Utilisez Node.js 22 et lancez depuis `client/` :

```bash
npm run check:kdrive
```

La commande vérifie le drive, sa racine logique et chaque dossier du chemin `04_SUIVI_COMMANDE/03_FACTURE/FRANCAIS`. Elle affiche l’identifiant de FRANCAIS dès que son accès est confirmé, y compris si le contrôle du témoin échoue ensuite. Elle affiche la première étape en échec et retourne le code 1. Pour retrouver FRANCAIS sous « Dossiers de l’organisation » sans connaître son ID, lancez `KDRIVE_ORGANIZATION=1 npm run check:kdrive` depuis `client/`, en laissant `KDRIVE_FRANCAIS_ID` vide. La commande identifie l’espace commun parmi les enfants de la racine avant de vérifier les trois noms et leurs parents. Si vous connaissez déjà l’ID exact de FRANCAIS, renseignez plutôt `KDRIVE_FRANCAIS_ID` avec le numéro final de son URL. Le diagnostic remonte alors les trois dossiers par leurs identifiants et vérifie que leur espace parent est celui de l’organisation.

Pour vérifier aussi le téléchargement, ajoutez `KDRIVE_WITNESS_ID` et `KDRIVE_WITNESS_SHA256`. Choisissez un petit fichier autorisé sous FRANCAIS et calculez son empreinte sur une copie de confiance avec `shasum -a 256 chemin/du/fichier`. Le diagnostic vérifie les parents du témoin (jusqu’à 32 dossiers intermédiaires), puis calcule l’empreinte en mémoire, sans enregistrer le fichier. Il refuse les redirections et limite le témoin à 1 Mio, chaque réponse de métadonnées à 256 Kio et le diagnostic entier à 30 secondes.

## Installation

```bash
# Installer les dépendances
npm install

# Démarrer le serveur de développement
npm run dev

# Compiler pour la production
npm run build

# Lancer les tests unitaires
npm run test:unit

# Lancer les tests E2E
npm run test:e2e
```

## Variables d'environnement

Créez un fichier `.env` à la racine du projet en partant de [`.env.example`](.env.example) (référence exhaustive maintenue à jour). Variables minimales pour démarrer :

```env
VITE_API_KEY=...                # envoyée en X-API-Key aux routes /api/*
VITE_SUPABASE_URL=...           # projet Supabase
VITE_SUPABASE_PUBLISHABLE_KEY=...
```

Remplissage automatique du fichier SAV fournisseur OneDrive :

```env
SUPPLIER_CLAIM_ONEDRIVE_SHARE_URL=...     # lien de partage du classeur cible
SUPPLIER_CLAIM_ONEDRIVE_WORKSHEET=SUIVI_SAV
```

> Note historique (Story 5.7 — cutover 2026-04-28) : les variables `VITE_WEBHOOK_URL` et `VITE_WEBHOOK_URL_DATA_SAV` ont été retirées avec la suppression du flow Make.com. Le SPA appelle désormais `/api/webhooks/capture` directement (même origine) avec un JWT capture-token.

Détails complets : [docs/development-guide-client.md](../docs/development-guide-client.md) et [docs/api-contracts-vercel.md](../docs/api-contracts-vercel.md).

## Bonnes pratiques

Consultez le fichier `VUE_BEST_PRACTICES.md` pour les directives de développement.

## Gestion des dépendances — cas particuliers

### xlsx (SheetJS) — CDN, pas npm registry

**Pourquoi `xlsx` n'est pas sur npm.** SheetJS a quitté le registry npm en 2023. La version corrigée (≥0.20.3 — fermeture CVE prototype pollution GHSA-4r6h-8v6p-xvw6 et ReDoS GHSA-5pgg-2g8v-p4x9) n'est disponible que sur leur CDN officiel.

`package.json` reference :

```json
"xlsx": "https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz"
```

**Pour bumper xlsx** (nouvelle version SheetJS) :

```bash
npm install https://cdn.sheetjs.com/xlsx-X.Y.Z/xlsx-X.Y.Z.tgz
```

Remplacer `X.Y.Z` par la version cible. Préférer un pin explicite (pas `xlsx-latest.tgz`) pour l'auditabilité (DN-1, PATTERN-H17-A).

**CI gate** : `scripts/security/check-xlsx-version.mjs` — exit 1 si version installée < 0.20.3 ou si `package.json` ne pointe pas vers `cdn.sheetjs.com`.

```bash
node scripts/security/check-xlsx-version.mjs
```

`npm audit` n'affiche **pas** les CVE xlsx après la migration CDN (le registry npm ne connaît pas la version CDN — c'est attendu et documenté). Le gate ci-dessus est le contrôle compensatoire (story h-17, DN-3).

### Recherche des factures boutique

Configurer côté serveur `PRESTASHOP_API_URL` avec l’URL HTTPS du webservice
(chemin `/api`) et `PRESTASHOP_API_KEY` avec une clé autorisant uniquement
GET sur `order_invoices`, `orders`, `customers`, `order_details` et `taxes`. La TVA utilise la taxe associée à la ligne et ses totaux HT/TTC. Si le taux reste indéterminé, le gestionnaire peut le compléter sur justificatif.
HTTP est accepté uniquement sur 127.0.0.1 ou [::1] en développement ou test
local (`NODE_ENV=development` ou `test`). Les redirections sont refusées.
