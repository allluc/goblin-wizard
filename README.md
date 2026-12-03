# Goblin Wizard

Electron app for managing a Magic: The Gathering store inventory.

- **Import** a ManaBox CSV export (replace, or add to existing). Duplicate rows are merged.
- **Collection view:** sort by any column, search, filter by collection (binder/list), set, rarity, finish, condition; group by collection with per-collection totals; edit quantities inline.
- **Prices:** "Refresh prices" pulls market prices from Scryfall by Scryfall ID (USD, foil/etched aware).
- **Mana Pool:** fetch seller orders, pick which to fulfil, get a **pull list** (sorted by location, flags shortfalls) and export it as CSV.
- **ManaBox sync:** ManaBox has no API, so the loop is: *Apply* shipped orders (subtracts stock, each order once) → *Export ManaBox CSV* → re-import in ManaBox.

## Run

    npm install
    npm start
    npm test
    npm run dist     # installers via electron-builder

Data lives in Electron's userData folder (`collection.json`). The Mana Pool token is encrypted with the OS keychain via `safeStorage` when available.

## Mana Pool API caveat

`src/main/manapool.js` was written without access to the live API spec (the build environment couldn't reach manapool.com). Base URL, auth headers (`X-ManaPool-Email`, `X-ManaPool-Access-Token`), the `/seller/orders` path, pagination params and field names are best guesses and parsed defensively. Check them against https://manapool.com/api/docs and adjust that one file if needed; `test/app.test.js` has a fixture to update.

## Releasing a Windows .exe

    npm run dist:win     # or: npm run release (runs tests first)

Outputs to `release/`: an NSIS installer (`Goblin Wizard-<ver>-nsis.exe`) and a no-install portable build (`…-portable.exe`).
Building on Windows is the most reliable; on Linux/macOS electron-builder needs Wine.

Or let CI do it: push a tag (`git tag v0.1.0 && git push --tags`) and `.github/workflows/release.yml` builds on a Windows runner and attaches the .exe files to a GitHub Release.

## API keys

Enter your Mana Pool email and token in the **Settings** tab, press Save, then Test connection. Nothing is read from env vars or files you have to edit. Scryfall prices need no key.
