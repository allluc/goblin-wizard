'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const { parseCsvObjects, toCsv } = require('./csv');

const HEADERS = [
  'Binder Name', 'Binder Type', 'Name', 'Set code', 'Set name', 'Collector number', 'Foil',
  'Rarity', 'Quantity', 'ManaBox ID', 'Scryfall ID', 'Purchase price', 'Misprint', 'Altered',
  'Condition', 'Language', 'Purchase price currency',
];

const bool = (v) => String(v).trim().toLowerCase() === 'true';

// Blank or unreadable counts as one copy; 0 means none.
const quantity = (v) => { const n = parseInt(v, 10); return Number.isNaN(n) ? 1 : Math.max(0, n); };

// Which printing a card is.
const printingKey = (c) => c.scryfallId || `${c.setCode}:${c.number}:${c.name}`;
// The same card in the same location. Saved on invoice lines, so its format must not change.
function cardKey(c) {
  return [c.binder, printingKey(c), c.finish, c.condition,
    c.language, c.misprint, c.altered].join('|');
}

// Each row's Location is its "Binder Name" column; rows with that column blank get
// `fallbackLocation` (the file name), then 'Unsorted'.
function importManaboxCsv(text, { fallbackLocation } = {}) {
  const rows = parseCsvObjects(text);
  if (rows.length && !('Name' in rows[0])) throw new Error('Not a ManaBox export: missing "Name" column');
  const merged = new Map();
  for (const r of rows) {
    const card = {
      id: crypto.randomUUID(),
      binder: (r['Binder Name'] || '').trim() || fallbackLocation || 'Unsorted',
      binderType: r['Binder Type'] || 'binder',
      name: r['Name'],
      setCode: (r['Set code'] || '').toLowerCase(),
      setName: r['Set name'] || '',
      number: r['Collector number'] || '',
      finish: (r['Foil'] || 'normal').toLowerCase(),
      rarity: (r['Rarity'] || '').toLowerCase(),
      qty: quantity(r['Quantity']),
      manaboxId: r['ManaBox ID'] || '',
      scryfallId: r['Scryfall ID'] || '',
      purchasePrice: r['Purchase price'] || '',
      misprint: bool(r['Misprint']),
      altered: bool(r['Altered']),
      condition: r['Condition'] || 'near_mint',
      language: r['Language'] || 'en',
      currency: r['Purchase price currency'] || 'USD',
      price: null,
    };
    const k = cardKey(card);
    const ex = merged.get(k);
    if (ex) ex.qty += card.qty; else merged.set(k, card);
  }
  return [...merged.values()];
}

// A CSV has no prices or pictures, so uploaded cards take over what the app already knows: the row id for the same card
// in the same location (draft invoices point at it), and the price and pictures for the same printing anywhere.
const PRICE_FIELDS = ['price', 'priceSource', 'priceUpdated'], LOOK_FIELDS = ['treatment', 'images'];
function carryOver(before, incoming) {
  const rows = new Map(), priced = new Map(), looks = new Map();
  const first = (m, k, c) => { if (!m.has(k)) m.set(k, c); };
  const copy = (from, to, fields) => { if (from) for (const f of fields) if (from[f] !== undefined) to[f] = from[f]; };
  for (const c of before) {
    first(rows, cardKey(c), c);
    if (!c.scryfallId) continue;
    if (c.priceUpdated || c.price != null) first(priced, `${c.scryfallId}|${c.finish}`, c);
    if (Array.isArray(c.images) || Array.isArray(c.treatment)) first(looks, c.scryfallId, c);
  }
  for (const c of incoming) {
    const same = rows.get(cardKey(c));
    if (same) c.id = same.id;
    copy(priced.get(`${c.scryfallId}|${c.finish}`) || same, c, PRICE_FIELDS);
    copy(looks.get(c.scryfallId) || same, c, LOOK_FIELDS);
  }
}

// Imports several files at once: [{ name, text }] (or { name, error } for one that couldn't be read).
// Every location found in the files is replaced once, with the cards of all the files that name it, so two files
// for the same location add up instead of the last one winning. A file whose cards are exactly the same as an
// earlier file's (the same export picked twice) is skipped. Returns new cards; the list passed in is not changed.
function importFiles(cards, files) {
  const byLocation = new Map(), seen = new Map(), errors = [];
  for (const f of files) {
    try {
      if (f.error) throw new Error(f.error);
      const incoming = importManaboxCsv(f.text, { fallbackLocation: path.basename(f.name, path.extname(f.name)) });
      const same = JSON.stringify(incoming.map((c) => ({ ...c, id: '' })));
      if (incoming.length && seen.has(same)) throw new Error(`Skipped: it has the same cards as "${seen.get(same)}".`);
      seen.set(same, f.name);
      for (const c of incoming) {
        if (!byLocation.has(c.binder)) byLocation.set(c.binder, { rows: new Map(), files: new Set() });
        const loc = byLocation.get(c.binder), k = cardKey(c), ex = loc.rows.get(k);
        loc.files.add(f);
        if (ex) ex.qty += c.qty; else loc.rows.set(k, c);
      }
    } catch (err) { errors.push({ location: f.name, error: err.message }); }
  }
  const results = [...byLocation].map(([location, l]) => {
    const rows = [...l.rows.values()];
    return { location, rows: rows.length, copies: rows.reduce((n, c) => n + c.qty, 0), files: [...l.files].map((f) => f.name) };
  });
  const incoming = [...byLocation.values()].flatMap((l) => [...l.rows.values()]);
  carryOver(cards, incoming);
  return { cards: cards.filter((c) => !byLocation.has(c.binder)).concat(incoming), results: results.concat(errors) };
}

function exportManaboxCsv(cards) {
  return toCsv(HEADERS, cards.filter((c) => c.qty > 0).map((c) => ({
    'Binder Name': c.binder, 'Binder Type': c.binderType, 'Name': c.name, 'Set code': c.setCode,
    'Set name': c.setName, 'Collector number': c.number, 'Foil': c.finish, 'Rarity': c.rarity,
    'Quantity': c.qty, 'ManaBox ID': c.manaboxId, 'Scryfall ID': c.scryfallId,
    'Purchase price': c.purchasePrice, 'Misprint': c.misprint, 'Altered': c.altered,
    'Condition': c.condition, 'Language': c.language, 'Purchase price currency': c.currency,
  })));
}

// One ManaBox CSV per Location: [{ location, fileName, rows, copies, csv }], sorted by location.
// File names are the location made safe for Windows and macOS (reserved characters and names replaced,
// trailing dots/spaces trimmed); two locations that end up with the same name (ignoring case) get " (2)", " (3)"…
function exportByLocation(cards) {
  const by = new Map();
  for (const c of cards) if (c.qty > 0) { if (!by.has(c.binder)) by.set(c.binder, []); by.get(c.binder).push(c); }
  const used = new Set();
  return [...by.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((location) => {
    let base = String(location).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim().slice(0, 100) || 'Unsorted';
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base)) base += '_';
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n})`;
    used.add(name.toLowerCase());
    const rows = by.get(location);
    return { location, fileName: name + '.csv', rows: rows.length, copies: rows.reduce((n, c) => n + c.qty, 0), csv: exportManaboxCsv(rows) };
  });
}

module.exports = { importManaboxCsv, importFiles, exportManaboxCsv, exportByLocation, cardKey, printingKey, HEADERS };
