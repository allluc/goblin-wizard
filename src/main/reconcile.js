'use strict';
// Compares Goblin Wizard's inventory with the seller's Mana Pool listings. Read only: nothing here changes either side.
//
// Cards are matched by printing (Scryfall id, or set + number + name), finish, condition (Mint counts as Near Mint)
// and language. Mana Pool has no
// locations, so Goblin Wizard's copies are added up across the locations being checked.
//
// Orders that sold on Mana Pool but have not been applied here yet ("unsynced") already lowered the Mana Pool
// quantity, so they are subtracted from Goblin Wizard's count before comparing. A difference they fully account for
// is "explained", not a problem.
//
// Groups, most urgent first:
//   over     — Mana Pool lists more than you have (you could sell a card you cannot ship)
//   missing  — listed on Mana Pool, none in the checked locations
//   under    — you have more than Mana Pool lists (unlisted stock)
//   explained — differs only by unsynced orders
//   prices   — listings Mana Pool flags as over- or underpriced

const { toCsv } = require('./csv');

const LIMIT = 500; // rows per group sent to the screen; the CSV export has all of them

// Mana Pool's best grade is Near Mint, so a card ManaBox calls Mint is listed there as NM: compare them as one grade.
const grade = (cond) => (cond === 'mint' ? 'near_mint' : cond || '');

function identity(c) {
  const printing = c.scryfallId || `${c.setCode}:${c.number}:${String(c.name || '').toLowerCase()}`;
  return [printing, c.finish || 'normal', grade(c.condition), c.language || 'en'].join('|');
}

const order = (a, b) => a.name.localeCompare(b.name) || a.setCode.localeCompare(b.setCode) ||
  String(a.number).localeCompare(String(b.number), undefined, { numeric: true }) || a.condition.localeCompare(b.condition);

function describe(c) {
  return { name: c.name, setCode: c.setCode, number: c.number, finish: c.finish || 'normal', condition: grade(c.condition), language: c.language || 'en' };
}

// locations: array of location names to check, or null/empty for all of them.
function reconcile({ cards, listings, unsyncedOrders = [], locations = null }) {
  const scope = locations && locations.length ? new Set(locations) : null;
  const gw = new Map(), elsewhere = new Map(), mp = new Map(), pending = new Map();

  for (const c of cards) {
    if (!(c.qty > 0)) continue;
    const k = identity(c), target = !scope || scope.has(c.binder) ? gw : elsewhere;
    const e = target.get(k) || { ...describe(c), qty: 0, where: {}, priceUsd: c.price ?? null };
    e.qty += c.qty; e.where[c.binder] = (e.where[c.binder] || 0) + c.qty;
    target.set(k, e);
  }
  for (const l of listings) {
    const k = identity(l), e = mp.get(k);
    if (e) { e.qty += l.qty; continue; } // one listing per product is normal, but never double count
    mp.set(k, { ...describe(l), qty: l.qty, priceCents: l.priceCents, marketCents: l.marketCents, anomaly: l.anomaly });
  }
  for (const o of unsyncedOrders) for (const it of o.items) {
    const k = identity(it), e = pending.get(k) || { qty: 0, orders: [] };
    e.qty += it.qty; e.orders.push(o.label || o.id);
    pending.set(k, e);
  }

  const over = [], missing = [], under = [], explained = [];
  let matched = 0;
  for (const k of new Set([...gw.keys(), ...mp.keys()])) {
    const g = gw.get(k), m = mp.get(k), p = pending.get(k);
    const have = g ? g.qty : 0, listed = m ? m.qty : 0, sold = p ? p.qty : 0;
    const expected = Math.max(0, have - sold);
    if (!have && !listed) continue; // sold-out listing for a card you don't have: nothing to check
    const other = elsewhere.get(k);
    const row = {
      ...(g || m), have, listed, unsynced: sold, expected, diff: listed - expected,
      locations: g ? g.where : {}, otherLocations: other ? other.where : {},
      orders: p ? [...new Set(p.orders)] : [], priceCents: m ? m.priceCents : null,
    };
    if (listed === expected) { if (listed !== have) explained.push(row); else matched++; }
    else if (listed > expected) (have ? over : missing).push(row);
    else under.push(row);
  }

  const prices = [];
  for (const m of mp.values()) {
    if (!m.anomaly || !(m.qty > 0)) continue;
    prices.push({ ...describe(m), listed: m.qty, priceCents: m.priceCents, marketCents: m.marketCents, anomaly: m.anomaly.type, ratio: m.anomaly.ratio });
  }

  const groups = { over, missing, under, explained, prices };
  for (const list of Object.values(groups)) list.sort(order);
  return {
    checkedAt: new Date().toISOString(),
    scope: scope ? [...scope] : null,
    totals: {
      gwCopies: [...gw.values()].reduce((n, e) => n + e.qty, 0),
      mpCopies: [...mp.values()].reduce((n, e) => n + e.qty, 0),
      mpListings: listings.length,
      unsyncedOrders: unsyncedOrders.length,
      matched,
    },
    groups,
  };
}

// The result as { total, items } per group, cut to `limit` rows each (the Reconcile tab asks for all of them so it can
// sort the whole group, then shows LIMIT rows).
function forScreen(r, limit = LIMIT) {
  const groups = {};
  for (const [k, list] of Object.entries(r.groups)) groups[k] = { total: list.length, items: list.slice(0, limit) };
  return { ...r, groups };
}

const GROUP_LABEL = {
  over: 'Mana Pool lists more than you have', missing: 'Listed on Mana Pool, not in Goblin Wizard',
  under: 'You have more than Mana Pool lists', explained: 'Explained by unsynced orders',
};
const where = (o) => Object.entries(o).map(([l, n]) => `${l} x${n}`).join('; ');
function mismatchesCsv(r) {
  const rows = [];
  for (const g of ['over', 'missing', 'under', 'explained']) for (const x of r.groups[g]) {
    rows.push({
      Problem: GROUP_LABEL[g], Name: x.name, Set: String(x.setCode).toUpperCase(), Number: x.number, Finish: x.finish, Condition: x.condition, Language: x.language,
      'Goblin Wizard qty': x.have, 'Unsynced orders qty': x.unsynced || '', 'Mana Pool qty': x.listed, Difference: x.diff,
      'Goblin Wizard locations': where(x.locations), 'Other locations': where(x.otherLocations), 'Unsynced orders': x.orders.join(', '),
      'Mana Pool price': x.priceCents == null ? '' : (x.priceCents / 100).toFixed(2),
    });
  }
  for (const x of r.groups.prices) {
    rows.push({
      Problem: `Mana Pool flags this price as ${x.anomaly}`, Name: x.name, Set: String(x.setCode).toUpperCase(), Number: x.number, Finish: x.finish,
      Condition: x.condition, Language: x.language, 'Mana Pool qty': x.listed,
      'Mana Pool price': x.priceCents == null ? '' : (x.priceCents / 100).toFixed(2),
      'Market price': x.marketCents == null ? '' : (x.marketCents / 100).toFixed(2),
    });
  }
  const H = ['Problem', 'Name', 'Set', 'Number', 'Finish', 'Condition', 'Language', 'Goblin Wizard qty', 'Unsynced orders qty', 'Mana Pool qty', 'Difference',
    'Goblin Wizard locations', 'Other locations', 'Unsynced orders', 'Mana Pool price', 'Market price'];
  return toCsv(H, rows);
}

module.exports = { reconcile, forScreen, mismatchesCsv, identity, LIMIT };
