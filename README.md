# Goblin Wizard

Electron app for managing a Magic: The Gathering store inventory.

- **Import location CSVs:** select one or more ManaBox-format CSVs. Each card's Location is its **Binder Name** column; where that is blank, the file's name is used (`Trade Binder.csv` → Location "Trade Binder"). Re-importing replaces just the locations in the files, and several files for one location are combined. Duplicate rows are merged.
- **Collection view:** sort by any column, search, filter by location, set, rarity, finish, condition; group by location with per-collection totals; edit quantities inline.
- **Prices:** "Refresh prices" pulls Mana Pool's market price for each card by Scryfall ID (USD; foil and etched use Mana Pool's foil market price). When Mana Pool has no market price for a card, TCGplayer's (from Scryfall) is used and marked †. Showcase/borderless treatments and card pictures still come from Scryfall.
- **Mana Pool:** fetch seller orders, pick which to fulfil, get a **pull list** (sorted by location, flags shortfalls) and export it as CSV.
- **ManaBox sync:** ManaBox has no API, so the loop is: *Apply* shipped orders (subtracts stock, each order once) → *Export ManaBox CSV* → re-import in ManaBox. If an order is cancelled, *Put an order back* returns just that order's cards.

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

## API keys

Enter your Mana Pool email and token in the **Settings** tab, press Save, then Test connection. Nothing is read from environment variables or files you have to edit. Prices need no key: Mana Pool's price lookup and Scryfall are public.

## Releasing a Windows .exe and Mac .dmg

One *Release* workflow builds the Windows exe and the Mac dmg **in parallel** (two jobs), then a final job publishes a single GitHub Release with everything, only if both builds passed. From the Actions tab, *Run workflow* with a tag such as `v0.2.0` publishes that release; leave it empty for a dry run (artifacts only).

**Automatic (recommended).** Bump the version, tag and push:

    npm version patch          # or minor / major: updates package.json and creates the v0.1.1 tag
    git push --follow-tags

The *Release* workflow (`.github/workflows/release.yml`) then, on a Windows runner:
1. checks the tag matches `package.json`, runs the tests, then builds,
2. produces `GoblinWizard-<ver>-nsis.exe` (installer) and `GoblinWizard-<ver>-portable.exe`,
3. writes `SHA256SUMS.txt`,
4. generates release notes from the commits since the previous tag (grouped New / Fixed / Maintenance, with install help and a changelog link),
5. publishes a GitHub Release with the `.exe` files and notes attached. Tags containing `-` (e.g. `v0.2.0-beta.1`) are marked pre-release.

The same build also starts when you **publish a release in the GitHub UI** (a new tag created there works too). Only one build runs per tag.

Run it by hand from the Actions tab: from a branch it is a **dry run**; choose a `v*` tag in "Use workflow from" to build and attach files to that tag's release: it builds everything and keeps it as a downloadable artifact without publishing. If a step fails, the `build-diagnostics` artifact holds the builder logs.

Tip: start commit subjects with `feat:`, `fix:` or `chore:` and the notes sort themselves. `npm run notes -- v0.1.0` previews notes locally.

**Locally on Windows:** `npm run dist:win` (output in `release/`).

## Diagnostic log

The **Log** button in the top-right corner opens recent events, and **Download log** saves a full report as a text file. The log records app events, every Mana Pool / Scryfall request (method, path, status, timing; never credentials), imports, and every error with its stack trace. A red badge shows how many errors happened this session. Tokens, emails and your user folder are stripped automatically. Files are kept in the app's data folder under `logs/` (1 MB each, 3 rotated).

## Sharing the app (installing, updating, reporting problems)

**Install.** Download from the repository's *Releases* page: the installer (`GoblinWizard-<ver>-nsis.exe`) updates itself; the portable `.exe` runs without installing but cannot update itself (it will tell you when a new version exists and link to the download). Windows shows a SmartScreen warning because the app is not code-signed: choose **More info**, then **Run anyway**.

**Mac.** Download `GoblinWizard-<ver>-mac-arm64.dmg` (Apple Silicon: M1 and newer) or `-mac-x64.dmg` (Intel), open it and drag Goblin Wizard to Applications. The app is not notarized by Apple, so the first launch is blocked: right-click the app, choose **Open**, then **Open** again (or System Settings, Privacy & Security, **Open Anyway**). Mac copies do not install updates themselves: the app shows the update banner and **Open download page** takes you to the new dmg.

**Updates.** Installed copies check GitHub for a newer release when the app starts (turn off in Settings, Updates) and show a banner: **What's new**, **Download and install**, **Later**. After downloading, **Restart and install** finishes it. Nothing is downloaded without a click. The check only asks GitHub for the latest release; it sends no account, inventory or usage data. Releases need `latest.yml` and the `.blockmap` file attached, which the release workflow does. The first release you hand out must already contain the updater, so tag a release before giving the app to anyone.

**When something breaks.** The **Log** button (top-right) offers:
- **Download log**, a text file to send you,
- **Copy report**, the same text on the clipboard for pasting into a message,
- **Report on GitHub**, which opens a pre-filled issue (version, OS and the last errors only) in the browser to attach the log to.

Nothing is sent automatically. The log removes tokens, emails and the user folder, but can include location names and the names of cards that did not match an order.

Test hooks (environment variables, used by the end-to-end tests): `GW_MANAPOOL_BASE` points the Mana Pool client elsewhere, `GW_UPDATE_API` points the update check at another GitHub-API-shaped server.
