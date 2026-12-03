'use strict';
const { toCsv } = require('./csv');

const CONDITION_ORDER = ['near_mint', 'lightly_played', 'moderately_played', 'heavily_played', 'damaged'];

function candidates(cards, item) {
  const sameCard = (c) => item.scryfallId
    ? c.scryfallId === item.scryfallId
    : c.setCode === item.setCode && c.number === item.number && c.name.toLowerCase() === item.name.toLowerCase();
  return cards.filter((c) => c.qty > 0 && sameCard(c) && c.finish === item.finish &&
    (!item.language || c.language === item.language));
}

// Rank rows to take stock from: exact condition first, then nearest condition.
function ranked(rows, condition) {
  const idx = (c) => CONDITION_ORDER.indexOf(c);
  const want = idx(condition);
  return [...rows].sort((a, b) => {
    const da = want < 0 ? 0 : Math.abs(idx(a.condition) - want);
    const db = want < 0 ? 0 : Math.abs(idx(b.condition) - want);
    return da - db || a.binder.localeCompare(b.binder);
  });
}

// Build a pull list from orders: aggregated by card, with locations in the collection.
function buildPullList(orders, cards) {
  const lines = new Map();
  for (const o of orders) for (const it of o.items) {
    const k = [it.scryfallId || `${it.setCode}:${it.number}`, it.finish, it.condition, it.language].join('|');
    const l = lines.get(k) || { ...it, qty: 0, orders: [] };
    l.qty += it.qty; l.orders.push(o.label || o.id);
    lines.set(k, l);
  }
  const out = [];
  for (const l of lines.values()) {
    const rows = ranked(candidates(cards, l), l.condition);
    const available = rows.reduce((n, r) => n + r.qty, 0);
    let remaining = l.qty;
    const locations = [];
    for (const r of rows) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, r.qty);
      locations.push(`${r.binder} x${take}${r.condition !== l.condition ? ` (${r.condition})` : ''}`);
      remaining -= take;
    }
    out.push({
      name: l.name, setCode: l.setCode, number: l.number, finish: l.finish, condition: l.condition,
      qty: l.qty, location: locations.join('; '), shortfall: Math.max(0, l.qty - available),
      orders: [...new Set(l.orders)].join(' '),
    });
  }
  return out.sort((a, b) => (a.location || '~').localeCompare(b.location || '~') ||
    a.setCode.localeCompare(b.setCode) || a.number.localeCompare(b.number, undefined, { numeric: true }));
}

function pullListCsv(lines) {
  const H = ['Location', 'Qty', 'Name', 'Set', 'Number', 'Finish', 'Condition', 'Orders', 'Shortfall'];
  return toCsv(H, lines.map((l) => ({
    Location: l.location, Qty: l.qty, Name: l.name, Set: l.setCode.toUpperCase(), Number: l.number,
    Finish: l.finish, Condition: l.condition, Orders: l.orders, Shortfall: l.shortfall || '',
  })));
}

// Decrement stock for orders (mutates cards). Returns { unmatched } for items we couldn't fully cover.
function applyOrders(orders, cards) {
  const unmatched = [];
  for (const o of orders) for (const it of o.items) {
    let remaining = it.qty;
    for (const r of ranked(candidates(cards, it), it.condition)) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, r.qty);
      r.qty -= take; remaining -= take;
    }
    if (remaining > 0) unmatched.push({ order: o.label || o.id, name: it.name, setCode: it.setCode, number: it.number, missing: remaining });
  }
  return { unmatched };
}

module.exports = { buildPullList, pullListCsv, applyOrders };
