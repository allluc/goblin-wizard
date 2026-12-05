'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { normalizeSale, summarize, salesCsv, primaryType, colorGroup, treatmentGroup } = require('../src/main/sales');
const { treatmentOf } = require('../src/main/scryfall');
const { listOrderSummaries, fetchPayouts } = require('../src/main/manapool');
const { parseCsvObjects } = require('../src/main/csv');

const single = (name, id, extra = {}) => ({ name, set: 'MH3', number: '1', scryfall_id: id, condition_id: 'NM', finish_id: 'NF', language_id: 'EN', ...extra });
const rawOrder = (id, created, { state = 'CA', country = 'US', buyer = 'b1', status = null, items, fee = 100 } = {}) => {
  const subtotal = items.reduce((n, [, , qty, price]) => n + qty * price, 0);
  return {
    id, label: 'L-' + id, created_at: created, latest_fulfillment_status: status, buyer_id: buyer, total_cents: subtotal + 400,
    shipping_address: { name: 'Pat Buyer', line1: '1 Main St', city: 'Springfield', state, postal_code: '12345', country },
    payment: { subtotal_cents: subtotal, shipping_cents: 400, total_cents: subtotal + 400, fee_cents: fee, net_cents: subtotal + 400 - fee },
    items: [...items.map(([name, sid, qty, price, extra]) => ({ quantity: qty, price_cents: price, product: { type: 'mtg_single', single: single(name, sid, extra) } })),
      { quantity: 1, price_cents: 5000, product: { type: 'mtg_sealed', single: null } }],
  };
};

test('normalizeSale keeps the money, state and items but no name, street or raw buyer id', () => {
  const s = normalizeSale(rawOrder('o1', '2026-11-20T10:00:00Z', { items: [['Ragavan', 'a', 2, 1500, { finish_id: 'FO' }]] }));
  assert.deepStrictEqual([s.state, s.country, s.status, s.otherItems], ['CA', 'US', 'needs shipping', 1]);
  assert.deepStrictEqual(s.payment, { subtotal: 3000, shipping: 400, total: 3400, fee: 100, net: 3300 });
  assert.deepStrictEqual(s.items.map((i) => [i.name, i.finish, i.qty, i.priceCents]), [['Ragavan', 'foil', 2, 1500]]);
  const json = JSON.stringify(s);
  for (const secret of ['Pat Buyer', '1 Main St', 'Springfield', '12345', '"b1"']) assert.ok(!json.includes(secret), secret + ' must not be stored');
  assert.match(s.buyer, /^[0-9a-f]{16}$/);
});

test('grouping helpers', () => {
  assert.deepStrictEqual(['Artifact Creature — Golem', 'Legendary Planeswalker — Jace', 'Instant // Sorcery', 'Basic Land — Forest', 'Kindred Instant', ''].map(primaryType),
    ['Creature', 'Planeswalker', 'Instant', 'Land', 'Instant', 'Unknown']);
  assert.deepStrictEqual([{ colors: [] }, { colors: ['R'] }, { colors: ['U', 'B'] }, undefined].map(colorGroup), ['Colorless', 'Red', 'Multicolor', 'Unknown']);
  assert.deepStrictEqual(treatmentOf({ frame_effects: ['legendary', 'showcase'], border_color: 'black' }), ['showcase']);
  assert.deepStrictEqual(treatmentOf({ border_color: 'borderless', full_art: true }), ['borderless', 'fullart']);
  assert.deepStrictEqual(treatmentOf({ card_faces: [{ frame_effects: ['extendedart'] }], border_color: 'black' }), ['extendedart']);
  assert.deepStrictEqual(treatmentOf({ frame_effects: ['legendary'], border_color: 'black' }), []);
  assert.deepStrictEqual([{ treatment: [] }, { treatment: ['borderless'] }, {}].map(treatmentGroup), ['Regular', 'Borderless', 'Unknown']);
});

