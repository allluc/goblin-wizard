'use strict';
// Fetch market prices from Scryfall's /cards/collection (75 ids per request).
// Scryfall allows 2 requests/second on /cards/collection and answers faster bursts with 429
// (repeated 429s can get the client temporarily blocked), so requests are spaced at least
// `minIntervalMs` apart start-to-start, and a 429/503 waits for Retry-After (or backs off) and retries.
const { sendWithRetry, pause } = require('./http');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i; // one malformed id 400s the whole batch
const BATCH = 75;

async function fetchPrices(scryfallIds, opts = {}) {
  return fetchCollection(scryfallIds, opts, (c) => ({ normal: num(c.prices?.usd), foil: num(c.prices?.usd_foil), etched: num(c.prices?.usd_etched), treatment: treatmentOf(c), images: imagesOf(c) }));
}

// Card picture URLs for the hover preview: [front] or, for double-faced cards, [front, back].
// Only Scryfall's image CDN is kept (it is the one host the renderer's CSP allows), so a surprise value can't point elsewhere.
const IMG_HOST = 'https://cards.scryfall.io/';
function imagesOf(c) {
  const ok = (u) => (typeof u === 'string' && u.startsWith(IMG_HOST) ? u : null);
  if (c.image_uris) return [ok(c.image_uris.normal)].filter(Boolean);
  return (c.card_faces || []).map((f) => ok(f.image_uris && f.image_uris.normal)).filter(Boolean);
}

// Special frames and art, from Scryfall's frame_effects, border_color and full_art: [] for a regular card.
// Mana Pool's own data only has the finish (non-foil, foil, etched), so this is the only source.
function treatmentOf(c) {
  const fx = new Set([...(c.frame_effects || []), ...((c.card_faces && c.card_faces[0] && c.card_faces[0].frame_effects) || [])]);
  const t = [];
  if (fx.has('showcase')) t.push('showcase');
  if (fx.has('extendedart')) t.push('extendedart');
  if (c.border_color === 'borderless') t.push('borderless');
  if (c.full_art) t.push('fullart');
  return t;
}

// Just the picture URLs ([front, back] for double-faced cards), for cards that aren't in the inventory.
async function fetchImages(scryfallIds, opts = {}) {
  return fetchCollection(scryfallIds, opts, imagesOf);
}

// What the Sales tab needs to group sold cards: type line, colors, rarity, set name.
// Double-faced cards keep their colors on the faces; the front face counts.
async function fetchCardInfo(scryfallIds, opts = {}) {
  return fetchCollection(scryfallIds, opts, (c) => {
    const front = (c.card_faces && c.card_faces[0]) || {};
    return {
      type: c.type_line || front.type_line || '',
      colors: c.colors || front.colors || [],
      rarity: c.rarity || '',
      set: c.set || '', setName: c.set_name || '', treatment: treatmentOf(c),
    };
  });
}

// POSTs ids to /cards/collection in batches of 75 and returns { [id]: pick(card) }.
async function fetchCollection(scryfallIds, {
  fetchImpl = fetch,
  onProgress,
  onRetry,
  minIntervalMs = 550,
  maxRetries = 5,
  sleep = pause,
  now = Date.now,
  userAgent = 'GoblinWizard',
} = {}, pick) {
  const ids = [...new Set(scryfallIds.filter((id) => UUID.test(id || '')))];
  const prices = {};
  let lastStart = -Infinity;

  async function post(batch) {
    const res = await sendWithRetry(async () => {
      const wait = lastStart + minIntervalMs - now();
      if (wait > 0) await sleep(wait);
      lastStart = now();
      return fetchImpl('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': userAgent },
        body: JSON.stringify({ identifiers: batch.map((id) => ({ id })) }),
      });
    }, { service: 'Scryfall', retryOn: [429, 503], maxRetries, onRetry, sleep });
    if (res.status === 429) throw new Error('Scryfall is rate limiting price lookups (HTTP 429). Wait a minute and try again.');
    if (!res.ok) throw new Error(`Scryfall error: HTTP ${res.status}`);
    return res.json();
  }

  for (let i = 0; i < ids.length; i += BATCH) {
    let body;
    try { body = await post(ids.slice(i, i + BATCH)); }
    catch (err) { err.partial = prices; throw err; } // callers can keep the batches that did arrive
    for (const c of body.data || []) {
      prices[c.id] = pick(c);
    }
    onProgress?.(Math.min(i + BATCH, ids.length), ids.length);
  }
  return prices;
}

const num = (v) => (v == null ? null : Number(v));
module.exports = { fetchPrices, fetchImages, fetchCardInfo, treatmentOf, imagesOf };
