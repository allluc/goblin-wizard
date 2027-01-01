'use strict';
// Invoices for in-person sales, kept in <userData>/invoices.json: { nextNumber, invoices: [...] }.
//
// A draft holds lines that point at inventory rows (by id, or by card + location if the row was re-imported).
// Finishing gives it a number (INV-0001), freezes the tax rate, totals and seller details, and takes the sold
// copies out of the inventory. Voiding a finished invoice puts them back.
const path = require('node:path');
const crypto = require('node:crypto');
const { compute, DEFAULT_RULE } = require('../renderer/invoice-math');
const { cardKey } = require('./manabox');
const { toCsv } = require('./csv');
const { JsonFile } = require('./json-file');

const PAYMENTS = ['Cash', 'Venmo', 'PayPal', 'Cash App', 'Zelle', 'Card', 'Other'];
const DEFAULT_SETTINGS = { sellerName: '', sellerContact: '', taxRate: 7.25, taxLabel: 'NC sales tax', footer: 'Thank you!' };

class InvoiceStore extends JsonFile {
  constructor(dir) { super(path.join(dir, 'invoices.json'), { nextNumber: 1, invoices: [] }); }
  // A damaged file must not restart the numbering, or two invoices would share a number.
  salvage(text) {
    const next = [...text.matchAll(/"nextNumber":\s*(\d+)/g)].map((m) => Number(m[1]));
    const used = [...text.matchAll(/"number":\s*"INV-(\d+)"/g)].map((m) => Number(m[1]) + 1);
    this.data.nextNumber = [...next, ...used].filter(Number.isSafeInteger).reduce((a, b) => Math.max(a, b), 1);
  }
  get(id) {
    const inv = this.data.invoices.find((x) => x.id === id);
    if (!inv) throw new Error('That invoice no longer exists.');
    return inv;
  }
}

// A blank rate is a mistake, not 0%: someone who charges no tax types 0.
function parseTaxRate(v) {
  const rate = String(v ?? '').trim() === '' ? NaN : Number(v);
  if (!(rate >= 0 && rate <= 25)) throw new Error('Enter a sales tax rate between 0 and 25%. Type 0 if you charge no sales tax.');
  return rate;
}
const settingsOf = (s) => ({ ...DEFAULT_SETTINGS, ...(s || {}) });

// What a line remembers about its card, so the invoice still reads right after the inventory changes.
function lineFromCard(c) {
  return {
    lineId: crypto.randomUUID(), cardId: c.id, qty: 1, priceCents: null,
    marketCents: c.price != null ? Math.round(c.price * 100) : null,
    name: c.name, setCode: c.setCode, setName: c.setName || '', number: c.number, finish: c.finish, treatment: Array.isArray(c.treatment) ? c.treatment : [],
    condition: c.condition, language: c.language, binder: c.binder, scryfallId: c.scryfallId || '', key: cardKey(c),
  };
}

function newDraft(cards, now = new Date()) {
  return {
    id: crypto.randomUUID(), number: null, status: 'draft', createdAt: now.toISOString(), updatedAt: now.toISOString(),
    buyer: { name: '', contact: '' }, payment: 'Cash', note: '', rule: { ...DEFAULT_RULE }, discount: { type: 'percent', value: 0 },
    lines: cards.map(lineFromCard),
  };
}

function addCards(inv, cards) {
  const have = new Set(inv.lines.map((l) => l.cardId));
  let added = 0;
  for (const c of cards) if (!have.has(c.id)) { inv.lines.push(lineFromCard(c)); added++; }
  return added;
}

