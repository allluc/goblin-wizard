'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { reconcile, forScreen, mismatchesCsv } = require('../src/main/reconcile');
const { fetchInventory, fetchOrders } = require('../src/main/manapool');
const { parseCsvObjects } = require('../src/main/csv');

const card = (name, binder, qty, extra = {}) => ({ id: name + binder, name, setCode: 'c21', number: '1', scryfallId: 'sf-' + name, finish: 'normal', condition: 'near_mint', language: 'en', binder, qty, ...extra });
const listing = (name, qty, extra = {}) => ({ name, setCode: 'c21', number: '1', scryfallId: 'sf-' + name, finish: 'normal', condition: 'near_mint', language: 'en', qty, priceCents: 100, marketCents: 100, anomaly: null, ...extra });

test('reconcile sorts every card into the right group', () => {
  const cards = [
    card('Match', 'Sale 1', 2), card('Match', 'Sale 2', 1), // 3 across two locations
    card('Over', 'Sale 1', 1),
    card('Under', 'Sale 1', 5),
    card('Sold', 'Sale 1', 2), // 1 sold on Mana Pool, not applied here yet
    card('Elsewhere', 'Personal', 4), // not a checked location
    card('Foil', 'Sale 1', 1), // the listing is foil: a different product
    card('Zero', 'Sale 1', 0),
  ];
  const listings = [
    listing('Match', 3), listing('Over', 3), listing('Under', 2), listing('Sold', 1), listing('Elsewhere', 1),
    listing('Foil', 1, { finish: 'foil' }), listing('Gone', 0), // sold-out listing of a card you don't have: ignored
    listing('Pricey', 0, { anomaly: { type: 'overpriced', ratio: 3 } }), // sold out, so its price flag is ignored
  ];
  const orders = [{ id: 'o1', label: 'A-1', items: [{ ...listing('Sold', 1) }] }];
  const r = reconcile({ cards, listings, unsyncedOrders: orders, locations: ['Sale 1', 'Sale 2'] });
  const names = (g) => r.groups[g].map((x) => x.name + (x.finish === 'foil' ? '*' : ''));
  assert.deepStrictEqual(names('over'), ['Over']);
  assert.deepStrictEqual(names('missing'), ['Elsewhere', 'Foil*']);
  assert.deepStrictEqual(names('under'), ['Foil', 'Under']);
  assert.deepStrictEqual(names('explained'), ['Sold']);
  assert.deepStrictEqual(names('prices'), []);
  assert.strictEqual(r.totals.matched, 1);
  assert.strictEqual(r.totals.gwCopies, 12);
  const over = r.groups.over[0];
  assert.deepStrictEqual([over.have, over.listed, over.diff], [1, 3, 2]);
  assert.deepStrictEqual(r.groups.missing[0].otherLocations, { Personal: 4 });
  assert.deepStrictEqual(r.groups.explained[0].orders, ['A-1']);
});

test('unsynced orders that do not cover the whole gap still leave a problem', () => {
  const r = reconcile({ cards: [card('X', 'A', 3)], listings: [listing('X', 3)], unsyncedOrders: [{ id: 'o', label: 'L', items: [{ ...listing('X', 1) }] }] });
  // 3 here, 1 sold and not applied: Mana Pool should show 2, shows 3.
  assert.deepStrictEqual(r.groups.over.map((x) => [x.have, x.unsynced, x.expected, x.listed, x.diff]), [[3, 1, 2, 3, 1]]);
});

test('no locations means all of them; price flags come from Mana Pool', () => {
  const r = reconcile({ cards: [card('A', 'X', 1), card('B', 'Y', 1)], listings: [listing('A', 1), listing('B', 1, { anomaly: { type: 'underpriced', ratio: 0.4 } })] });
  assert.strictEqual(r.scope, null);
  assert.strictEqual(r.totals.matched, 2);
  assert.deepStrictEqual(r.groups.prices.map((x) => [x.name, x.anomaly, x.ratio]), [['B', 'underpriced', 0.4]]);
});

