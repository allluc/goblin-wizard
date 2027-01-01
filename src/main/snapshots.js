'use strict';
// Point-in-time copies of the inventory, kept in <userData>/snapshots/.
// Each snapshot is one JSON file ({ meta, cards, appliedOrders, takenByOrder }); index.json lists their metas so the
// sidebar never has to read every snapshot.
//
// Kinds:
//   import  — taken automatically right after each CSV upload; the newest 5 are kept
//   edit    — taken automatically just before an upload, move, delete or merge changes the inventory; the newest 10 are kept
//   orders  — taken automatically just before orders are removed from the inventory; the newest 10 are kept
//   invoice — taken automatically just before an invoice is finished or voided; the newest 10 are kept
//   restore — taken automatically just before a restore, so the restore can be undone; the newest 1 is kept
//   manual  — saved by the user; kept until the user deletes it
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeAtomic } = require('./json-file');
const { printingKey } = require('./manabox');

const KEEP = { import: 5, restore: 1, edit: 10, orders: 10, invoice: 10 };

function summarize(cards) {
  return {
    rows: cards.length,
    copies: cards.reduce((n, c) => n + (c.qty || 0), 0),
    locations: new Set(cards.map((c) => c.binder)).size,
    value: Math.round(cards.reduce((n, c) => n + (c.price ?? 0) * (c.qty || 0), 0) * 100) / 100,
  };
}

class Snapshots {
  constructor(dir, { now = () => new Date(), keep = KEEP } = {}) {
    this.dir = dir; this.now = now; this.keep = keep;
    this.indexFile = path.join(dir, 'index.json');
  }

  fileFor(id) {
    if (!/^[\w-]+$/.test(String(id))) throw new Error('Not a valid snapshot id.');
    return path.join(this.dir, id + '.json');
  }

  // Newest first. Rebuilt from the snapshot files if index.json is missing or damaged.
  list() {
    let metas;
    try { metas = JSON.parse(fs.readFileSync(this.indexFile, 'utf8')); if (!Array.isArray(metas)) throw new Error('bad index'); }
    catch { metas = this.rebuildIndex(); }
    return metas.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  rebuildIndex() {
    let names = [];
    try { names = fs.readdirSync(this.dir).filter((f) => f.endsWith('.json') && f !== 'index.json'); } catch { return []; }
    const metas = [];
    for (const f of names) {
      try { const s = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8')); if (s && s.meta && s.meta.id) metas.push(s.meta); } catch { /* skip unreadable file */ }
    }
    if (metas.length) this.saveIndex(metas);
    return metas;
  }

  saveIndex(metas) { fs.mkdirSync(this.dir, { recursive: true }); writeAtomic(this.indexFile, JSON.stringify(metas)); }

  // Writes the snapshot file before touching the index, so a crash never leaves an index entry without its data.
  create({ cards, appliedOrders = [], takenByOrder = {} }, { label = '', kind = 'manual' } = {}) {
    if (!['manual', 'import', 'restore', 'edit', 'orders', 'invoice'].includes(kind)) throw new Error('Unknown snapshot kind: ' + kind);
    const at = this.now();
    const id = at.toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(3).toString('hex');
    const meta = { id, createdAt: at.toISOString(), kind, label: String(label).trim().slice(0, 100) || 'Manual snapshot', ...summarize(cards) };
    fs.mkdirSync(this.dir, { recursive: true });
    writeAtomic(this.fileFor(id), JSON.stringify({ meta, cards, appliedOrders, takenByOrder }));
    // list() may rebuild a missing index from the folder, which already holds this file: never list it twice.
    this.saveIndex(this.prune(this.list().filter((m) => m.id !== id).concat(meta)));
    return meta;
  }

  // For each automatic kind, keeps the newest KEEP[kind] and deletes the rest. Manual snapshots are never pruned.
  prune(metas) {
    const drop = new Set();
    for (const [kind, n] of Object.entries(this.keep)) {
      metas.filter((m) => m.kind === kind).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(n).forEach((m) => drop.add(m.id));
    }
    for (const id of drop) { try { fs.unlinkSync(this.fileFor(id)); } catch { /* already gone */ } }
    return metas.filter((m) => !drop.has(m.id));
  }

  get(id) {
    const s = JSON.parse(fs.readFileSync(this.fileFor(id), 'utf8'));
    if (!s || !Array.isArray(s.cards)) throw new Error('That snapshot file is damaged and cannot be restored.');
    return { meta: s.meta, cards: s.cards, appliedOrders: Array.isArray(s.appliedOrders) ? s.appliedOrders : [], takenByOrder: s.takenByOrder || {} };
  }

  // The newest snapshot that can actually be read, or null.
  latest() {
    for (const m of this.list()) { try { return this.get(m.id); } catch { /* damaged: try the next one */ } }
    return null;
  }

  remove(id) {
    try { fs.unlinkSync(this.fileFor(id)); } catch { /* already gone */ }
    this.saveIndex(this.list().filter((m) => m.id !== id));
  }
}

// What replacing `current` with `target` would change. Rows are matched by card identity
// (Scryfall id or set/number/name, finish, condition, language, misprint, altered) plus Location, since
// re-uploads give rows new ids. Quantities of matching rows are added together.
//   added   — in the snapshot, missing now (restoring brings them back)
//   removed — here now, not in the snapshot (restoring removes them)
//   changed — in both, with a different quantity
const DIFF_LIMIT = 500;
function cardIdentity(c) {
  return [printingKey(c), c.finish, c.condition, c.language, !!c.misprint, !!c.altered].join('|');
}
function diffInventories(current, target) {
  const agg = (cards) => {
    const m = new Map();
    for (const c of cards) {
      if (!(c.qty > 0)) continue;
      const k = cardIdentity(c) + '\u0000' + c.binder, e = m.get(k);
      if (e) e.qty += c.qty;
      else m.set(k, { name: c.name, setCode: c.setCode, number: c.number, finish: c.finish, condition: c.condition, language: c.language, location: c.binder, qty: c.qty, price: c.price ?? null });
    }
    return m;
  };
  const now = agg(current), then = agg(target), added = [], removed = [], changed = [];
  for (const [k, t] of then) {
    const c = now.get(k);
    if (!c) added.push({ ...t, from: 0, to: t.qty });
    else if (c.qty !== t.qty) changed.push({ ...t, from: c.qty, to: t.qty });
  }
  for (const [k, c] of now) if (!then.has(k)) removed.push({ ...c, from: c.qty, to: 0 });
  const order = (a, b) => a.location.localeCompare(b.location, undefined, { numeric: true }) || a.name.localeCompare(b.name);
  const cap = (list) => ({ total: list.length, items: list.sort(order).slice(0, DIFF_LIMIT) });
  return { current: summarize(current), target: summarize(target), added: cap(added), removed: cap(removed), changed: cap(changed), same: !added.length && !removed.length && !changed.length };
}

module.exports = { Snapshots, summarize, diffInventories, KEEP };
