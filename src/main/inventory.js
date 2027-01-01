'use strict';
const { cardKey } = require('./manabox');
const { toCsv } = require('./csv');

const CONDITION_ORDER = ['near_mint', 'lightly_played', 'moderately_played', 'heavily_played', 'damaged'];
// ManaBox's Mint is Mana Pool's Near Mint (its best grade), so it ranks with Near Mint.
const rank = (c) => CONDITION_ORDER.indexOf(c === 'mint' ? 'near_mint' : c);

function candidates(cards, item) {
  const sameCard = (c) => item.scryfallId
    ? c.scryfallId === item.scryfallId
    : c.setCode === item.setCode && c.number === item.number && c.name.toLowerCase() === item.name.toLowerCase();
  return cards.filter((c) => c.qty > 0 && sameCard(c) && c.finish === item.finish &&
    (!item.language || c.language === item.language));
}

// Rank rows to take stock from: nearest condition first (Mint counts as Near Mint), exact condition breaking ties.
function ranked(rows, condition) {
  const want = rank(condition);
  const dist = (c) => (want < 0 ? 0 : 2 * Math.abs(rank(c) - want)) + (c === condition ? 0 : 1);
  return [...rows].sort((a, b) => {
    return dist(a.condition) - dist(b.condition) || a.binder.localeCompare(b.binder);
  });
}

// Decides which copies go to which order, for both the pick sheet and the stock that Apply removes, so the two always
// agree. Copies in exactly the condition an order asked for are given out first, across all the orders; what is still
// missing is then filled with the nearest condition, in order. Returns [{ order, item, row, qty }], with row null for
// copies that aren't in stock. Cards are not modified.
function allocate(orders, cards) {
  const wants = orders.flatMap((order) => order.items.map((item) => ({ order, item, need: item.qty, rows: ranked(candidates(cards, item), item.condition) })));
  const left = new Map(), out = []; // left: row -> copies not given out yet
  const take = (w, rows) => {
    for (const row of rows) {
      const qty = Math.min(w.need, left.has(row) ? left.get(row) : row.qty);
      if (qty <= 0) continue;
      left.set(row, (left.has(row) ? left.get(row) : row.qty) - qty);
      w.need -= qty;
      out.push({ order: w.order, item: w.item, row, qty });
    }
  };
  for (const w of wants) take(w, w.rows.filter((r) => r.condition === w.item.condition));
  for (const w of wants) take(w, w.rows);
  for (const w of wants) if (w.need > 0) out.push({ order: w.order, item: w.item, row: null, qty: w.need });
  return out;
}

// Batch pick sheet. One line per (card, stock row), so every line says exactly where to pull from and
// which orders those copies are for.
function buildPullList(orders, cards) {
  const groups = new Map();
  for (const a of allocate(orders, cards)) {
    const it = a.item;
    const k = [it.scryfallId || `${it.setCode}:${it.number}`, it.finish, it.condition, it.language, a.row ? a.row.id : ''].join('|');
    const g = groups.get(k) || { item: it, row: a.row, units: [] };
    for (let i = 0; i < a.qty; i++) g.units.push(a.order.label || a.order.id);
    groups.set(k, g);
  }
  const lines = [...groups.values()].map(({ item, row, units }) => (row
    ? line(item, row.binder, row.condition, units)
    : { ...line(item, 'NOT IN COLLECTION', item.condition, units), shortfall: units.length }));
  return lines.sort((a, b) => (a.location === 'NOT IN COLLECTION') - (b.location === 'NOT IN COLLECTION') ||
    a.location.localeCompare(b.location, undefined, { numeric: true }) || a.setCode.localeCompare(b.setCode) ||
    a.number.localeCompare(b.number, undefined, { numeric: true }) || a.name.localeCompare(b.name));
}

function line(item, location, condition, units) {
  const byOrder = {};
  for (const u of units) byOrder[u] = (byOrder[u] || 0) + 1;
  return {
    location, name: item.name, setCode: item.setCode, number: item.number, finish: item.finish, scryfallId: item.scryfallId || '',
    condition, wantedCondition: item.condition, qty: units.length, shortfall: 0, byOrder,
    orders: Object.entries(byOrder).map(([o, n]) => (n > 1 ? `${o} x${n}` : o)).join(', '),
  };
}