test('summarize: totals, refunds, breakdowns, states, timeline and payouts for a range', () => {
  const now = new Date('2026-12-05T12:00:00Z');
  const orders = [
    rawOrder('o1', '2026-12-01T10:00:00Z', { state: 'CA', buyer: 'b1', items: [['Ragavan', 'a', 1, 4000], ['Bolt', 'b', 4, 100]] }),
    rawOrder('o2', '2026-12-03T10:00:00Z', { state: 'TX', buyer: 'b1', items: [['Bolt', 'b', 2, 100, { finish_id: 'FO' }]] }),
    rawOrder('o3', '2026-12-04T10:00:00Z', { state: '', country: 'CA', buyer: 'b2', items: [['Ragavan', 'a', 1, 4000]] }),
    rawOrder('o4', '2026-12-04T11:00:00Z', { state: 'NY', status: 'refunded', items: [['Ragavan', 'a', 1, 4000]] }),
    rawOrder('old', '2026-09-01T10:00:00Z', { state: 'WA', items: [['Bolt', 'b', 1, 100]] }),
  ].map(normalizeSale);
  const data = {
    orders: Object.fromEntries(orders.map((o) => [o.id, o])),
    cardInfo: { a: { type: 'Legendary Creature — Monkey Pirate', colors: ['R'], rarity: 'mythic', setName: 'Modern Horizons 2', treatment: ['showcase'] }, b: { type: 'Instant', colors: ['R'], rarity: 'common', setName: 'Modern Horizons 2', treatment: [] } },
    payouts: [
      { id: 'p1', status: 'completed', created_at: '2026-12-02T00:00:00Z', order_count: 1, gross_cents: 4800, fees_cents: 100, deductions_cents: 0, net_cents: 4700, amounts_are_estimated: false },
      { id: 'p2', status: 'uninitiated', created_at: '2026-12-04T00:00:00Z', order_count: 2, gross_cents: 4600, fees_cents: 200, deductions_cents: 0, net_cents: 4400, amounts_are_estimated: true },
    ],
    syncedAt: now.toISOString(),
  };
  const r = summarize(data, { range: '7d', now });
  const k = r.kpis;
  assert.deepStrictEqual([k.orders, k.cards, k.subtotal, k.shipping, k.fee, k.net, k.refundedOrders, k.buyers, k.repeatBuyers], [3, 8, 8600, 1200, 300, 9500, 1, 2, 1]);
  const g = (name) => r.breakdowns[name].map((e) => [e.key, e.cards, e.revenue]);
  assert.deepStrictEqual(g('type'), [['Creature', 2, 8000], ['Instant', 6, 600]]);
  assert.deepStrictEqual(g('rarity'), [['Common', 6, 600], ['Mythic', 2, 8000]]);
  assert.deepStrictEqual(g('finish'), [['Non-foil', 6, 8400], ['Foil', 2, 200]]);
  assert.deepStrictEqual(g('treatment'), [['Regular', 6, 600], ['Showcase', 2, 8000]]);
  assert.deepStrictEqual(g('price'), [['$1–5', 6, 600], ['$20–50', 2, 8000]]);
  assert.deepStrictEqual(r.states.map((s) => [s.key, s.orders, s.cards, s.revenue]), [['CA', 1, 5, 4400], ['TX', 1, 2, 200]]);
  assert.deepStrictEqual(r.countries.map((s) => [s.key, s.orders]), [['CA', 1]]); // Canada, not California
  assert.strictEqual(r.unit, 'day');
  assert.strictEqual(r.timeline.reduce((n, t) => n + t.cards, 0), 8);
  assert.deepStrictEqual(r.topCards[0], { name: 'Ragavan', setCode: 'mh3', number: '1', finish: 'normal', treatment: ['showcase'], cards: 2, revenue: 8000, orders: 2 });
  assert.deepStrictEqual(r.payoutTotals, { paid: 4700, pending: 4400 });
  // All time picks up the September order (about 3 months back), so the chart switches to weeks.
  const all = summarize(data, { range: 'all', now });
  assert.deepStrictEqual([all.kpis.orders, all.unit], [4, 'week']);
});

test('salesCsv lists every card line in the range', () => {
  const o = normalizeSale(rawOrder('o1', '2026-12-01T10:00:00Z', { state: 'OR', items: [['Bolt', 'b', 3, 125]] }));
  const rows = parseCsvObjects(salesCsv({ orders: { o1: o }, cardInfo: { b: { type: 'Instant', colors: ['R'], rarity: 'common', treatment: ['borderless'] } } }, { range: 'all' }));
  assert.deepStrictEqual(rows.map((x) => [x.Name, x.Qty, x['Unit price'], x['Line total'], x.Type, x.Color, x.Treatment, x['Ship to']]), [['Bolt', '3', '1.25', '3.75', 'Instant', 'Red', 'Borderless', 'OR']]);
});

const json = (body) => ({ ok: true, status: 200, json: async () => body });
test('order summaries and payouts are read page by page', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url.pathname + '?' + url.searchParams.get('cursor'));
    const more = !url.searchParams.get('cursor');
    if (url.pathname.endsWith('/seller/orders')) return json({ orders: [{ id: more ? 'a' : 'b' }], pagination: { next_cursor: more ? 'c2' : null } });
    return json({ payouts: [{ id: more ? 'p1' : 'p2' }], pagination: { next_cursor: more ? 'c2' : null } });
  };
  assert.deepStrictEqual((await listOrderSummaries({ email: 'e', token: 't', fetchImpl })).map((o) => o.id), ['a', 'b']);
  assert.deepStrictEqual((await fetchPayouts({ email: 'e', token: 't', fetchImpl })).map((p) => p.id), ['p1', 'p2']);
  assert.strictEqual(seen.length, 4);
});
