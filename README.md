# Goblin Wizard

Electron app for managing a Magic: The Gathering store inventory.

- **Import location CSVs:** select one or more ManaBox-format CSVs. Each file's name is stored as the Location of every card in it (`Trade Binder.csv` → Location "Trade Binder"). Re-importing a file replaces just that location. Duplicate rows are merged.
- **Collection view:** sort by any column, search, filter by location, set, rarity, finish, condition; group by location with per-collection totals; edit quantities inline.
- **Prices:** "Refresh prices" pulls market prices from Scryfall by Scryfall ID (USD, foil/etched aware).
- **Mana Pool:** fetch seller orders, pick which to fulfil, get a **pull list** (sorted by location, flags shortfalls) and export it as CSV.
- **ManaBox sync:** ManaBox has no API, so the loop is: *Apply* shipped orders (subtracts stock, each order once) → *Export ManaBox CSV* → re-import in ManaBox.

## Run

    npm install
    npm start
    npm test
    npm run dist     # installers via electron-builder

Data lives in Electron's userData folder (`collection.json`). The Mana Pool token is encrypted with the OS keychain via `safeStorage` when available.

## Mana Pool API

`src/main/manapool.js` follows the published OpenAPI spec (https://manapool.com/api/docs/v1/openapi.json): `X-ManaPool-Email` / `X-ManaPool-Access-Token` headers, cursor-paged `GET /seller/orders` (summaries only), then `GET /seller/orders/{id}` per order for line items. Sealed/unique products are counted but not treated as cards. Verified against the spec and a fake server in tests; not yet run against a live account.

## Icon

The pixel-art goblin wizard is defined in `assets/sprites.json` (16x16 grids, 5 variants A–E). `python3 tools/make-icons.py B` regenerates the header logo (`src/renderer/logo.png`) and the app/installer icon (`build/icon.png`, 512x512) for the chosen variant.