test('forScreen caps groups but keeps their totals; the CSV has every row', () => {
  const cards = Array.from({ length: 600 }, (_, i) => card('C' + i, 'A', 2));
  const listings = cards.map((c) => listing(c.name, 5));
  const r = reconcile({ cards, listings });
  const s = forScreen(r);
  assert.deepStrictEqual([s.groups.over.total, s.groups.over.items.length], [600, 500]);
  const rows = parseCsvObjects(mismatchesCsv(r));
  assert.strictEqual(rows.length, 600);
  assert.deepStrictEqual([rows[0].Problem, rows[0]['Goblin Wizard qty'], rows[0]['Mana Pool qty'], rows[0].Difference, rows[0]['Goblin Wizard locations']],
    ['Mana Pool lists more than you have', '2', '5', '3', 'A x2']);
});

const single = (name, extra = {}) => ({ name, set: 'C21', number: '1', scryfall_id: 'sf-' + name, condition_id: 'NM', finish_id: 'NF', language_id: 'EN', ...extra });
const json = (body) => ({ ok: true, status: 200, json: async () => body });

test('fetchInventory pages with the cursor, reads only, and skips sealed products', async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ path: url.pathname, q: Object.fromEntries(url.searchParams), method: opts.method || 'GET' });
    const cursor = url.searchParams.get('cursor');
    if (!cursor) return json({ inventory: [
      { id: 'l1', quantity: 2, price_cents: 150, market_price_cents: 120, pricing_anomaly: null, product: { type: 'mtg_single', single: single('A', { finish_id: 'FO', condition_id: 'LP' }) } },
      { id: 'l2', quantity: 1, price_cents: 9000, product: { type: 'mtg_sealed', single: null } },
    ], pagination: { total: 3, next_cursor: 'p2' } });
    return json({ inventory: [{ id: 'l3', quantity: 0, price_cents: 50, pricing_anomaly: { anomaly_type: 'underpriced', ratio: 0.3, overage_cents: -100 }, product: { type: 'mtg_single', single: single('B') } }], pagination: { total: 3, next_cursor: null } });
  };
  const out = await fetchInventory({ email: 'e', token: 't', fetchImpl });
  assert.deepStrictEqual(out.map((l) => [l.name, l.finish, l.condition, l.qty, l.priceCents, l.anomaly ? l.anomaly.type : null]),
    [['A', 'foil', 'lightly_played', 2, 150, null], ['B', 'normal', 'near_mint', 0, 50, 'underpriced']]);
  assert.deepStrictEqual(seen.map((s) => [s.method, s.path, s.q.cursor, s.q.type, s.q.includeMarketPrices]),
    [['GET', '/api/v1/seller/inventory', undefined, 'mtg_single', 'true'], ['GET', '/api/v1/seller/inventory', 'p2', 'mtg_single', 'true']]);
});

test('fetchOrders only fetches line items for the orders picked by `only`', async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url.pathname);
    if (url.pathname.endsWith('/seller/orders')) return json({ orders: [{ id: 'a' }, { id: 'b', latest_fulfillment_status: 'refunded' }, { id: 'c' }], pagination: { next_cursor: null } });
    const id = url.pathname.split('/').pop();
    return json({ order: { id, items: [{ quantity: 1, product: { type: 'mtg_single', single: single('X') } }] } });
  };
  const got = await fetchOrders({ email: 'e', token: 't', fetchImpl, only: (o) => o.id !== 'c' && o.latest_fulfillment_status !== 'refunded' });
  assert.deepStrictEqual(got.map((o) => o.id), ['a']);
  assert.deepStrictEqual(asked.filter((p) => !p.endsWith('/seller/orders')), ['/api/v1/seller/orders/a']);
});

test('a Mint copy matches the same card listed as Near Mint on Mana Pool', () => {
  const r = reconcile({
    cards: [card('Getaway Barrel', 'HOB', 16, { condition: 'mint' }), card('Bejeweled Warg', 'HOB', 2, { condition: 'mint' })],
    listings: [listing('Getaway Barrel', 16), listing('Bejeweled Warg', 3)],
  });
  assert.strictEqual(r.groups.missing.length, 0);
  assert.strictEqual(r.totals.matched, 1);
  assert.deepStrictEqual(r.groups.over.map((x) => [x.name, x.have, x.listed, x.condition]), [['Bejeweled Warg', 2, 3, 'near_mint']]);
});