// Takes only the editable fields from the Invoices tab; the rest stays as stored.
const clampMoney = (v) => (v == null || v === '' ? null : Math.max(0, Math.min(10_000_000, Math.round(Number(v)))));
function applyEdit(inv, edit, now = new Date()) {
  if (inv.status !== 'draft') throw new Error('Only drafts can be changed.');
  const str = (v, n) => String(v ?? '').slice(0, n);
  if (edit.buyer) inv.buyer = { name: str(edit.buyer.name, 120), contact: str(edit.buyer.contact, 200) };
  if (edit.payment != null) inv.payment = PAYMENTS.includes(edit.payment) ? edit.payment : 'Other';
  if (edit.note != null) inv.note = str(edit.note, 1000);
  if (edit.rule) inv.rule = { pct: Math.max(1, Math.min(1000, Number(edit.rule.pct) || 100)), step: [1, 25, 50, 100].includes(+edit.rule.step) ? +edit.rule.step : 1, min: clampMoney(edit.rule.min) || 0 };
  if (edit.discount) inv.discount = { type: edit.discount.type === 'amount' ? 'amount' : 'percent', value: Math.max(0, Number(edit.discount.value) || 0) };
  if (Array.isArray(edit.lines)) {
    const byId = new Map(inv.lines.map((l) => [l.lineId, l]));
    inv.lines = edit.lines.filter((e) => byId.has(e.lineId)).map((e) => {
      const l = byId.get(e.lineId);
      return { ...l, qty: Math.max(1, Math.min(9999, Math.floor(Number(e.qty) || 1))), priceCents: clampMoney(e.priceCents) };
    });
  }
  inv.updatedAt = now.toISOString();
  return inv;
}

// The inventory row a line sells from: the same row if it still exists, else the same card in the same location.
const findRow = (cards, ref) => cards.find((c) => c.id === ref.cardId) || cards.find((c) => cardKey(c) === ref.key);

// Takes the sold copies out of `cards` (mutates). Throws, changing nothing, if any row is missing or short.
function finalize(store, inv, cards, settings, now = new Date()) {
  if (inv.status !== 'draft') throw new Error('This invoice is already finished.');
  if (!inv.lines.length) throw new Error('Add at least one card to the invoice first.');
  const s = settingsOf(settings);
  const totals = compute(inv, s.taxRate);
  if (totals.missing) throw new Error(`${totals.missing} card${totals.missing === 1 ? ' has' : 's have'} no price. Type a price for ${totals.missing === 1 ? 'it' : 'them'} first.`);
  const need = new Map(), problems = [];
  for (const l of inv.lines) {
    const row = findRow(cards, l);
    if (!row) { problems.push(`${l.name} (${l.binder}) is no longer in your inventory`); continue; }
    need.set(row, (need.get(row) || 0) + l.qty);
  }
  for (const [row, n] of need) if (row.qty < n) problems.push(`${row.name} (${row.binder}): selling ${n}, you have ${row.qty}`);
  if (problems.length) throw new Error('Not enough stock: ' + problems.join('; ') + '.');
  inv.deducted = [];
  for (const l of inv.lines) {
    const row = findRow(cards, l);
    row.qty -= l.qty;
    const { qty, ...card } = row;
    inv.deducted.push({ lineId: l.lineId, cardId: row.id, key: cardKey(row), qty: l.qty, card });
  }
  inv.number = 'INV-' + String(store.data.nextNumber++).padStart(4, '0');
  inv.status = 'final';
  inv.finalizedAt = now.toISOString();
  inv.taxRate = s.taxRate; inv.taxLabel = s.taxLabel;
  inv.seller = { name: s.sellerName, contact: s.sellerContact, footer: s.footer };
  inv.totals = totals;
  return inv;
}

// Puts a finished invoice's cards back (mutates `cards`). Rows that were deleted since are re-created.
function voidInvoice(inv, cards, now = new Date()) {
  if (inv.status !== 'final') throw new Error('Only finished invoices can be voided.');
  let restored = 0;
  for (const d of inv.deducted || []) {
    const row = findRow(cards, d);
    if (row) row.qty += d.qty;
    else cards.push({ ...d.card, id: crypto.randomUUID(), qty: d.qty });
    restored += d.qty;
  }
  inv.status = 'void';
  inv.voidedAt = now.toISOString();
  return restored;
}

