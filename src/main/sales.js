'use strict';
// Sales history for the Sales tab, kept in <userData>/sales.json:
//   { orders: { [id]: sale }, payouts: [...], cardInfo: { [scryfallId]: {...} }, syncedAt }
// Only what the charts need is kept from each Mana Pool order: no buyer name or street address, just the
// state and country it ships to and a one-way hash of the buyer id (to count repeat buyers).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { normalizeSingle } = require('./manapool');
const { toCsv } = require('./csv');

class SalesStore {
  constructor(dir) {
    this.file = path.join(dir, 'sales.json');
    this.data = { orders: {}, payouts: [], cardInfo: {}, syncedAt: null };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { /* first sync */ }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

const cents = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function normalizeSale(o) {
  const a = o.shipping_address || {}, p = o.payment || {};
  const items = [];
  let otherItems = 0;
  for (const it of o.items || []) {
    const s = it.product && it.product.single;
    if (!s) { otherItems += Number(it.quantity ?? 1); continue; }
    items.push({ ...normalizeSingle(s), qty: Number(it.quantity ?? 1), priceCents: cents(it.price_cents) });
  }
  const subtotal = p.subtotal_cents ?? items.reduce((n, i) => n + i.priceCents * i.qty, 0);
  const total = p.total_cents ?? o.total_cents ?? subtotal;
  return {
    id: String(o.id), label: o.label || '', createdAt: o.created_at || '', status: o.latest_fulfillment_status || 'needs shipping',
    country: String(a.country || '').toUpperCase(), state: String(a.state || '').toUpperCase(),
    buyer: o.buyer_id ? crypto.createHash('sha256').update(String(o.buyer_id)).digest('hex').slice(0, 16) : '',
    payment: { subtotal: cents(subtotal), shipping: cents(p.shipping_cents ?? total - subtotal), total: cents(total), fee: cents(p.fee_cents), net: cents(p.net_cents ?? total - cents(p.fee_cents)) },
    items, otherItems,
  };
}

// ---- grouping
const TYPES = ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land'];
function primaryType(typeLine) {
  const front = String(typeLine || '').split('//')[0];
  return TYPES.find((t) => front.includes(t)) || (front ? 'Other' : 'Unknown');
}
const COLOR_NAME = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };
function colorGroup(info) {
  if (!info) return 'Unknown';
  const c = info.colors || [];
  return c.length === 0 ? 'Colorless' : c.length > 1 ? 'Multicolor' : COLOR_NAME[c[0]] || 'Other';
}
const BANDS = [[100, 'Under $1'], [500, '$1–5'], [2000, '$5–20'], [5000, '$20–50'], [10000, '$50–100'], [Infinity, '$100+']];
const band = (c) => BANDS.find(([max]) => c < max)[1];
const FINISH = { normal: 'Non-foil', foil: 'Foil', etched: 'Etched' };
const COND = { near_mint: 'Near Mint', lightly_played: 'Lightly Played', moderately_played: 'Moderately Played', heavily_played: 'Heavily Played', damaged: 'Damaged' };
const LANG = { en: 'English', ja: 'Japanese', de: 'German', fr: 'French', it: 'Italian', es: 'Spanish', pt: 'Portuguese', ko: 'Korean', ru: 'Russian', zhs: 'Chinese (Simpl.)', zht: 'Chinese (Trad.)' };
const TREATMENT = { showcase: 'Showcase', extendedart: 'Extended art', borderless: 'Borderless', fullart: 'Full art' };
// One label per card: the first special treatment, or Regular.
const treatmentGroup = (ci) => (!ci || !Array.isArray(ci.treatment) ? 'Unknown' : TREATMENT[ci.treatment[0]] || 'Regular');
const RARITY = { common: 'Common', uncommon: 'Uncommon', rare: 'Rare', mythic: 'Mythic', special: 'Special', bonus: 'Bonus' };

// Fixed category orders, so the same group always sits in the same place; sets and states sort by size instead.
const ORDER = {
  type: [...TYPES, 'Other', 'Unknown'], color: ['White', 'Blue', 'Black', 'Red', 'Green', 'Multicolor', 'Colorless', 'Other', 'Unknown'],
  rarity: ['Common', 'Uncommon', 'Rare', 'Mythic', 'Special', 'Bonus', 'Unknown'], price: BANDS.map(([, l]) => l),
  finish: ['Non-foil', 'Foil', 'Etched'], treatment: ['Regular', 'Showcase', 'Borderless', 'Extended art', 'Full art', 'Unknown'], condition: [...Object.values(COND), 'Other'],
};

const RANGES = { '7d': 7, '30d': 30, '90d': 90, '12m': 365, all: null };

// Everything the Sales tab shows for one date range. Refunded orders count only in `refunded`.
function summarize(data, { range = '30d', now = new Date() } = {}) {
  const days = RANGES[range] === undefined ? 30 : RANGES[range];
  const from = days ? new Date(now.getTime() - days * 86400000) : null;
  const all = Object.values(data.orders).filter((o) => o.createdAt && (!from || new Date(o.createdAt) >= from));
  const refunded = all.filter((o) => o.status === 'refunded');
  const orders = all.filter((o) => o.status !== 'refunded').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const info = data.cardInfo || {};

  const k = { orders: orders.length, cards: 0, subtotal: 0, shipping: 0, total: 0, fee: 0, net: 0, refundedOrders: refunded.length, refundedCents: 0, buyers: 0, repeatBuyers: 0 };
  for (const o of refunded) k.refundedCents += o.payment.total;
  const groups = { type: {}, color: {}, rarity: {}, set: {}, price: {}, finish: {}, treatment: {}, condition: {}, language: {} };
  const add = (g, key, qty, rev, extra) => { const e = groups[g][key] || (groups[g][key] = { key, cards: 0, revenue: 0, ...extra }); e.cards += qty; e.revenue += rev; };
  const cards = {}, states = {}, countries = {}, buyers = {};

  for (const o of orders) {
    for (const f of ['subtotal', 'shipping', 'total', 'fee', 'net']) k[f] += o.payment[f];
    if (o.buyer) buyers[o.buyer] = (buyers[o.buyer] || 0) + 1;
    let qty = 0;
    for (const it of o.items) {
      const rev = it.priceCents * it.qty, ci = info[it.scryfallId];
      qty += it.qty;
      add('type', primaryType(ci && ci.type), it.qty, rev);
      add('color', colorGroup(ci), it.qty, rev);
      add('rarity', (ci && RARITY[ci.rarity]) || 'Unknown', it.qty, rev);
      add('set', it.setCode.toUpperCase(), it.qty, rev, { label: ci && ci.setName ? ci.setName : '' });
      add('price', band(it.priceCents), it.qty, rev);
      add('finish', FINISH[it.finish] || it.finish, it.qty, rev);
      add('treatment', treatmentGroup(ci), it.qty, rev);
      add('condition', COND[it.condition] || 'Other', it.qty, rev);
      add('language', LANG[it.language] || it.language.toUpperCase(), it.qty, rev);
      const ck = [it.scryfallId || `${it.setCode}:${it.number}:${it.name}`, it.finish].join('|');
      const c = cards[ck] || (cards[ck] = { name: it.name, setCode: it.setCode, number: it.number, finish: it.finish, treatment: (ci && ci.treatment) || [], cards: 0, revenue: 0, orders: 0 });
      c.cards += it.qty; c.revenue += rev; c.orders++;
    }
    k.cards += qty;
    const place = o.country === 'US' || !o.country ? states : countries;
    const pk = o.country === 'US' || !o.country ? (o.state || '??') : o.country;
    const pe = place[pk] || (place[pk] = { key: pk, orders: 0, cards: 0, revenue: 0 });
    pe.orders++; pe.cards += qty; pe.revenue += o.payment.subtotal;
  }
  k.buyers = Object.keys(buyers).length;
  k.repeatBuyers = Object.values(buyers).filter((n) => n > 1).length;

  const sortGroup = (g) => {
    const list = Object.values(groups[g]);
    const order = ORDER[g];
    return order ? list.sort((a, b) => (order.indexOf(a.key) + 1 || 99) - (order.indexOf(b.key) + 1 || 99)) : list.sort((a, b) => b.revenue - a.revenue || b.cards - a.cards);
  };
  const breakdowns = {};
  for (const g of Object.keys(groups)) breakdowns[g] = sortGroup(g);

  // Timeline: days up to a month, weeks (starting Monday) up to ~6 months, months beyond.
  const first = from || (orders[0] ? new Date(orders[0].createdAt) : now);
  const span = (now - first) / 86400000;
  const unit = span <= 31 ? 'day' : span <= 186 ? 'week' : 'month';
  const bucketStart = (d) => {
    const x = new Date(d.getFullYear(), d.getMonth(), unit === 'month' ? 1 : d.getDate());
    if (unit === 'week') x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  };
  const next = (d) => (unit === 'day' ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1) : unit === 'week' ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7) : new Date(d.getFullYear(), d.getMonth() + 1, 1));
  const timeline = [];
  const idx = new Map();
  for (let d = bucketStart(first); d <= now; d = next(d)) { idx.set(d.getTime(), timeline.length); timeline.push({ start: d.toISOString(), orders: 0, cards: 0, revenue: 0, net: 0 }); }
  for (const o of orders) {
    const i = idx.get(bucketStart(new Date(o.createdAt)).getTime());
    if (i == null) continue;
    const t = timeline[i];
    t.orders++; t.revenue += o.payment.subtotal; t.net += o.payment.net; t.cards += o.items.reduce((n, it) => n + it.qty, 0);
  }

  const payouts = (data.payouts || []).filter((p) => !from || new Date(p.created_at) >= from).map((p) => ({
    id: p.id, status: p.status, createdAt: p.created_at, completedAt: p.completed_at || p.transferred_at || null, orders: p.order_count,
    gross: p.gross_cents, fees: p.fees_cents, deductions: p.deductions_cents, net: p.net_cents, estimated: !!p.amounts_are_estimated,
  }));
  const paid = payouts.filter((p) => !p.estimated && p.status === 'completed').reduce((n, p) => n + p.net, 0);
  const pending = (data.payouts || []).filter((p) => p.status !== 'completed' && p.status !== 'failed').reduce((n, p) => n + (p.net_cents || 0), 0);

  return {
    range, from: from ? from.toISOString() : null, syncedAt: data.syncedAt, totalOrdersStored: Object.keys(data.orders).length,
    kpis: k, timeline, unit, breakdowns,
    states: Object.values(states).sort((a, b) => b.revenue - a.revenue), countries: Object.values(countries).sort((a, b) => b.revenue - a.revenue),
    topCards: Object.values(cards).sort((a, b) => b.revenue - a.revenue || b.cards - a.cards).slice(0, 50),
    payouts, payoutTotals: { paid, pending },
  };
}

