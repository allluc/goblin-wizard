'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../src/renderer/invoice-math');
const inv = require('../src/main/invoices');

const card = (id, name, qty, price, extra = {}) => ({ id, name, setCode: 'mh2', number: '1', finish: 'normal', condition: 'near_mint', language: 'en', binder: 'Market Box', scryfallId: 'sf-' + id, qty, price, misprint: false, altered: false, ...extra });
const store = () => new inv.InvoiceStore(fs.mkdtempSync(path.join(os.tmpdir(), 'gw-inv-')));
const NC = { taxRate: 7.25, taxLabel: 'NC sales tax', sellerName: 'Goblin Cards', sellerContact: 'me@example.test', footer: 'Thanks!' };

test('typed prices include tax; the invoice splits it out and the total is exactly what was quoted', () => {
  const t = M.compute({ lines: [{ lineId: 'a', qty: 1, priceCents: 2000 }, { lineId: 'b', qty: 1, priceCents: 500 }, { lineId: 'c', qty: 1, priceCents: 100 }] }, 7.25);
  assert.deepStrictEqual(t.lines.map((l) => l.pre), [1865, 466, 93]);
  assert.deepStrictEqual([t.preGross, t.subtotal, t.tax, t.total], [2424, 2424, 176, 2600]);
});

test('totals always add up to the cent, for any prices, quantities and discounts', () => {
  let seed = 3; const rnd = (n) => ((seed = (seed * 16807) % 2147483647) % n);
  for (let k = 0; k < 2000; k++) {
    const lines = Array.from({ length: 1 + rnd(8) }, (_, i) => ({ lineId: 'l' + i, qty: 1 + rnd(4), priceCents: 1 + rnd(20000) }));
    const discount = rnd(2) ? { type: 'percent', value: rnd(40) } : { type: 'amount', value: rnd(50) };
    const t = M.compute({ lines, discount }, [7.25, 6.75, 7.5, 0][rnd(4)]);
    const gross = lines.reduce((n, l) => n + l.qty * l.priceCents, 0);
    assert.strictEqual(t.gross, gross);
    assert.strictEqual(t.total, gross - t.discount);
    assert.strictEqual(t.subtotal + t.tax, t.total);
    assert.strictEqual(t.lines.reduce((n, l) => n + l.pre, 0), t.preGross);
    assert.strictEqual(t.preGross - t.discountPre, t.subtotal);
    assert.ok(t.tax >= 0 && t.discount <= gross);
    // Price each × qty equals the line amount whenever there is a single-copy line to take the leftover cent.
    // (Always true when the single-copy lines are worth more than a few cents; a $0.01 card can't take much.)
    const room = t.lines.filter((l) => l.qty === 1).reduce((n, l) => n + l.pre, 0), need = t.lines.filter((l) => l.qty > 1).reduce((n, l) => n + l.qty, 0);
    if (room > need) for (const l of t.lines) assert.strictEqual(l.preEach * l.qty, l.pre);
    // No line is more than a few cents from its exact share.
    for (const l of t.lines) assert.ok(Math.abs(l.pre - (t.preGross * l.incl) / gross) <= l.qty + 8, 'line drift');
  }
});

test('a line with several copies prints a price that multiplies out', () => {
  const t = M.compute({ lines: [{ lineId: 'a', qty: 1, priceCents: 4000 }, { lineId: 'b', qty: 2, priceCents: 125 }, { lineId: 'c', qty: 1, priceCents: 2350 }] }, 7.25);
  const b = t.lines[1];
  assert.deepStrictEqual([b.preEach, b.pre], [117, 234]);
  assert.strictEqual(t.lines.reduce((n, l) => n + l.pre, 0), t.preGross);
});

test('discounts come off the tax-included total', () => {
  const t = M.compute({ lines: [{ lineId: 'a', qty: 2, priceCents: 1500 }], discount: { type: 'amount', value: 5 } }, 7.25);
  assert.deepStrictEqual([t.gross, t.discount, t.total, t.subtotal, t.tax], [3000, 500, 2500, 2331, 169]);
  const p = M.compute({ lines: [{ lineId: 'a', qty: 1, priceCents: 1000 }], discount: { type: 'percent', value: 10 } }, 7.25);
  assert.deepStrictEqual([p.discount, p.total], [100, 900]);
  // A discount can't go past the total.
  assert.strictEqual(M.compute({ lines: [{ lineId: 'a', qty: 1, priceCents: 300 }], discount: { type: 'amount', value: 50 } }, 7.25).total, 0);
});

