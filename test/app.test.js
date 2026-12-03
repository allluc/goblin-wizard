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
  id: 'o1', label: 'ABC123', created_at: '2026-01-01T00:00:00Z',
  items: [{ quantity: 5, price_cents: 100, product: { type: 'mtg_single', single: { name: 'Sol Ring', set: 'C21', number: '263', scryfall_id: 'abc', condition_id: 'NM', finish_id: 'NF', language_id: 'EN' } } }],
};

test('normalizeOrder', () => {
  const o = normalizeOrder(order);
  assert.deepStrictEqual([o.items[0].setCode, o.items[0].condition, o.items[0].finish, o.items[0].language, o.status], ['c21', 'near_mint', 'normal', 'en', 'pending']);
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

test('fetchOrders paginates and sends auth headers', async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => { seen.push([url.toString(), opts.headers]); return { ok: true, status: 200, json: async () => ({ orders: seen.length === 1 ? Array(2).fill(order) : [order] }) }; };
  const out = await fetchOrders({ email: 'e', token: 't', limit: 2, fetchImpl });
  assert.strictEqual(out.length, 3);
  assert.strictEqual(seen[0][1]['X-ManaPool-Access-Token'], 't');
  await assert.rejects(fetchOrders({ email: '', token: '' }), /required/);
});
