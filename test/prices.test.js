'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { fetchMarketPrices } = require('../src/main/manapool');

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const json = (status, body, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body });

test('market prices come from Mana Pool in batches of 100, in dollars, foil price for foil and etched', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const ids = url.searchParams.getAll('scryfall_ids'); calls.push({ path: url.pathname, n: ids.length });
    return json(200, { meta: {}, data: ids.filter((id) => id !== uuid(5)).map((id) => ({ scryfall_id: id, scryfall_ids: [id], price_market: 123, price_market_foil: id === uuid(2) ? null : 450 })) });
  };
  const ids = Array.from({ length: 205 }, (_, i) => uuid(i + 1));
  const out = await fetchMarketPrices([...ids, uuid(1), 'not-a-uuid', ''], { fetchImpl, sleep: async () => {} });
  assert.deepStrictEqual(calls.map((c) => c.n), [100, 100, 5]);
  assert.ok(calls.every((c) => c.path.endsWith('/products/singles')));
  assert.deepStrictEqual(out[uuid(1)], { normal: 1.23, foil: 4.5, etched: 4.5 });
  assert.deepStrictEqual(out[uuid(2)], { normal: 1.23, foil: null, etched: null });
  assert.strictEqual(out[uuid(5)], undefined, 'a card Mana Pool does not know is left out');
  assert.strictEqual(Object.keys(out).length, 204);
});

test('a rate-limited lookup waits for Retry-After and tries again', async () => {
  let n = 0; const waits = [];
  const fetchImpl = async () => (++n === 1 ? json(429, {}, { 'retry-after': '2' }) : json(200, { data: [{ scryfall_id: uuid(1), price_market: 50, price_market_foil: null }] }));
  const out = await fetchMarketPrices([uuid(1)], { fetchImpl, sleep: async (ms) => { waits.push(ms); } });
  assert.deepStrictEqual(waits, [2000]);
  assert.strictEqual(out[uuid(1)].normal, 0.5);
});

test('a printing listed twice keeps the copy that has a price', async () => {
  const fetchImpl = async () => json(200, { data: [
    { scryfall_id: uuid(1), price_market: null, price_market_foil: null },
    { scryfall_id: uuid(1), price_market: 300, price_market_foil: null },
    { scryfall_id: uuid(1), price_market: 999, price_market_foil: null },
  ] });
  assert.strictEqual((await fetchMarketPrices([uuid(1)], { fetchImpl }))[uuid(1)].normal, 3);
});

test('an error from Mana Pool is reported, not swallowed', async () => {
  await assert.rejects(fetchMarketPrices([uuid(1)], { fetchImpl: async () => json(500, {}) }), /HTTP 500/);
});