// Totals for a sales tax return: finished invoices only (voided ones are left out), by month or quarter.
function taxSummary(invoices, period = 'month') {
  const by = new Map();
  for (const inv of invoices) {
    if (inv.status !== 'final' || !inv.totals) continue;
    const d = new Date(inv.finalizedAt);
    const key = period === 'quarter' ? `${d.getFullYear()} Q${Math.floor(d.getMonth() / 3) + 1}` : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const e = by.get(key) || { period: key, invoices: 0, cards: 0, collected: 0, taxable: 0, tax: 0, discounts: 0 };
    e.invoices++; e.cards += inv.totals.cards; e.collected += inv.totals.total; e.taxable += inv.totals.subtotal; e.tax += inv.totals.tax; e.discounts += inv.totals.discount;
    by.set(key, e);
  }
  return [...by.values()].sort((a, b) => b.period.localeCompare(a.period));
}

const usd = (c) => (c / 100).toFixed(2);
function taxCsv(rows) {
  return toCsv(['Period', 'Invoices', 'Cards', 'Collected (tax included)', 'Sales before tax', 'Sales tax collected', 'Discounts given'],
    rows.map((r) => ({ Period: r.period, Invoices: r.invoices, Cards: r.cards, 'Collected (tax included)': usd(r.collected), 'Sales before tax': usd(r.taxable), 'Sales tax collected': usd(r.tax), 'Discounts given': usd(r.discounts) })));
}

// ---- printable invoice (rendered to PDF in a hidden window with JavaScript off)
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (c) => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const COND = { mint: 'Mint', near_mint: 'Near Mint', lightly_played: 'Lightly Played', moderately_played: 'Moderately Played', heavily_played: 'Heavily Played', damaged: 'Damaged' };
const TREAT = { showcase: 'Showcase', extendedart: 'Extended Art', borderless: 'Borderless', fullart: 'Full Art' };
const FINISH = { foil: 'Foil', etched: 'Etched Foil' };

