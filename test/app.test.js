'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseCsv } = require('../src/main/csv');
const { importManaboxCsv, exportManaboxCsv } = require('../src/main/manabox');
const { normalizeOrder, fetchOrders } = require('../src/main/manapool');
const { buildPullList, applyOrders, pullListCsv, packingListCsv } = require('../src/main/inventory');

const MB = `Binder Name,Binder Type,Name,Set code,Set name,Collector number,Foil,Rarity,Quantity,ManaBox ID,Scryfall ID,Purchase price,Misprint,Altered,Condition,Language,Purchase price currency
Trade Binder,binder,"Sol Ring, the ""Ring""",c21,Commander 2021,999,normal,uncommon,2,1,zzz,1.5,false,false,near_mint,en,USD
Trade Binder,binder,Sol Ring,c21,Commander 2021,263,normal,uncommon,1,1,abc,1.5,false,false,near_mint,en,USD
Trade Binder,binder,Sol Ring,c21,Commander 2021,263,normal,uncommon,1,1,abc,1.5,false,false,near_mint,en,USD
Bulk Box,list,Sol Ring,c21,Commander 2021,263,normal,uncommon,4,1,abc,1.5,false,false,lightly_played,en,USD
`;

test('csv handles quotes', () => assert.deepStrictEqual(parseCsv('a,b\r\n"x,""y""",z\r\n'), [['a', 'b'], ['x,"y"', 'z']]));

test('manabox import merges dupes and round-trips', () => {
  const cards = importManaboxCsv(MB);
  assert.strictEqual(cards.length, 3); // duplicate Trade Binder row merged
  assert.strictEqual(cards[0].name, 'Sol Ring, the "Ring"');
  const again = importManaboxCsv(exportManaboxCsv(cards));
  assert.deepStrictEqual(again.map((c) => [c.name, c.qty, c.binder]), cards.map((c) => [c.name, c.qty, c.binder]));
});

const order = {
  id: 'o1', label: 'ABC123', created_at: '2026-01-01T00:00:00Z', latest_fulfillment_status: null, shipping_method: 'first_class',
  items: [
    { quantity: 5, price_cents: 100, product_type: 'mtg_single', product: { type: 'mtg_single', single: { name: 'Sol Ring', set: 'C21', number: '263', scryfall_id: 'abc', condition_id: 'NM', finish_id: 'NF', language_id: 'EN' } } },
    { quantity: 1, price_cents: 9000, product_type: 'mtg_sealed', product: { type: 'mtg_sealed', single: null } },
  ],
};

test('normalizeOrder', () => {
  const o = normalizeOrder(order);
  assert.deepStrictEqual([o.items[0].setCode, o.items[0].condition, o.items[0].finish, o.items[0].language, o.status], ['c21', 'near_mint', 'normal', 'en', 'needs shipping']);
  assert.strictEqual(o.items.length, 1);
  assert.strictEqual(o.otherItems, 1); // sealed product is not a card
});

test('pick sheet: one line per location, exact condition first, shortfall flagged', () => {
  const cards = importManaboxCsv(MB);
  const lines = buildPullList([normalizeOrder(order)], cards);
  assert.deepStrictEqual(lines.map((l) => [l.location, l.qty, l.condition]), [['Bulk Box', 3, 'lightly_played'], ['Trade Binder', 2, 'near_mint']]);
  assert.match(pullListCsv(lines), /Trade Binder,2,Sol Ring/);
  const big = buildPullList([normalizeOrder({ ...order, items: [{ ...order.items[0], quantity: 20 }] })], cards);
  const miss = big.find((l) => l.location === 'NOT IN COLLECTION');
  assert.strictEqual(miss.shortfall, 14);
  assert.ok(big.every((l) => l.scryfallId === 'abc')); // every line, shortfalls too, knows its card for the hover picture
  assert.strictEqual(big[big.length - 1], miss); // shortfalls sort last
  assert.strictEqual(cards.reduce((n, c) => n + c.qty, 0), 8); // building a sheet never mutates stock
});

