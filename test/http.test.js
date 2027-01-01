'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { sendWithRetry } = require('../src/main/http');
const { fetchOrders, fetchInventory } = require('../src/main/manapool');

const res = (status, retryAfter) => ({ status, ok: status < 400, headers: { get: () => retryAfter ?? null } });

test('requests: retries wait for Retry-After, else back off, and give the last answer when they run out', async () => {
  const waits = [], told = [], sleep = async (ms) => { waits.push(ms); };
  const answers = [res(429, '2'), res(429), res(200)];
  assert.strictEqual((await sendWithRetry(async () => answers.shift(), { service: 'X', sleep, onRetry: (r) => told.push(r.attempt) })).status, 200);
  assert.deepStrictEqual([waits, told], [[2000, 2000], [1, 2]]);
  let n = 0;
  assert.strictEqual((await sendWithRetry(async () => { n++; return res(429); }, { service: 'X', maxRetries: 3, sleep })).status, 429);
  assert.strictEqual(n, 4);
  n = 0;
  await sendWithRetry(async () => { n++; return res(503); }, { service: 'X', sleep });
  assert.strictEqual(n, 1, 'only the statuses asked for are retried');
  await assert.rejects(sendWithRetry(async () => { throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }); }, { service: 'X' }), /Couldn't reach X \(ENOTFOUND\)/);
});

test('paging: orders stop at the page limit, an inventory check refuses to work on part of the list', async () => {
  const fetchImpl = async (url) => ({ ...res(200), json: async () => (new URL(url).pathname.endsWith('/orders') ? { orders: [{ id: 'a' }], pagination: { next_cursor: 'c' } } : /orders\//.test(url) ? { order: { id: 'a' } } : { inventory: [], pagination: { next_cursor: 'c' } }) });
  const o = { email: 'e', token: 't', fetchImpl, maxPages: 3 };
  assert.strictEqual((await fetchOrders(o)).length, 3);
  await assert.rejects(fetchInventory(o), /more than 3 pages of inventory/);
});
