#!/usr/bin/env node
'use strict';
// Orders tab, inventory table, tax rate and price refresh in the real app, on temporary data with a local stand-in
// for Mana Pool (not run by `npm test`).
//   node test/smoke/orders-and-table.js
const { _electron: electron } = require('playwright-core');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');

const ROOT = path.join(__dirname, '../..');
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'}: ${msg}`); if (!ok) failed++; };
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const card = (i) => ({ id: 'r' + i, binder: 'Big', binderType: 'binder', name: 'Card ' + String(i).padStart(4, '0'), setCode: 'abc', setName: '', number: String(i), finish: 'normal', rarity: 'rare', qty: 3, scryfallId: uuid(i), misprint: false, altered: false, condition: 'near_mint', language: 'en', price: 1, treatment: i % 2 ? ['showcase'] : [], images: [] });

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-orders-')), ud = path.join(tmp, 'ud');
  fs.mkdirSync(ud);
  fs.writeFileSync(path.join(ud, 'collection.json'), JSON.stringify({ cards: Array.from({ length: 450 }, (_, i) => card(i + 1)), appliedOrders: [], settings: { email: 't@example.test', token: 'dummy', encrypted: false } }));
  const order = (id, n, status) => ({ id, label: id, created_at: new Date().toISOString(), latest_fulfillment_status: status, items: [{ quantity: 1, product: { single: { name: card(n).name, set: 'ABC', number: String(n), scryfall_id: uuid(n), finish_id: 'NF', condition_id: 'NM', language_id: 'EN' } } }] });
  const orders = [order('o1', 1, null), order('o2', 1, 'refunded'), order('o3', 3, null)];
  let batches = 0;
  const srv = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x'), one = u.pathname.match(/orders\/(\w+)$/);
    r.setHeader('content-type', 'application/json');
    if (u.pathname.endsWith('/products/singles')) { // the second batch of prices fails
      if (++batches > 1) { r.statusCode = 500; return r.end('{}'); }
      return r.end(JSON.stringify({ data: u.searchParams.getAll('scryfall_ids').map((id) => ({ scryfall_id: id, price_market: 250 })) }));
    }
    r.end(JSON.stringify(one ? { order: orders.find((o) => o.id === one[1]) } : { orders, pagination: {} }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const env = { ...process.env, GW_MANAPOOL_BASE: `http://127.0.0.1:${srv.address().port}` }; delete env.ELECTRON_RUN_AS_NODE;
  let app;
  try {
    app = await electron.launch({ executablePath: require('electron'), args: [ROOT, '--user-data-dir=' + ud, '--use-mock-keychain'], env });
    const pg = await app.firstWindow(); pg.setDefaultTimeout(8000);
    const asked = []; pg.on('dialog', (d) => { asked.push(d.message()); d.accept(); });
    const qty = (name) => pg.evaluate(async (n) => (await window.api.listCards()).find((c) => c.name === n).qty, name);
    await pg.waitForSelector('#grid tbody tr');

    await pg.click('#next');
    const edit = async () => { const q = pg.locator('input.qty').first(); await q.fill('2'); await q.press('Tab'); await pg.waitForTimeout(300); };
    await edit();
    check((await pg.innerText('#pager')).includes('Page 2 of 3'), 'editing a quantity stays on the page');
    await pg.selectOption('#f-finish', 't:showcase'); await edit();
    check(await pg.inputValue('#f-finish') === 't:showcase', 'and keeps the showcase filter');
    await pg.selectOption('#f-finish', '');

    await pg.click('nav button[data-tab=orders]'); await pg.click('#fetch-orders'); await pg.waitForSelector('.pick');
    await pg.click('#sel-none'); await pg.click('#sel-all'); await pg.waitForTimeout(300);
    check((await pg.innerText('#orders-summary')).startsWith('2 of 3'), 'Select all leaves the refunded order out');
    await pg.locator('#pull-grid tr[data-i]', { hasText: 'Card 0003' }).locator('.pick').check();
    const ticks = () => pg.evaluate(() => [...document.querySelectorAll('#pull-grid tr[data-i]')].filter((t) => t.querySelector('.pick').checked && t.classList.contains('done')).map((t) => t.querySelector('.name').textContent.trim()).join());
    await pg.fill('#oq', 'o1'); await pg.waitForTimeout(300);
    check(await ticks() === 'Card 0003', 'searching orders keeps the picked ticks');
    await pg.fill('#oq', ''); await pg.click('.order[data-id=o1]'); await pg.waitForTimeout(300);
    check(await ticks() === 'Card 0003' && await pg.locator('.pick').count() === 1, 'so does unselecting another order');
    await pg.click('.order[data-id=o1]'); await pg.waitForTimeout(200);
    const before = await qty('Card 0001');
    await pg.click('#apply-orders'); await pg.waitForTimeout(500);
    check(await qty('Card 0001') === before - 1 && !/refunded/.test(asked.at(-1)), 'removing them takes one copy, not the refunded one too');
    await pg.click('.order[data-id=o2]'); await pg.waitForTimeout(300); await pg.click('#apply-orders'); await pg.waitForTimeout(400);
    check(/was refunded/.test(asked.at(-1)), 'a refunded order picked by hand gets a warning');

    const now = await qty('Card 0001'), third = await qty('Card 0003'), closeNote = () => pg.click('#modal .btn.primary');
    await pg.click('.order[data-id=o2] .put-back'); await pg.waitForSelector('#modal[open]');
    check((await pg.innerText('#modal-body')).includes('Big') && await qty('Card 0001') === now + 1 && await qty('Card 0003') === third, 'putting one order back returns only its cards and says where they go');
    await closeNote();
    check(await pg.locator('.order[data-id=o2] .put-back').count() === 0 && await pg.locator('.order[data-id=o1] .put-back').count() === 1, 'only that order stops counting as removed');
    check(await pg.evaluate(() => window.api.putBackOrder('o2').then(() => false, () => true)) && await qty('Card 0001') === now + 1, 'it cannot be put back twice');
    await pg.click('.order[data-id=o2]'); await pg.waitForTimeout(200); await pg.click('#apply-orders'); await pg.waitForTimeout(400);
    check(await qty('Card 0001') === now, 'and it can be removed again');
    await pg.click('#removed-open'); await pg.fill('#removed-q', 'card 0003');
    check(await pg.locator('#removed-list li[data-id]').count() === 1, 'the list of removed orders can be searched by card');
    if (process.env.GW_SHOT) { await pg.fill('#removed-q', ''); await pg.screenshot({ path: process.env.GW_SHOT + '-list.png' }); }
    await pg.click('#removed-list li[data-id=o3] button'); await pg.waitForSelector('#modal[open]');
    if (process.env.GW_SHOT) await pg.screenshot({ path: process.env.GW_SHOT + '-done.png' });
    await closeNote();
    check(await qty('Card 0003') === third + 1, 'an order can be put back from that list');
    await pg.evaluate(async () => { const s = (await window.api.listSnapshots())[0]; await restoreSnapshot(s.id, false); });
    check(await qty('Card 0003') === third && await pg.locator('.order[data-id=o3] .put-back').count() === 1, 'restoring the snapshot undoes that, in the order list too');

    await pg.click('nav button[data-tab=settings]'); await pg.fill('#is-rate', ''); await pg.click('#is-save');
    await pg.waitForSelector('.toast.error:has-text("sales tax rate")');
    check((await pg.evaluate(() => window.api.invoiceSettings())).taxRate === 7.25, 'a blank tax rate is refused and the old one kept');

    await pg.click('nav button[data-tab=collection]'); await pg.click('#refresh-prices');
    await pg.waitForSelector('.toast.error:has-text("100 prices were updated")');
    const saved = JSON.parse(fs.readFileSync(path.join(ud, 'collection.json'))).cards;
    check(saved.filter((c) => c.price === 2.5).length === 100 && saved.filter((c) => c.price === 1).length === 350, 'a refresh that fails partway saves what it got and leaves the rest');
    const log = fs.readFileSync(path.join(ud, 'logs', 'goblin-wizard.log'), 'utf8');
    check(log.includes('scryfall_ids=(100)') && !log.includes(uuid(1)), 'the log counts card ids instead of listing them');
  } catch (e) { console.log('FAIL: ' + e.message); failed++; }
  finally { if (app) await app.close().catch(() => {}); srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})();