test('batching orders: combined sheet says which order each copy is for; packing list inverts it', () => {
  const cards = importManaboxCsv(MB);
  const mk = (id, label, q) => normalizeOrder({ ...order, id, label, items: [{ ...order.items[0], quantity: q }] });
  const lines = buildPullList([mk('a', 'AAA', 3), mk('b', 'BBB', 2)], cards);
  assert.strictEqual(lines.length, 2);
  const trade = lines.find((l) => l.location === 'Trade Binder'), bulk = lines.find((l) => l.location === 'Bulk Box');
  assert.deepStrictEqual(trade.byOrder, { AAA: 2 });
  assert.deepStrictEqual(bulk.byOrder, { AAA: 1, BBB: 2 });
  assert.strictEqual(bulk.orders, 'AAA, BBB x2');
  const pack = packingListCsv(lines);
  assert.match(pack, /AAA,2,Sol Ring,C21,263,normal,near_mint,Trade Binder/);
  assert.match(pack, /BBB,2,Sol Ring,C21,263,normal,lightly_played,Bulk Box/);
});

test('same card from two orders shares stock across a batch without overselling', () => {
  const cards = importManaboxCsv(MB);
  const mk = (id, label, q) => normalizeOrder({ ...order, id, label, items: [{ ...order.items[0], quantity: q }] });
  const lines = buildPullList([mk('a', 'AAA', 4), mk('b', 'BBB', 4)], cards); // stock is 6 of this card
  assert.strictEqual(lines.filter((l) => !l.shortfall).reduce((n, l) => n + l.qty, 0), 6);
  assert.strictEqual(lines.find((l) => l.shortfall).shortfall, 2);
});

test('location comes from the Binder Name column; the file name only fills blanks', () => {
  const cards = importManaboxCsv(MB, { fallbackLocation: 'Shelf A' });
  assert.deepStrictEqual(cards.map((c) => c.binder), ['Trade Binder', 'Trade Binder', 'Bulk Box']);
  const mixed = MB.split('\n').slice(0, 2).join('\n') + '\n' +
    ' Box 2 ,binder,Sol Ring,c21,Commander 2021,263,normal,uncommon,1,1,abc,1.5,false,false,near_mint,en,USD\n' +
    ',binder,Sol Ring,c21,Commander 2021,263,normal,uncommon,1,1,abc,1.5,false,false,near_mint,en,USD';
  const out = importManaboxCsv(mixed, { fallbackLocation: 'Shelf A' });
  assert.deepStrictEqual(out.map((c) => c.binder).sort(), ['Box 2', 'Shelf A', 'Trade Binder']);
  assert.strictEqual(importManaboxCsv(mixed).find((c) => c.name === 'Sol Ring' && c.number === '263' && c.binder !== 'Box 2').binder, 'Unsorted');
});

test('applyOrders decrements and reports unmatched', () => {
  const cards = importManaboxCsv(MB);
  assert.deepStrictEqual(applyOrders([normalizeOrder(order)], cards).unmatched, []);
  assert.deepStrictEqual(cards.map((c) => c.qty), [2, 0, 1]);
  const again = applyOrders([normalizeOrder(order)], cards).unmatched;
  assert.strictEqual(again[0].missing, 4); // only 1 LP copy left of the 5 wanted
});

