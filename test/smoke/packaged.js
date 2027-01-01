#!/usr/bin/env node
'use strict';
// Smoke test for a BUILT app (not run by `npm test`). Launches the executable, drives the real UI and checks it works.
// The release workflow runs it on the Windows and Mac builds; if it fails, nothing is published.
//   node test/smoke/packaged.js --exe <path> [--arg <electron arg>]... [--expect-mode auto|manual|any] [--shot file.png]
const { _electron: electron } = require('playwright-core');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const argv = process.argv.slice(2), opt = { arg: [], 'expect-mode': 'any' };
for (let i = 0; i < argv.length; i += 2) { const k = argv[i].replace(/^--/, ''); if (k === 'arg') opt.arg.push(argv[i + 1]); else opt[k] = argv[i + 1]; }
if (!opt.exe) { console.error('--exe is required'); process.exit(2); }
const pkg = require(path.join(process.cwd(), 'package.json'));
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'}: ${msg}`); if (!ok) failed++; };

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-smoke-'));
  fs.writeFileSync(path.join(tmp, 'Smoke Binder.csv'),
    'Binder Name,Binder Type,Name,Set code,Set name,Collector number,Foil,Rarity,Quantity,ManaBox ID,Scryfall ID,Purchase price,Misprint,Altered,Condition,Language,Purchase price currency\n' +
    'Trade Box,binder,Sol Ring,c21,Commander 2021,263,normal,uncommon,2,1,4cbc6901-6a4a-4d0a-83ea-7eefa3b35021,1.5,false,false,near_mint,en,USD\n' +
    ',binder,Arcane Signet,c21,Commander 2021,234,normal,common,1,2,,0.5,false,false,near_mint,en,USD\n');
  const app = await electron.launch({ executablePath: opt.exe, args: [...opt.arg, '--user-data-dir=' + path.join(tmp, 'ud')], timeout: 60000 });
  try {
    const page = await app.firstWindow(); await page.setViewportSize({ width: 1280, height: 760 });
    await page.waitForSelector('#log-btn', { timeout: 30000 });
    check((await page.title()) === 'Goblin Wizard', 'window title is "Goblin Wizard"');
    check(await page.locator('#log-btn').isVisible(), 'Log button is visible');
    check(await page.evaluate(() => { const i = document.querySelector('img.logo'); return i && i.complete && i.naturalWidth === 16; }), 'pixel-art logo loaded');
    check(await page.evaluate(() => typeof window.api?.listCards === 'function'), 'preload bridge (window.api) is present');

    await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, path.join(tmp, 'Smoke Binder.csv'));
    await page.click('#import-locations'); await page.waitForSelector('#locations li:nth-child(3)', { timeout: 15000 });
    const placed = await page.evaluate(async () => Object.fromEntries((await window.api.listCards()).map((c) => [c.name, c.binder])));
    check(placed['Sol Ring'] === 'Trade Box', 'CSV import: location taken from the Binder Name column');
    check(placed['Arcane Signet'] === 'Smoke Binder', 'CSV import: a blank Binder Name falls back to the file name');
    const listed = (await page.locator('#grid tbody tr').allInnerTexts()).join();
    check(listed.includes('Sol Ring') && listed.includes('Arcane Signet'), 'imported cards are listed');

    await page.click('nav button[data-tab=settings]');
    check((await page.locator('#app-version').innerText()) === 'v' + pkg.version, `version shown in Settings is v${pkg.version}`);
    const st = await page.evaluate(() => window.api.updateState());
    console.log(`info: update mode=${st.mode}, status=${st.status}`);
    if (opt['expect-mode'] !== 'any') check(st.mode === opt['expect-mode'], `updater mode is "${opt['expect-mode']}"`);
    await page.screenshot({ path: opt.shot || path.join(tmp, 'shot.png') });

    const out = path.join(tmp, 'log.txt');
    await app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, out);
    await page.click('#log-btn'); await page.waitForSelector('#logmodal[open]'); await page.click('#log-download');
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /Log saved/.test(t.textContent)), null, { timeout: 15000 });
    const log = fs.readFileSync(out, 'utf8');
    check(/Goblin Wizard diagnostic log/.test(log) && /Inventory:\s+2 rows, 2 locations/.test(log), 'log download works and reports the inventory');
    console.log('info: ' + (log.match(/^(App|Electron|System|Install):.*$/gm) || []).join(' | '));
  } catch (e) { console.log('FAIL: ' + e.message); failed++; }
  finally { await app.close().catch(() => {}); }
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})();
