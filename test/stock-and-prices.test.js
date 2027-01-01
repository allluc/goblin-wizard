'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { marketPrices } = require('../src/main/prices');
const { fetchPrices } = require('../src/main/scryfall');
const { fetchMarketPrices } = require('../src/main/manapool');
const { describeUrl } = require('../src/main/logger');
const { parseTaxRate, newDraft, findRow } = require('../src/main/invoices');
const { importFiles } = require('../src/main/manabox');
const { buildPullList, applyOrders } = require('../src/main/inventory');

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const json = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const P = (normal = null, foil = null, etched = null) => ({ normal, foil, etched });

test('prices: a foil or etched card never gets the non-foil price', async () => {
  const items = [{ scryfallId: 'a', finish: 'foil' }, { scryfallId: 'a', finish: 'normal' }, { scryfallId: 'b', finish: 'etched' }, { scryfallId: 'c', finish: 'foil' }, { scryfallId: 'd', finish: 'foil' }];
  const r = await marketPrices(items, { fetchMarket: async () => ({ a: P(0.5), c: P(1, 9) }), fetchTcg: async () => ({ a: P(0.6), b: P(2, 3) }) });
  assert.strictEqual(r.error, null);
  assert.deepStrictEqual(r.prices, [{ price: null, source: null }, { price: 0.5, source: 'manapool' }, { price: null, source: null }, { price: 9, source: 'manapool' }, undefined]);
});

test('prices: when a service fails partway, what arrived is kept and the rest is left alone', async () => {
  const items = ['a', 'b', 'c'].map((scryfallId) => ({ scryfallId, finish: 'normal' }));
  const boom = (partial) => async () => { throw Object.assign(new Error('down'), { partial }); };
  let asked = false;
  let r = await marketPrices(items, { fetchMarket: boom({ a: P(1), b: P() }), fetchTcg: async () => { asked = true; return {}; } });
  assert.deepStrictEqual([r.error.message, r.prices, asked], ['down', [{ price: 1, source: 'manapool' }, undefined, undefined], false]);
  r = await marketPrices(items, { fetchMarket: async () => ({ a: P(1), b: P(), c: P() }), fetchTcg: boom({ b: P(2) }) });
  assert.deepStrictEqual([r.error.message, r.prices], ['down', [{ price: 1, source: 'manapool' }, { price: 2, source: 'tcgplayer' }, undefined]]);
});