function pullListCsv(lines) {
  const H = ['Picked', 'Location', 'Qty', 'Name', 'Set', 'Number', 'Finish', 'Condition', 'For orders', 'Shortfall'];
  return toCsv(H, lines.map((l) => ({
    Picked: '', Location: l.location, Qty: l.qty, Name: l.name, Set: l.setCode.toUpperCase(), Number: l.number,
    Finish: l.finish, Condition: l.condition, 'For orders': l.orders, Shortfall: l.shortfall || '',
  })));
}

// Packing list: per order, what goes in the package and where it was pulled from.
function packingListCsv(lines) {
  const rows = [];
  for (const l of lines) for (const [order, qty] of Object.entries(l.byOrder)) {
    rows.push({ Order: order, Qty: qty, Name: l.name, Set: l.setCode.toUpperCase(), Number: l.number, Finish: l.finish, Condition: l.condition, 'Pulled from': l.location });
  }
  rows.sort((a, b) => a.Order.localeCompare(b.Order) || a.Name.localeCompare(b.Name));
  return toCsv(['Order', 'Qty', 'Name', 'Set', 'Number', 'Finish', 'Condition', 'Pulled from'], rows);
}

// Decrement stock for orders (mutates cards). Returns { unmatched } for items we couldn't fully cover.
function applyOrders(orders, cards) {
  const unmatched = [];
  for (const { order, item, row, qty } of allocate(orders, cards)) {
    if (row) row.qty -= qty;
    else unmatched.push({ order: order.label || order.id, name: item.name, setCode: item.setCode, number: item.number, missing: qty });
  }
  return { unmatched };
}

// Bulk edits from the inventory table. Moving merges into an existing identical card at the destination.
function moveCards(cards, ids, location) {
  const dest = String(location || '').trim();
  if (!dest) throw new Error('Choose a location to move the cards to.');
  const want = new Set(ids);
  const out = [], byKey = new Map();
  for (const c of cards) { if (!want.has(c.id)) { out.push(c); byKey.set(cardKey(c), c); } }
  let moved = 0;
  for (const c of cards) {
    if (!want.has(c.id)) continue;
    moved += c.qty; c.binder = dest;
    const twin = byKey.get(cardKey(c));
    if (twin) twin.qty += c.qty; else { out.push(c); byKey.set(cardKey(c), c); }
  }
  return { cards: out, moved };
}
// Renames one location, or merges several into one (`to` may be one of them or a new name).
// Every card in the `from` locations moves to `to`; identical cards are combined, as with a move.
function renameLocations(cards, from, to) {
  const { src, dest } = locationEdit(from, to);
  const ids = cards.filter((c) => src.has(c.binder) && c.binder !== dest).map((c) => c.id);
  if (!ids.length) return { cards, moved: 0, rows: 0 };
  const r = moveCards(cards, ids, dest);
  return { cards: r.cards, moved: r.moved, rows: ids.length };
}
// True when the edit puts cards from different locations together (several sources, or `to` is another existing
// location), so rows can be combined and the edit can't be undone by renaming back.
function mergesLocations(cards, from, to) {
  const { src, dest } = locationEdit(from, to);
  return src.size > 1 || (!src.has(dest) && cards.some((c) => c.binder === dest));
}
function locationEdit(from, to) {
  const dest = String(to || '').trim();
  if (!dest) throw new Error('Type a name for the location.');
  const src = new Set((from || []).map(String));
  if (!src.size) throw new Error('Pick at least one location.');
  return { src, dest };
}

function removeCards(cards, ids) {
  const want = new Set(ids);
  const kept = cards.filter((c) => !want.has(c.id));
  return { cards: kept, removed: cards.length - kept.length };
}

module.exports = { moveCards, removeCards, renameLocations, mergesLocations, buildPullList, pullListCsv, packingListCsv, applyOrders };