test('fetchOrders: cursor paging, per-order detail, 429 retry, auth headers', async () => {
  const calls = []; let throttled = false;
  const fetchImpl = async (url, opts) => {
    const u = new URL(url); calls.push(u.pathname + u.search); assert.strictEqual(opts.headers['X-ManaPool-Access-Token'], 't');
    const json = (b) => ({ ok: true, status: 200, json: async () => b });
    if (u.pathname.endsWith('/seller/orders')) {
      return u.searchParams.get('cursor') === 'c2' ? json({ orders: [{ id: 'o2' }], pagination: { limit: 1, next_cursor: null } })
        : json({ orders: [{ id: 'o1' }], pagination: { limit: 1, next_cursor: 'c2' } });
    }
    if (!throttled) { throttled = true; return { ok: false, status: 429 }; }
    return json({ order: { ...order, id: u.pathname.split('/').pop() } });
  };
  const out = await fetchOrders({ email: 'e', token: 't', limit: 1, needsShipping: true, fetchImpl, sleep: async () => {} });
  assert.deepStrictEqual(out.map((o) => o.id), ['o1', 'o2']);
  assert.ok(calls[0].includes('needs_shipping=true'));
  await assert.rejects(fetchOrders({ email: '', token: '' }), /required/);
  await assert.rejects(fetchOrders({ email: 'e', token: 't', fetchImpl: async () => ({ ok: false, status: 401 }) }), /rejected your email or token/);
  await assert.rejects(fetchOrders({ email: 'e', token: 't', fetchImpl: async () => { const e = new TypeError('fetch failed'); e.cause = { code: 'ENOTFOUND' }; throw e; } }), /Couldn't reach Mana Pool \(ENOTFOUND\)/);
});

test('scryfall: malformed ids are filtered so one bad id cannot 400 the batch', async () => {
  const { fetchPrices } = require('../src/main/scryfall');
  const sent = [];
  const fetchImpl = async (_u, o) => { sent.push(JSON.parse(o.body).identifiers); return { ok: true, json: async () => ({ data: [{ id: '4cbc6901-6a4a-4d0a-83ea-7eefa3b35021', prices: { usd: '1.84', usd_foil: null } }] }) }; };
  const p = await fetchPrices(['4cbc6901-6a4a-4d0a-83ea-7eefa3b35021', 'garbage', '', '00000000-0000-0000-0000-000000000000'], { fetchImpl });
  assert.strictEqual(sent[0].length, 1);
  assert.strictEqual(p['4cbc6901-6a4a-4d0a-83ea-7eefa3b35021'].normal, 1.84);
});

test('scryfall: card picture URLs for the hover preview (single-faced, double-faced, foreign hosts dropped)', async () => {
  const { fetchPrices, imagesOf } = require('../src/main/scryfall');
  const img = (n) => `https://cards.scryfall.io/normal/front/4/c/${n}.jpg?1700000000`;
  assert.deepStrictEqual(imagesOf({ image_uris: { normal: img('a') } }), [img('a')]);
  assert.deepStrictEqual(imagesOf({ card_faces: [{ image_uris: { normal: img('front') } }, { image_uris: { normal: img('back') } }] }), [img('front'), img('back')]);
  // Split/adventure cards have faces but one image at the top level: that one is used.
  assert.deepStrictEqual(imagesOf({ image_uris: { normal: img('split') }, card_faces: [{}, {}] }), [img('split')]);
  assert.deepStrictEqual(imagesOf({ image_uris: { normal: 'https://evil.example/x.jpg' } }), []);
  assert.deepStrictEqual(imagesOf({}), []);
  const id = '4cbc6901-6a4a-4d0a-83ea-7eefa3b35021';
  const fetchImpl = async () => ({ ok: true, json: async () => ({ data: [{ id, prices: { usd: '1.00' }, image_uris: { normal: img('a') } }] }) });
  const p = await fetchPrices([id], { fetchImpl });
  assert.deepStrictEqual(p[id].images, [img('a')]);
});

// Fake clock: sleep advances time instead of waiting, so pacing can be checked exactly.
function fakeClock() {
  let t = 0; const slept = [];
  return { now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; }, slept };
}
const sfId = (n) => `4cbc6901-6a4a-4d0a-83ea-${String(n).padStart(12, '0')}`;
const okRes = (ids) => ({ ok: true, status: 200, headers: new Map(), json: async () => ({ data: ids.map((id) => ({ id, prices: { usd: '1.00' } })) }) });

