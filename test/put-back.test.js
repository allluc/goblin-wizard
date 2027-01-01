'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { applyOrders, putBack, rememberTaken, moveCards } = require('../src/main/inventory');
const { Store } = require('../src/main/store');
const { Snapshots } = require('../src/main/snapshots');

const row = (id, binder, qty, over = {}) => ({ id, name: 'Sol Ring', setCode: 'c21', number: '263', scryfallId: 's1', finish: 'normal', condition: 'near_mint', language: 'en', misprint: false, altered: false, binder, qty, images: ['https://cards.scryfall.io/x'], ...over });
const order = (id, qty, over = {}) => ({ id, label: 'L-' + id, items: [{ name: 'Sol Ring', setCode: 'c21', number: '263', scryfallId: 's1', finish: 'normal', condition: 'near_mint', language: 'en', qty, ...over }] });
const stock = (cards) => cards.filter((c) => c.qty > 0).map((c) => [c.binder, c.condition, c.qty]).sort();

test('put back: one order returns to the exact rows it came from, and other orders stay removed', () => {
  const cards = [row('a', 'Box A', 2), row('b', 'Box B', 2), row('c', 'Box C', 1, { condition: 'lightly_played' })];
  const { taken, unmatched } = applyOrders([order('o1', 3), order('o2', 2)], cards);
  assert.deepStrictEqual([stock(cards), unmatched], [[], []]);
  const back = putBack(cards, taken.o2);
  assert.deepStrictEqual(back.map((b) => [b.row.binder, b.qty]), [['Box B', 1], ['Box C', 1]]);
  assert.deepStrictEqual(stock(cards), [['Box B', 'near_mint', 1], ['Box C', 'lightly_played', 1]]);
});

test('put back: only what was really taken returns, and sales made since are kept', () => {
  const cards = [row('a', 'Box A', 3)];
  const first = applyOrders([order('o1', 2)], cards).taken;
  const second = applyOrders([order('o2', 5)], cards); // only 1 left
  assert.deepStrictEqual([second.unmatched[0].missing, second.taken.o2.map((t) => t.qty)], [4, [1]]);
  putBack(cards, first.o1);
  assert.deepStrictEqual(stock(cards), [['Box A', 'near_mint', 2]]);
});

test('put back: follows a moved row, finds a re-uploaded one, and re-creates a deleted one', () => {
  let cards = [row('a', 'Box A', 2)];
  const { taken } = applyOrders([order('o1', 1)], cards);
  cards = moveCards(cards, ['a'], 'Shelf').cards;
  assert.deepStrictEqual(putBack(cards, taken.o1).map((b) => b.row.binder), ['Shelf']);
  const fresh = [row('new-id', 'Box A', 4)];
  putBack(fresh, taken.o1);
  assert.deepStrictEqual(stock(fresh), [['Box A', 'near_mint', 5]]);
  const none = [];
  putBack(none, [...taken.o1, ...taken.o1]);
  assert.deepStrictEqual([none.length, stock(none)], [1, [['Box A', 'near_mint', 2]]]);
  assert.ok(!('images' in taken.o1[0].card), 'the record stays small');
});

test('put back: the newest orders are remembered, including ones that took nothing', () => {
  let log = {};
  for (let i = 1; i <= 4; i++) log = rememberTaken(log, [order('o' + i, 1)], {}, { now: new Date(Date.UTC(2027, 0, i)), keep: 3 });
  assert.deepStrictEqual(Object.keys(log).sort(), ['o2', 'o3', 'o4']);
  assert.deepStrictEqual(log.o4, { label: 'L-o4', at: '2027-01-04T00:00:00.000Z', cards: [] });
});

test('put back: the records are saved, and travel with snapshots; older data without them still opens', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-back-')), file = path.join(dir, 'collection.json');
  fs.writeFileSync(file, JSON.stringify({ cards: [row('a', 'Box A', 2)], appliedOrders: ['old'], settings: {} }));
  const s = new Store(dir), snaps = new Snapshots(path.join(dir, 'snapshots'));
  assert.deepStrictEqual([s.damaged, s.data.takenByOrder], [null, {}]);
  const before = snaps.create(s.inventory);
  const o = [order('o1', 1)], { taken } = applyOrders(o, s.data.cards);
  s.data.takenByOrder = rememberTaken(s.data.takenByOrder, o, taken); s.data.appliedOrders.push('o1'); s.save();
  const after = snaps.create(s.inventory), again = new Store(dir);
  assert.deepStrictEqual(Object.keys(again.data.takenByOrder), ['o1']);
  again.inventory = snaps.get(before.id);
  assert.deepStrictEqual([again.data.appliedOrders, again.data.takenByOrder], [['old'], {}]);
  again.inventory = snaps.get(after.id);
  assert.deepStrictEqual([again.data.appliedOrders, Object.keys(again.data.takenByOrder)], [['old', 'o1'], ['o1']]);
});
