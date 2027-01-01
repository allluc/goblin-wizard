#!/usr/bin/env node
'use strict';
// Data-loss checks in the real app, on temporary data with a local stand-in for Mana Pool (not run by `npm test`).
//   node test/smoke/data-safety.js
const { _electron: electron } = require('playwright-core');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '../..'), exe = require('electron');
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'}: ${msg}`); if (!ok) failed++; };
const card = (i) => ({ id: 'r' + i, binder: 'Big', binderType: 'binder', name: 'Card ' + i, setCode: 'abc', setName: '', number: String(i), finish: 'normal', rarity: 'rare', qty: 3, scryfallId: 's' + i, misprint: false, altered: false, condition: 'near_mint', language: 'en', price: 1, treatment: [], images: [] });

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-safety-')), ud = path.join(tmp, 'ud'), file = path.join(ud, 'collection.json');
  fs.mkdirSync(ud);
  fs.writeFileSync(file, JSON.stringify({ cards: [1, 2, 3, 4].map(card), appliedOrders: [], settings: { email: 't@example.test', token: 'dummy', encrypted: false } }));
  const order = { id: 'o1', label: 'o1', created_at: new Date().toISOString(), latest_fulfillment_status: null, items: [{ quantity: 1, product: { single: { name: 'Card 1', set: 'ABC', number: '1', scryfall_id: 's1', finish_id: 'NF', condition_id: 'NM', language_id: 'EN' } } }] };
  const srv = http.createServer((q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(/orders\/o1/.test(q.url) ? { order } : { orders: [order], pagination: {} })); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const env = { ...process.env, GW_MANAPOOL_BASE: `http://127.0.0.1:${srv.address().port}` }; delete env.ELECTRON_RUN_AS_NODE;
  const args = [ROOT, '--user-data-dir=' + ud, '--use-mock-keychain'];
  // Answers the startup question with the given button, and records what was asked.
  const stub = path.join(tmp, 'stub.js'), asked = path.join(tmp, 'asked.json');
  fs.writeFileSync(stub, `const { dialog } = require('electron'); dialog.showMessageBoxSync = (o) => { require('fs').writeFileSync(${JSON.stringify(asked)}, JSON.stringify(o)); return o.buttons.indexOf(process.env.GW_ANSWER); };`);
  // Runs the app until it exits by itself; null if it is still running after 20 s.
  const runToExit = (extra, e = {}) => new Promise((res) => {
    const p = spawn(exe, [...extra, ...args], { env: { ...env, ...e }, stdio: 'ignore' });
    const t = setTimeout(() => { p.kill(); res(null); }, 20000);
    p.on('exit', (code) => { clearTimeout(t); res(code); });
  });
  const api = (pg, fn, arg) => pg.evaluate(fn, arg);
  const snaps = (pg) => api(pg, () => window.api.listSnapshots());
  let app;
  try {
    app = await electron.launch({ executablePath: exe, args, env });
    let pg = await app.firstWindow(); pg.setDefaultTimeout(8000); pg.on('dialog', (d) => d.accept()); await pg.waitForSelector('#grid tbody tr');

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
    check(await runToExit([]) === 0, 'a second copy closes by itself');
    await pg.waitForTimeout(800);
    check(await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows(); return w.length === 1 && !w[0].isMinimized(); }), 'and the open window comes back');

    await pg.click('nav button[data-tab=orders]'); await pg.click('#fetch-orders'); await pg.waitForSelector('.pick');
    await pg.click('#sel-all'); await pg.click('#apply-orders'); await pg.waitForTimeout(500);
    let s = await snaps(pg);
    check(s.length === 1 && s[0].kind === 'orders' && s[0].copies === 12, 'removing orders saves the inventory from before');
    await api(pg, (id) => window.api.restoreSnapshot(id), s[0].id);
    check((await api(pg, () => window.api.listCards())).reduce((n, c) => n + c.qty, 0) === 12, 'and restoring it undoes the removal');

    await api(pg, () => window.api.removeCards(['r4'])); await api(pg, () => window.api.moveCards(['r3'], 'Shelf'));
    s = (await snaps(pg)).filter((x) => x.kind === 'edit');
    check(s.length === 2 && s[0].copies === 9 && s[1].copies === 12, 'delete and move each save a snapshot first');
    await api(pg, async () => { await window.api.removeCards(['nope']); await window.api.moveCards([], 'Shelf'); });
    check((await snaps(pg)).filter((x) => x.kind === 'edit').length === 2, 'an edit that changes nothing saves none');

    const H = 'Binder Name,Name,Set code,Collector number,Foil,Quantity\n', a = path.join(tmp, 'a.csv'), b = path.join(tmp, 'b.csv');
    fs.writeFileSync(a, H + 'Big,Alpha,abc,901,normal,1\n'); fs.writeFileSync(b, H + 'Big,Beta,abc,902,normal,1\n');
    await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: f }); }, [a, b]);
    await pg.click('nav button[data-tab=collection]'); await pg.click('#import-locations'); await pg.waitForSelector('.toast:has-text("from 2 files")');
    check((await api(pg, () => window.api.listCards())).filter((c) => c.binder === 'Big').map((c) => c.name).join() === 'Alpha,Beta', 'two files for one location are both kept');
    s = await snaps(pg);
    check(s.some((x) => x.kind === 'edit' && /^Before uploading/.test(x.label) && x.copies === 9) && s.some((x) => x.kind === 'import' && x.copies === 5), 'an upload saves the inventory from before and after');
    await pg.click('nav button[data-tab=snapshots]');
    const list = (await pg.innerText('#snap-list')).toLowerCase();
    check(list.includes('before removing orders') && list.includes('before uploads, moves'), 'the Snapshots tab lists the new kinds');
    await app.close(); app = null;

    const bad = fs.readFileSync(file, 'utf8').slice(0, 200);
    fs.writeFileSync(file, bad);
    check(await runToExit(['-r', stub], { GW_ANSWER: 'Quit' }) === 0 && fs.readFileSync(file, 'utf8') === bad, 'damaged inventory: Quit leaves the file untouched');
    check(JSON.parse(fs.readFileSync(asked)).buttons.join() === 'Restore snapshot,Start empty,Quit', 'damaged inventory: the newest snapshot is offered');
    app = await electron.launch({ executablePath: exe, args: ['-r', stub, ...args], env: { ...env, GW_ANSWER: 'Restore snapshot' } });
    pg = await app.firstWindow(); pg.setDefaultTimeout(8000); await pg.waitForSelector('#grid tbody tr');
    check((await api(pg, () => window.api.listCards())).reduce((n, c) => n + c.qty, 0) === 5, 'damaged inventory: Restore brings the cards back');
    const kept = fs.readdirSync(ud).filter((f) => f.startsWith('collection.damaged-'));
    check(kept.length === 1 && fs.readFileSync(path.join(ud, kept[0]), 'utf8') === bad, 'damaged inventory: the damaged file is kept');
  } catch (e) { console.log('FAIL: ' + e.message); failed++; }
  finally { if (app) await app.close().catch(() => {}); srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})();
