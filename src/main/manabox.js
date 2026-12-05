'use strict';
const crypto = require('node:crypto');
const { parseCsvObjects, toCsv } = require('./csv');

const HEADERS = [
  'Binder Name', 'Binder Type', 'Name', 'Set code', 'Set name', 'Collector number', 'Foil',
  'Rarity', 'Quantity', 'ManaBox ID', 'Scryfall ID', 'Purchase price', 'Misprint', 'Altered',
  'Condition', 'Language', 'Purchase price currency',
];

const bool = (v) => String(v).trim().toLowerCase() === 'true';

function cardKey(c) {
  return [c.binder, c.scryfallId || `${c.setCode}:${c.number}:${c.name}`, c.finish, c.condition,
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
      qty: parseInt(r['Quantity'], 10) || 1,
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

module.exports = { importManaboxCsv, exportManaboxCsv, exportByLocation, cardKey, HEADERS };