test('scryfall: batches are spaced to stay under the 2 requests/second limit', async () => {
  const { fetchPrices } = require('../src/main/scryfall');
  const clock = fakeClock(); const starts = [];
  const fetchImpl = async (_u, o) => { starts.push(clock.now()); return okRes(JSON.parse(o.body).identifiers.map((x) => x.id)); };
  const ids = Array.from({ length: 300 }, (_, i) => sfId(i)); // 4 batches
  const p = await fetchPrices(ids, { fetchImpl, ...clock });
  assert.strictEqual(starts.length, 4);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 500, `gap ${starts[i] - starts[i - 1]} ms`);
  assert.strictEqual(Object.keys(p).length, 300);
});

test('scryfall: 429 waits for Retry-After (or backs off) and retries the same batch', async () => {
  const { fetchPrices } = require('../src/main/scryfall');
  const clock = fakeClock(); let calls = 0; const retries = [];
  const fetchImpl = async (_u, o) => {
    calls++;
    if (calls === 1) return { ok: false, status: 429, headers: new Map([['retry-after', '3']]) };
    if (calls === 2) return { ok: false, status: 429, headers: new Map() };
    return okRes(JSON.parse(o.body).identifiers.map((x) => x.id));
  };
  const p = await fetchPrices([sfId(1)], { fetchImpl, ...clock, onRetry: (r) => retries.push(r) });
  assert.strictEqual(calls, 3);
  assert.deepStrictEqual(retries.map((r) => r.delayMs), [3000, 2000]);
  assert.strictEqual(p[sfId(1)].normal, 1);
});

test('scryfall: gives up with a clear message after repeated 429s', async () => {
  const { fetchPrices } = require('../src/main/scryfall');
  const clock = fakeClock(); let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: false, status: 429, headers: new Map() }; };
  await assert.rejects(fetchPrices([sfId(1)], { fetchImpl, ...clock, maxRetries: 3 }), /rate limiting/);
  assert.strictEqual(calls, 4);
});

test('export by location: one ManaBox CSV per location that re-imports to the same cards', () => {
  const { exportByLocation } = require('../src/main/manabox');
  const cards = importManaboxCsv(MB);
  cards.push({ ...cards[0], id: 'x1', binder: 'Shelf: A/B?', qty: 2 }, { ...cards[0], id: 'x2', binder: 'shelf_ a_b_', qty: 1 },
    { ...cards[0], id: 'x3', binder: 'CON', qty: 1 }, { ...cards[0], id: 'x4', binder: 'Empty', qty: 0 });
  const files = exportByLocation(cards);
  assert.deepStrictEqual(files.map((f) => [f.location, f.fileName, f.rows, f.copies]), [
    ['Bulk Box', 'Bulk Box.csv', 1, 4], ['CON', 'CON_.csv', 1, 1], ['shelf_ a_b_', 'shelf_ a_b_.csv', 1, 1],
    ['Shelf: A/B?', 'Shelf_ A_B_ (2).csv', 1, 2], ['Trade Binder', 'Trade Binder.csv', 2, 4]]);
  const back = importManaboxCsv(files.find((f) => f.location === 'Trade Binder').csv, { fallbackLocation: 'ignored' });
  assert.deepStrictEqual(back.map((c) => [c.binder, c.name, c.qty]).sort(), cards.filter((c) => c.binder === 'Trade Binder').map((c) => [c.binder, c.name, c.qty]).sort());
});

