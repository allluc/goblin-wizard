'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Snapshots, diffInventories } = require('../src/main/snapshots');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gw-snap-'));
// A clock that moves forward one minute per snapshot, so ordering is deterministic.
const clock = () => { let t = Date.parse('2026-12-01T10:00:00Z'); return () => new Date((t += 60000)); };
const card = (over = {}) => ({ id: Math.random().toString(36).slice(2), name: 'Sol Ring', setCode: 'c21', number: '263', scryfallId: 's1', finish: 'normal', condition: 'near_mint', language: 'en', misprint: false, altered: false, binder: 'Trade Binder', qty: 1, price: 2, ...over });

test('snapshots: save, list newest first, read back an exact copy', () => {
  const s = new Snapshots(tmp(), { now: clock() });
  const cards = [card({ qty: 3 }), card({ name: 'Bolt', scryfallId: 's2', binder: 'Box A', price: null })];
  const a = s.create({ cards, appliedOrders: ['o1'] }, { kind: 'manual', label: '  Before the big sort  ' });
  const b = s.create({ cards: cards.slice(0, 1) }, { kind: 'import', label: 'Uploaded x.csv' });
  assert.deepStrictEqual(s.list().map((m) => m.id), [b.id, a.id]);
  assert.strictEqual(a.label, 'Before the big sort');
  assert.deepStrictEqual([a.rows, a.copies, a.locations, a.value], [2, 4, 2, 6]);
  cards[0].qty = 99; // later edits to the live inventory never reach a saved snapshot
  const got = s.get(a.id);
  assert.strictEqual(got.cards[0].qty, 3);
  assert.deepStrictEqual(got.appliedOrders, ['o1']);
});

test('snapshots: only the last 5 uploads and the last restore are kept; your own are never pruned', () => {
  const dir = tmp(), s = new Snapshots(dir, { now: clock() });
  const mine = s.create({ cards: [card()] }, { kind: 'manual' });
  const uploads = Array.from({ length: 7 }, (_, i) => s.create({ cards: [card({ qty: i + 1 })] }, { kind: 'import', label: `upload ${i + 1}` }));
  s.create({ cards: [card()] }, { kind: 'restore' });
  const lastRestore = s.create({ cards: [card()] }, { kind: 'restore' });
  const list = s.list();
  assert.deepStrictEqual(list.filter((m) => m.kind === 'import').map((m) => m.label), ['upload 7', 'upload 6', 'upload 5', 'upload 4', 'upload 3']);
  assert.deepStrictEqual(list.filter((m) => m.kind === 'restore').map((m) => m.id), [lastRestore.id]);
  assert.ok(list.some((m) => m.id === mine.id));
  assert.ok(!fs.existsSync(path.join(dir, uploads[0].id + '.json')), 'pruned snapshot files are deleted from disk');
  assert.strictEqual(fs.readdirSync(dir).filter((f) => f !== 'index.json').length, 7); // 1 manual + 5 uploads + 1 restore
});

test('snapshots: delete, rebuild a lost index, refuse bad ids and damaged files', () => {
  const dir = tmp(), s = new Snapshots(dir, { now: clock() });
  const a = s.create({ cards: [card()] }), b = s.create({ cards: [card()] });
  s.remove(a.id);
  assert.deepStrictEqual(s.list().map((m) => m.id), [b.id]);
  fs.unlinkSync(path.join(dir, 'index.json'));
  assert.deepStrictEqual(s.list().map((m) => m.id), [b.id]);
  assert.throws(() => s.get('../../etc/passwd'), /valid snapshot id/);
  fs.writeFileSync(path.join(dir, b.id + '.json'), JSON.stringify({ meta: b }));
  assert.throws(() => s.get(b.id), /damaged/);
  assert.throws(() => s.create({ cards: [] }, { kind: 'weird' }), /Unknown snapshot kind/);
});

test('diff: added back, removed, quantity changed, moved; matched by card not row id', () => {
  const now = [card({ qty: 2 }), card({ name: 'Bolt', scryfallId: 's2', qty: 4 }), card({ name: 'Elves', scryfallId: 's3', binder: 'Box A' })];
  const then = [card({ qty: 1 }), card({ qty: 1 }), card({ name: 'Bolt', scryfallId: 's2', qty: 1 }), card({ name: 'Elves', scryfallId: 's3', binder: 'Box B' }), card({ name: 'Henge', scryfallId: 's4', finish: 'foil', price: 40 })];
  const d = diffInventories(now, then);
  assert.strictEqual(d.same, false);
  assert.deepStrictEqual(d.added.items.map((r) => [r.name, r.location, r.from, r.to]), [['Elves', 'Box B', 0, 1], ['Henge', 'Trade Binder', 0, 1]]);
  assert.deepStrictEqual(d.removed.items.map((r) => [r.name, r.location, r.from, r.to]), [['Elves', 'Box A', 1, 0]]);
  assert.deepStrictEqual(d.changed.items.map((r) => [r.name, r.from, r.to]), [['Bolt', 4, 1]]); // Sol Ring: 2 == 1 + 1, unchanged
  assert.deepStrictEqual([d.current.copies, d.target.copies], [7, 5]);
  assert.strictEqual(diffInventories(now, now.map((c) => ({ ...c, id: 'new' }))).same, true);
});