function invoiceHtml(inv, settings, now = new Date()) {
  const final = inv.status !== 'draft';
  const s = final ? { sellerName: inv.seller.name, sellerContact: inv.seller.contact, footer: inv.seller.footer, taxRate: inv.taxRate, taxLabel: inv.taxLabel } : settingsOf(settings);
  const t = final ? inv.totals : compute(inv, s.taxRate);
  const date = new Date(final ? inv.finalizedAt : now).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const lineById = new Map(t.lines.map((l) => [l.lineId, l]));
  const rows = inv.lines.map((l) => {
    const m = lineById.get(l.lineId) || { qty: l.qty, pre: 0, preEach: 0 };
    const detail = [`${String(l.setCode).toUpperCase()} #${l.number}`, FINISH[l.finish], ...(l.treatment || []).map((x) => TREAT[x]).filter(Boolean), COND[l.condition] || l.condition, l.language && l.language !== 'en' ? l.language.toUpperCase() : ''].filter(Boolean).join(' · ');
    return `<tr><td><div class="n">${esc(l.name)}</div><div class="d">${esc(detail)}</div></td><td class="r">${m.qty}</td><td class="r">${money(m.preEach)}</td><td class="r">${money(m.pre)}</td></tr>`;
  }).join('');
  const contact = (txt) => esc(txt).split(/\r?\n/).filter(Boolean).join('<br>');
  const status = inv.status === 'void' ? '<div class="stamp">VOID</div>' : !final ? '<div class="stamp draft">DRAFT</div>' : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(inv.number || 'Draft invoice')}</title><style>
  @page { size: Letter; margin: 0.6in; }
  * { box-sizing: border-box; }
  body { font: 11pt/1.4 -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; color: #1b1d24; margin: 0; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; }
  .seller .name { font-size: 18pt; font-weight: 700; } .seller .c { color: #555; margin-top: 4px; }
  .meta { text-align: right; } .meta h1 { margin: 0 0 4px; font-size: 22pt; letter-spacing: .06em; color: #5b45d6; } .meta div { color: #444; }
  .parties { display: flex; gap: 48px; margin: 28px 0 18px; } .parties h4 { margin: 0 0 4px; font-size: 8.5pt; text-transform: uppercase; letter-spacing: .08em; color: #777; }
  table { width: 100%; border-collapse: collapse; } th { text-align: left; font-size: 8.5pt; text-transform: uppercase; letter-spacing: .06em; color: #666; border-bottom: 2px solid #1b1d24; padding: 6px 8px; }
  td { padding: 8px; border-bottom: 1px solid #e3e3e8; vertical-align: top; } .r { text-align: right; white-space: nowrap; } th.r { text-align: right; }
  .n { font-weight: 600; } .d { color: #666; font-size: 9pt; }
  tr { break-inside: avoid; }
  .totals { margin-left: auto; width: 300px; margin-top: 14px; } .totals div { display: flex; justify-content: space-between; padding: 4px 8px; }
  .totals .grand { border-top: 2px solid #1b1d24; margin-top: 4px; padding-top: 8px; font-size: 14pt; font-weight: 700; }
  .totals .muted, .muted { color: #666; }
  .note { margin-top: 24px; padding: 10px 12px; background: #f4f4f7; border-radius: 6px; white-space: pre-wrap; }
  .foot { margin-top: 32px; color: #555; text-align: center; }
  .stamp { position: fixed; top: 38%; left: 0; right: 0; text-align: center; font-size: 96pt; font-weight: 800; color: rgba(200,40,60,.13); transform: rotate(-18deg); }
  .stamp.draft { color: rgba(90,90,120,.12); }
  </style></head><body>${status}
  <div class="top">
    <div class="seller"><div class="name">${esc(s.sellerName || 'Invoice')}</div>${s.sellerContact ? `<div class="c">${contact(s.sellerContact)}</div>` : ''}</div>
    <div class="meta"><h1>INVOICE</h1><div><b>${esc(inv.number || 'Draft')}</b></div><div>${esc(date)}</div></div>
  </div>
  <div class="parties">
    ${inv.buyer && (inv.buyer.name || inv.buyer.contact) ? `<div><h4>Sold to</h4><div>${esc(inv.buyer.name)}</div>${inv.buyer.contact ? `<div class="muted">${contact(inv.buyer.contact)}</div>` : ''}</div>` : ''}
    <div><h4>Payment</h4><div>${esc(inv.payment || '')}</div></div>
    <div><h4>Cards</h4><div>${t.cards}</div></div>
  </div>
  <table><thead><tr><th>Card</th><th class="r">Qty</th><th class="r">Price</th><th class="r">Amount</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="totals">
    <div><span>Subtotal</span><span>${money(t.preGross)}</span></div>
    ${t.discount ? `<div><span>Discount <span class="muted">(${money(t.discount)} off the total)</span></span><span>−${money(t.discountPre)}</span></div><div class="muted"><span>Subtotal after discount</span><span>${money(t.subtotal)}</span></div>` : ''}
    <div><span>${esc(s.taxLabel)} (${Number(t.taxRate)}%)</span><span>${money(t.tax)}</span></div>
    <div class="grand"><span>Total</span><span>${money(t.total)}</span></div>
  </div>
  ${inv.note ? `<div class="note">${esc(inv.note)}</div>` : ''}
  ${s.footer ? `<div class="foot">${esc(s.footer)}</div>` : ''}
  </body></html>`;
}

module.exports = { InvoiceStore, findRow, parseTaxRate, newDraft, addCards, applyEdit, finalize, voidInvoice, taxSummary, taxCsv, invoiceHtml, settingsOf, PAYMENTS, DEFAULT_SETTINGS };