// Every card line sold in the range, for a spreadsheet.
function salesCsv(data, { range = '30d', now = new Date() } = {}) {
  const days = RANGES[range] === undefined ? 30 : RANGES[range];
  const from = days ? new Date(now.getTime() - days * 86400000) : null;
  const rows = [];
  const info = data.cardInfo || {};
  for (const o of Object.values(data.orders).sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (from && new Date(o.createdAt) < from) continue;
    for (const it of o.items) {
      const ci = info[it.scryfallId];
      rows.push({
        Date: o.createdAt.slice(0, 10), Order: o.label || o.id, Status: o.status, Name: it.name, Set: it.setCode.toUpperCase(), Number: it.number,
        Finish: it.finish, Treatment: treatmentGroup(ci), Condition: it.condition, Language: it.language, Qty: it.qty, 'Unit price': (it.priceCents / 100).toFixed(2),
        'Line total': ((it.priceCents * it.qty) / 100).toFixed(2), Type: primaryType(ci && ci.type), Color: colorGroup(ci), Rarity: ci ? ci.rarity : '',
        'Ship to': o.country === 'US' ? o.state : o.country,
      });
    }
  }
  const H = ['Date', 'Order', 'Status', 'Name', 'Set', 'Number', 'Finish', 'Treatment', 'Condition', 'Language', 'Qty', 'Unit price', 'Line total', 'Type', 'Color', 'Rarity', 'Ship to'];
  return toCsv(H, rows);
}

module.exports = { SalesStore, normalizeSale, summarize, salesCsv, primaryType, colorGroup, treatmentGroup, RANGES };
