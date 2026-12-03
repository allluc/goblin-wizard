'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseCsv } = require('../src/main/csv');
const { importManaboxCsv, exportManaboxCsv } = require('../src/main/manabox');
const { normalizeOrder, fetchOrders } = require('../src/main/manapool');
const { buildPullList, applyOrders, pullListCsv } = require('../src/main/inventory');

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

test('pull list prefers exact condition, falls back, flags shortfall', () => {
  const cards = importManaboxCsv(MB);
  const [line] = buildPullList([normalizeOrder(order)], cards);
  assert.match(line.location, /Trade Binder x2/);
  assert.match(line.location, /Bulk Box x3 \(lightly_played\)/);
  assert.strictEqual(line.shortfall, 0);
  assert.match(pullListCsv([line]), /Trade Binder x2/);
  const big = normalizeOrder({ ...order, items: [{ ...order.items[0], quantity: 20 }] });
  assert.strictEqual(buildPullList([big], cards)[0].shortfall, 14);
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
  await assert.rejects(fetchOrders({ email: 'e', token: 't', fetchImpl: async () => ({ ok: false, status: 401 }) }), /credentials/);
});

test('scryfall: malformed ids are filtered so one bad id cannot 400 the batch', async () => {
  const { fetchPrices } = require('../src/main/scryfall');
  const sent = [];
  const fetchImpl = async (_u, o) => { sent.push(JSON.parse(o.body).identifiers); return { ok: true, json: async () => ({ data: [{ id: '4cbc6901-6a4a-4d0a-83ea-7eefa3b35021', prices: { usd: '1.84', usd_foil: null } }] }) }; };
  const p = await fetchPrices(['4cbc6901-6a4a-4d0a-83ea-7eefa3b35021', 'garbage', '', '00000000-0000-0000-0000-000000000000'], { fetchImpl });
  assert.strictEqual(sent[0].length, 1);
  assert.strictEqual(p['4cbc6901-6a4a-4d0a-83ea-7eefa3b35021'].normal, 1.84);
});