test('pricing rule: percent of market, rounded up, with a minimum; typed prices win', () => {
  const rule = { pct: 90, step: 25, min: 50 };
  assert.deepStrictEqual([1234, 30, 1000, null].map((m) => M.rulePrice(m, rule)), [1125, 50, 900, null]);
  assert.strictEqual(M.rulePrice(1001, { pct: 100, step: 100, min: 0 }), 1100); // whole dollars
  assert.strictEqual(M.rulePrice(1000, { pct: 100, step: 100, min: 0 }), 1000); // already whole: unchanged
  assert.strictEqual(M.rulePrice(333, { pct: 100, step: 1, min: 0 }), 333);
  const t = M.compute({ rule, lines: [{ lineId: 'a', qty: 1, marketCents: 1234, priceCents: null }, { lineId: 'b', qty: 1, marketCents: 1234, priceCents: 1500 }, { lineId: 'c', qty: 1, marketCents: null, priceCents: null }] }, 7.25);
  assert.deepStrictEqual(t.lines.map((l) => [l.unit, l.fromRule, l.missing]), [[1125, true, false], [1500, false, false], [null, true, true]]);
  assert.strictEqual(t.missing, 1);
  assert.deepStrictEqual(['12', '$1,234.50', ' 0.5 ', 'abc', '-1'].map(M.toCents), [1200, 123450, 50, null, null]);
});

test('finishing takes the cards out, numbers the invoice and freezes the totals; voiding puts them back', () => {
  const s = store();
  const cards = [card('r1', 'Ragavan', 2, 45), card('r2', 'Bolt', 10, 1.2), card('r3', 'Atraxa', 1, 22)];
  const d = inv.newDraft([cards[0], cards[1], cards[2]]);
  inv.applyEdit(d, { buyer: { name: 'Sam', contact: '' }, lines: [{ lineId: d.lines[0].lineId, qty: 2, priceCents: 4000 }, { lineId: d.lines[1].lineId, qty: 4, priceCents: 100 }, { lineId: d.lines[2].lineId, qty: 1, priceCents: null }] });
  s.data.invoices.push(d);
  inv.finalize(s, d, cards, NC, new Date('2026-12-12T15:00:00Z'));
  assert.deepStrictEqual([d.number, d.status, d.taxRate, d.seller.name], ['INV-0001', 'final', 7.25, 'Goblin Cards']);
  assert.deepStrictEqual(cards.map((c) => c.qty), [0, 6, 0]);
  // Atraxa used the default rule: 100% of $22.00 → $22.00.
  assert.deepStrictEqual([d.totals.cards, d.totals.total], [7, 8000 + 400 + 2200]);
  assert.strictEqual(d.totals.subtotal + d.totals.tax, d.totals.total);
  // Rows deleted after the sale are re-created on void.
  cards.splice(2, 1);
  assert.strictEqual(inv.voidInvoice(d, cards), 7);
  assert.deepStrictEqual(cards.map((c) => [c.name, c.qty]), [['Ragavan', 2], ['Bolt', 10], ['Atraxa', 1]]);
  assert.strictEqual(d.status, 'void');
  assert.throws(() => inv.voidInvoice(d, cards), /Only finished/);
});

test('finishing refuses short stock or missing prices and changes nothing', () => {
  const s = store();
  const cards = [card('r1', 'Ragavan', 1, 45), card('r2', 'Bolt', 3, null)];
  const d = inv.newDraft(cards);
  d.lines[0].qty = 2; d.lines[1].priceCents = 100;
  assert.throws(() => inv.finalize(s, d, cards, NC), /Not enough stock: Ragavan \(Market Box\): selling 2, you have 1/);
  const e = inv.newDraft([cards[1]]);
  assert.throws(() => inv.finalize(s, e, cards, NC), /1 card has no price/);
  assert.deepStrictEqual(cards.map((c) => c.qty), [1, 3]);
  assert.deepStrictEqual([d.status, s.data.nextNumber], ['draft', 1]);
});