test('locations: rename one, merge several (identical cards combined), merge check', () => {
  const { renameLocations, mergesLocations } = require('../src/main/inventory');
  const row = (id, binder, extra = {}) => ({ id, binder, name: 'Sol Ring', setCode: 'c21', number: '263', scryfallId: 's1', finish: 'normal', condition: 'near_mint', language: 'en', qty: 1, ...extra });
  const base = () => [row('a', 'Box 1'), row('b', 'Box 2', { qty: 2 }), row('c', 'Box 2', { finish: 'foil' }), row('d', 'Deck')];

  // Rename: nothing combined, other locations untouched.
  assert.strictEqual(mergesLocations(base(), ['Box 1'], 'Red binder'), false);
  let r = renameLocations(base(), ['Box 1'], '  Red binder ');
  assert.deepStrictEqual(r.cards.map((c) => [c.id, c.binder]), [['b', 'Box 2'], ['c', 'Box 2'], ['d', 'Deck'], ['a', 'Red binder']]);
  assert.strictEqual(r.rows, 1);

  // Merge Box 1 + Box 2 into Box 2: the identical non-foil Sol Rings become one row of 3, the foil stays separate.
  assert.strictEqual(mergesLocations(base(), ['Box 1', 'Box 2'], 'Box 2'), true);
  r = renameLocations(base(), ['Box 1', 'Box 2'], 'Box 2');
  const box2 = r.cards.filter((c) => c.binder === 'Box 2');
  assert.deepStrictEqual(box2.map((c) => [c.finish, c.qty]).sort(), [['foil', 1], ['normal', 3]]);
  assert.strictEqual(r.cards.reduce((n, c) => n + c.qty, 0), 5);
  assert.strictEqual(r.cards.find((c) => c.id === 'd').binder, 'Deck');

  // Renaming onto another existing location is a merge too; renaming to its own name changes nothing.
  assert.strictEqual(mergesLocations(base(), ['Box 1'], 'Deck'), true);
  assert.strictEqual(renameLocations(base(), ['Box 1'], 'Box 1').rows, 0);
  assert.throws(() => renameLocations(base(), ['Box 1'], '  '), /name/i);
  assert.throws(() => renameLocations(base(), [], 'X'), /at least one/i);
});

test('bulk move merges into identical cards at the destination, delete removes rows', () => {
  const { moveCards, removeCards } = require('../src/main/inventory');
  const mk = (id, binder, qty) => ({ id, binder, qty, name: 'Sol Ring', setCode: 'cmd', number: '1', scryfallId: 's1', finish: 'normal', condition: 'near_mint', language: 'en', misprint: false, altered: false });
  const cards = [mk('a', 'Box 1', 2), mk('b', 'Box 2', 3), { ...mk('c', 'Box 1', 1), scryfallId: 's2', name: 'Other' }];
  const r = moveCards(cards, ['a', 'c'], ' Box 2 ');
  assert.equal(r.moved, 3);
  assert.equal(r.cards.length, 2);
  assert.equal(r.cards.find((c) => c.id === 'b').qty, 5);          // merged with the identical Sol Ring already in Box 2
  assert.equal(r.cards.find((c) => c.id === 'c').binder, 'Box 2');
  assert.throws(() => moveCards(cards, ['a'], '  '), /location/i);
  const d = removeCards(r.cards, ['b', 'nope']);
  assert.equal(d.removed, 1); assert.equal(d.cards.length, 1);
});

test('orders carry the buyer name when Mana Pool provides one', () => {
  const { normalizeOrder } = require('../src/main/manapool');
  assert.equal(normalizeOrder({ id: 'x', shipping_address: { name: 'Ada Lovelace' }, items: [] }).customer, 'Ada Lovelace');
  assert.equal(normalizeOrder({ id: 'y', items: [] }).customer, '');
});

test('a Near Mint order is pulled from Mint stock before Lightly Played', () => {
  const base = { name: 'Getaway Barrel', setCode: 'hob', number: '98', scryfallId: 'gb', finish: 'normal', language: 'en' };
  const cards = [
    { ...base, id: 'a', binder: 'A binder', condition: 'lightly_played', qty: 5 },
    { ...base, id: 'b', binder: 'B binder', condition: 'mint', qty: 5 },
  ];
  const orders = [{ id: 'o1', label: '#1', items: [{ ...base, condition: 'near_mint', qty: 2 }] }];
  const lines = buildPullList(orders, cards);
  assert.deepStrictEqual(lines.map((l) => [l.location, l.condition, l.qty]), [['B binder', 'mint', 2]]);
});
