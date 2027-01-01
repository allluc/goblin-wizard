'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/store');
const { InvoiceStore } = require('../src/main/invoices');
const { SalesStore } = require('../src/main/sales');
const { Snapshots } = require('../src/main/snapshots');
const { importFiles } = require('../src/main/manabox');
const { recoveryPrompt, recover } = require('../src/main/recovery');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gw-safe-'));
const KINDS = [['collection.json', Store], ['invoices.json', InvoiceStore], ['sales.json', SalesStore]];
const open = (dir) => ({ store: new Store(dir), invoices: new InvoiceStore(dir), sales: new SalesStore(dir) });
const card = (over = {}) => ({ id: 'c1', name: 'Sol Ring', setCode: 'c21', number: '263', scryfallId: 's1', finish: 'normal', condition: 'near_mint', language: 'en', binder: 'Box', qty: 1, price: 2, ...over });

test('data files: a missing file is a first run; saved data reads back and leaves no temporary files', () => {
  for (const [name, Kind] of KINDS) {
    const dir = tmp(), s = new Kind(dir);
    assert.strictEqual(s.damaged, null);
    s.save();
    assert.deepStrictEqual(new Kind(dir).data, s.data);
    assert.deepStrictEqual(fs.readdirSync(dir), [name]);
  }
});

test('data files: a damaged file is reported, never overwritten, and kept under a new name by the next save', () => {
  for (const [name, Kind] of KINDS) {
    for (const bad of ['', '{"secret":"abc', 'null', '[]', '{"cards":5,"invoices":5,"orders":5}']) {
      const dir = tmp(), file = path.join(dir, name);
      fs.writeFileSync(file, bad);
      const s = new Kind(dir);
      assert.ok(s.damaged, `${name}: ${bad}`);
      assert.ok(!s.damaged.includes('secret'), 'file contents stay out of the message, which is logged');
      assert.strictEqual(fs.readFileSync(file, 'utf8'), bad, 'opening changes nothing');
      s.save(); s.save();
      assert.strictEqual(fs.readFileSync(s.keptAs, 'utf8'), bad);
      assert.strictEqual(fs.readdirSync(dir).length, 2, 'the new file and one kept copy');
      assert.strictEqual(new Kind(dir).damaged, null);
    }
  }
});

test('data files: if the damaged file cannot be moved aside, the save fails instead of replacing it', (t) => {
  const dir = tmp(), file = path.join(dir, 'collection.json');
  fs.writeFileSync(file, '{"cards":[');
  const s = new Store(dir);
  t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
  assert.throws(() => s.save(), /busy/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"cards":[');
});

test('invoices: a damaged file does not restart the numbering', () => {
  const dir = tmp(), file = path.join(dir, 'invoices.json');
  fs.writeFileSync(file, '{"nextNumber":42,"invoices":[{"id":"a","number":"INV-0041","buy');
  assert.strictEqual(new InvoiceStore(dir).data.nextNumber, 42);
  fs.writeFileSync(file, '"invoices":[{"number":"INV-0007"},{"number":"INV-0009"},');
  assert.strictEqual(new InvoiceStore(dir).data.nextNumber, 10);
});

test('recovery: nothing to ask when every file is fine', () => assert.strictEqual(recoveryPrompt(open(tmp()), null), null));

test('recovery: offers the newest readable snapshot, and restoring it brings back cards and applied orders', () => {
  const dir = tmp();
  let t = Date.parse('2026-12-01T10:00:00Z');
  const snaps = new Snapshots(path.join(dir, 'snapshots'), { now: () => new Date((t += 60000)) });
  const good = snaps.create({ cards: [card({ qty: 3 })], appliedOrders: ['o1'] }, { label: 'Good one' });
  const broken = snaps.create({ cards: [card()] }, { label: 'Broken one' });
  fs.writeFileSync(path.join(dir, 'snapshots', broken.id + '.json'), '{"meta":');
  fs.writeFileSync(path.join(dir, 'collection.json'), '{"cards":[{"na');
  const stores = open(dir), snap = snaps.latest();
  assert.strictEqual(snap.meta.id, good.id);
  const ask = recoveryPrompt(stores, snap);
  assert.deepStrictEqual(ask.actions, ['restore', 'continue', 'quit']);
  assert.match(ask.message, /your inventory\./);
  assert.match(ask.detail, /Good one/);
  const kept = recover(stores, snap, 'restore');
  assert.strictEqual(kept.length, 1);
  assert.strictEqual(fs.readFileSync(kept[0], 'utf8'), '{"cards":[{"na');
  const again = new Store(dir);
  assert.deepStrictEqual([again.damaged, again.data.cards[0].qty, again.data.appliedOrders], [null, 3, ['o1']]);
});

test('recovery: no snapshot, or only invoices or sales damaged, offers Continue or Quit', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'collection.json'), 'x'); fs.writeFileSync(path.join(dir, 'invoices.json'), '{"nextNumber":8,');
  const stores = open(dir), ask = recoveryPrompt(stores, null);
  assert.deepStrictEqual(ask.actions, ['continue', 'quit']);
  assert.match(ask.message, /inventory and invoices/);
  assert.match(ask.detail, /number 8/);
  assert.strictEqual(recover(stores, null, 'continue').length, 2);
  assert.strictEqual(new InvoiceStore(dir).data.nextNumber, 8);
});

const H = 'Binder Name,Name,Set code,Collector number,Foil,Quantity\n';
test('import: files naming the same location are combined, and replace what was there once', () => {
  const before = [card({ id: 'old' }), card({ id: 'other', binder: 'Shelf' })];
  const r = importFiles(before, [
    { name: 'a.csv', text: H + 'Box,Alpha,abc,1,normal,1\nBox,Both,abc,3,normal,2\n' },
    { name: 'b.csv', text: H + 'Box,Beta,abc,2,normal,1\nBox,Both,abc,3,normal,1\n' },
  ]);
  assert.deepStrictEqual(r.cards.map((c) => [c.binder, c.name, c.qty]), [['Shelf', 'Sol Ring', 1], ['Box', 'Alpha', 1], ['Box', 'Both', 3], ['Box', 'Beta', 1]]);
  assert.deepStrictEqual(r.results, [{ location: 'Box', rows: 3, copies: 5, files: ['a.csv', 'b.csv'] }]);
  assert.strictEqual(before.length, 2, 'the list passed in is not changed');
});

test('import: the same export picked twice is skipped, and a bad file does not stop the others', () => {
  const text = H + 'Box,Alpha,abc,1,normal,2\n';
  const r = importFiles([], [{ name: 'Box.csv', text }, { name: 'Box (1).csv', text }, { name: 'gone.csv', error: 'no such file' }, { name: 'odd.csv', text: 'A,B\n1,2\n' }]);
  assert.deepStrictEqual(r.cards.map((c) => c.qty), [2]);
  assert.deepStrictEqual(r.results.slice(1).map((x) => x.location), ['Box (1).csv', 'gone.csv', 'odd.csv']);
  assert.match(r.results[1].error, /same cards as "Box.csv"/);
  // With no Binder Name the file name is the location, so equal files are two different locations.
  const blank = 'Name,Set code,Quantity\nAlpha,abc,1\n';
  assert.deepStrictEqual(importFiles([], [{ name: 'A.csv', text: blank }, { name: 'B.csv', text: blank }]).cards.map((c) => c.binder), ['A', 'B']);
});