test('a line still finds its card after a re-import gives the row a new id', () => {
  const s = store();
  const cards = [card('old-id', 'Bolt', 4, 1)];
  const d = inv.newDraft(cards);
  const reimported = [{ ...cards[0], id: 'new-id' }];
  inv.finalize(s, d, reimported, NC);
  assert.strictEqual(reimported[0].qty, 3);
});

test('edits are cleaned up; only drafts can be edited', () => {
  const d = inv.newDraft([card('r1', 'Bolt', 4, 1)]);
  inv.applyEdit(d, { payment: 'Bitcoin', rule: { pct: 'x', step: 7, min: -5 }, discount: { type: 'weird', value: -3 }, lines: [{ lineId: d.lines[0].lineId, qty: -2, priceCents: -10 }, { lineId: 'nope', qty: 1 }] });
  assert.deepStrictEqual([d.payment, d.rule, d.discount, d.lines.length, d.lines[0].qty, d.lines[0].priceCents], ['Other', { pct: 100, step: 1, min: 0 }, { type: 'percent', value: 0 }, 1, 1, 0]);
  d.status = 'final';
  assert.throws(() => inv.applyEdit(d, { note: 'x' }), /Only drafts/);
});

test('tax summary counts finished invoices only, by month or quarter', () => {
  const mk = (status, at, total, subtotal) => ({ status, finalizedAt: at, totals: { cards: 1, total, subtotal, tax: total - subtotal, discount: 0 } });
  const list = [mk('final', '2026-11-03T15:00:00', 2600, 2424), mk('final', '2026-11-20T15:00:00', 1000, 932), mk('final', '2026-12-05T15:00:00', 500, 466), mk('void', '2026-12-06T15:00:00', 9999, 9000), { status: 'draft' }];
  assert.deepStrictEqual(inv.taxSummary(list, 'month').map((r) => [r.period, r.invoices, r.collected, r.taxable, r.tax]), [['2026-12', 1, 500, 466, 34], ['2026-11', 2, 3600, 3356, 244]]);
  assert.deepStrictEqual(inv.taxSummary(list, 'quarter').map((r) => [r.period, r.invoices, r.tax]), [['2026 Q4', 3, 278]]);
  assert.match(inv.taxCsv(inv.taxSummary(list, 'month')), /2026-11,2,2,36\.00,33\.56,2\.44,0\.00/);
});

test('the printed invoice shows pre-tax prices, the tax line and the quoted total, and escapes text', () => {
  const s = store();
  const cards = [card('r1', 'Ragavan <script>', 1, 45, { finish: 'foil', treatment: ['showcase'] }), card('r2', 'Bolt', 2, 1)];
  const d = inv.newDraft(cards);
  d.lines[0].priceCents = 2000; d.lines[1].priceCents = 300; d.lines[1].qty = 2;
  d.buyer = { name: 'Sam & Co', contact: '' };
  const draftHtml = inv.invoiceHtml(d, NC);
  assert.match(draftHtml, /DRAFT/);
  inv.finalize(s, d, cards, NC);
  const html = inv.invoiceHtml(d, { ...NC, taxRate: 9 }); // later settings changes don't touch a finished invoice
  assert.ok(!html.includes('<script>') && html.includes('Ragavan &lt;script&gt;') && html.includes('Sam &amp; Co'));
  assert.match(html, /MH2 #1 · Foil · Showcase · Near Mint/);
  assert.match(html, /\$18\.6[45]/); // $20.00 before tax (give or take the cent that keeps 2 × Bolt even)
  assert.match(html, /<td class="r">2<\/td><td class="r">\$2\.80<\/td><td class="r">\$5\.60<\/td>/);
  assert.match(html, /NC sales tax \(7\.25%\)/);
  assert.match(html, /<span>Total<\/span><span>\$26\.00<\/span>/);
  assert.ok(!html.includes('DRAFT'));
});