test('prices: both lookups hand over the batches they had when one fails', async () => {
  const ids = Array.from({ length: 150 }, (_, i) => uuid(i + 1)), opts = { sleep: async () => {}, minIntervalMs: 0 };
  let n = 0;
  const mp = await fetchMarketPrices(ids, { ...opts, fetchImpl: async (u) => (++n > 1 ? json(500) : json(200, { data: new URL(u).searchParams.getAll('scryfall_ids').map((id) => ({ scryfall_id: id, price_market: 100 })) })) }).catch((e) => e);
  assert.match(mp.message, /HTTP 500/); assert.strictEqual(Object.keys(mp.partial).length, 100);
  n = 0;
  const sf = await fetchPrices(ids, { ...opts, fetchImpl: async (_u, o) => { if (++n > 1) throw new Error('offline'); return json(200, { data: JSON.parse(o.body).identifiers.map(({ id }) => ({ id, prices: { usd: '1.00' } })) }); } }).catch((e) => e);
  assert.match(sf.message, /Couldn't reach Scryfall/); assert.strictEqual(Object.keys(sf.partial).length, 75);
});

test('log: card ids in a request are counted, not written out', () => {
  const u = new URL('https://mp.test/api/products/singles'); for (let i = 0; i < 100; i++) u.searchParams.append('scryfall_ids', uuid(i));
  assert.strictEqual(describeUrl(u), 'mp.test/api/products/singles?scryfall_ids=(100)');
  assert.strictEqual(describeUrl('https://mp.test/orders?limit=100&since=2026'), 'mp.test/orders?limit=100&since=2026');
  assert.strictEqual(describeUrl('https://mp.test/orders'), 'mp.test/orders');
});

test('tax rate: blank is refused, 0 has to be typed', () => {
  for (const bad of ['', '  ', null, undefined, 'abc', '-1', '26']) assert.throws(() => parseTaxRate(bad), /between 0 and 25%/);
  assert.deepStrictEqual(['0', 0, '7.25'].map(parseTaxRate), [0, 0, 7.25]);
});

const H = 'Binder Name,Name,Set code,Collector number,Foil,Quantity,Scryfall ID\n';
test('import: quantity 0 means none, and still replaces what the location had; blank means one', () => {
  const first = importFiles([], [{ name: 'a.csv', text: H + 'Box,Alpha,abc,1,normal,4,\n' }]).cards;
  const r = importFiles(first, [{ name: 'a.csv', text: H + 'Box,Alpha,abc,1,normal,0,\nShelf,Beta,abc,2,normal,,\n' }]);
  assert.deepStrictEqual(r.cards.map((c) => [c.name, c.qty]), [['Alpha', 0], ['Beta', 1]]);
});

test('import: known prices, pictures and row ids survive a re-upload, so draft invoices keep their stock', () => {
  const text = H + `Box,Alpha,abc,1,foil,2,${uuid(1)}\nBox,Plain,abc,3,normal,1,\n`;
  const before = importFiles([], [{ name: 'a.csv', text }]).cards;
  Object.assign(before[0], { price: 5, priceSource: 'manapool', priceUpdated: '2027-01-01T00:00:00Z', images: ['x'], treatment: ['showcase'] });
  const draft = newDraft([before[0]]);
  const after = importFiles(before, [{ name: 'a.csv', text: text + `Shelf,Alpha,abc,1,foil,1,${uuid(1)}\nShelf,Alpha,abc,1,normal,1,${uuid(1)}\n` }]).cards;
  assert.deepStrictEqual(after.slice(0, 2).map((c) => c.id), before.map((c) => c.id));
  assert.strictEqual(new Set(after.map((c) => c.id)).size, 4);
  assert.deepStrictEqual([after[0].price, after[0].priceSource, after[0].images, after[0].treatment], [5, 'manapool', ['x'], ['showcase']]);
  assert.deepStrictEqual([after[2].price, after[2].images], [5, ['x']], 'the same printing in another location is priced too');
  assert.deepStrictEqual([after[3].price, after[3].images], [null, ['x']], 'another finish gets the picture, not the price');
  assert.strictEqual(findRow(after.map((c) => ({ ...c, id: 'new-' + c.id })), draft.lines[0]).qty, 2, 'a changed row id is still found by card and location');
});

test('orders: the pick sheet and the stock that is removed always agree, exact conditions first', () => {
  const row = (id, condition, qty, binder = 'Box') => ({ id, name: 'Sol Ring', setCode: 'c21', number: '263', scryfallId: 's1', finish: 'normal', condition, language: 'en', binder, qty });
  const order = (id, condition, qty = 1) => ({ id, label: id, items: [{ name: 'Sol Ring', setCode: 'c21', number: '263', scryfallId: 's1', finish: 'normal', condition, language: 'en', qty }] });
  const orders = [order('A', 'near_mint'), order('B', 'lightly_played'), order('C', 'near_mint')];
  const stock = () => [row('nm', 'near_mint', 1), row('lp', 'lightly_played', 1)];
  const lines = buildPullList(orders, stock()).map((l) => [l.orders, l.location, l.condition]);
  assert.deepStrictEqual(lines.sort(), [['A', 'Box', 'near_mint'], ['B', 'Box', 'lightly_played'], ['C', 'NOT IN COLLECTION', 'near_mint']]);
  assert.deepStrictEqual(applyOrders(orders, stock()).unmatched.map((u) => u.order), ['C']);
  // An earlier order's substitution must not take the copy a later order asked for.
  assert.deepStrictEqual(applyOrders([order('A', 'near_mint', 2), order('B', 'lightly_played')], stock()).unmatched.map((u) => [u.order, u.missing]), [['A', 1]]);
  // Many mixes: what the sheet says to pull is exactly what disappears.
  const C = ['near_mint', 'lightly_played', 'moderately_played', 'mint'];
  for (let n = 0; n < 200; n++) {
    const cards = C.map((c, i) => row(c, c, (n * (i + 3)) % 4, 'L' + i)), was = cards.map((c) => c.qty);
    const os = Array.from({ length: 1 + (n % 5) }, (_, i) => order('o' + i, C[(n + i * i) % 4], 1 + ((n + i) % 3)));
    const sheet = buildPullList(os, cards), { unmatched } = applyOrders(os, cards);
    cards.forEach((c, i) => assert.strictEqual(was[i] - c.qty, sheet.filter((l) => l.location === c.binder).reduce((t, l) => t + l.qty, 0)));
    assert.strictEqual(unmatched.reduce((t, u) => t + u.missing, 0), sheet.reduce((t, l) => t + l.shortfall, 0));
  }
});
