'use strict';
// Fetch market prices from Scryfall's /cards/collection (75 ids per request, polite rate limit).
async function fetchPrices(scryfallIds, { fetchImpl = fetch, onProgress, delayMs = 120 } = {}) {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i; // one malformed id 400s the whole batch
  const ids = [...new Set(scryfallIds.filter((id) => UUID.test(id || '')))];
  const prices = {};
  for (let i = 0; i < ids.length; i += 75) {
    let res;
    try { res = await fetchImpl('https://api.scryfall.com/cards/collection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'MagicCollectionApp/0.1' },
      body: JSON.stringify({ identifiers: ids.slice(i, i + 75).map((id) => ({ id })) }),
    }); } catch (err) {
      throw new Error(`Couldn't reach Scryfall (${(err.cause && err.cause.code) || err.message}). Check your internet connection and try again.`, { cause: err });
    }
    if (!res.ok) throw new Error(`Scryfall error: HTTP ${res.status}`);
    for (const c of (await res.json()).data || []) {
      prices[c.id] = { normal: num(c.prices?.usd), foil: num(c.prices?.usd_foil), etched: num(c.prices?.usd_etched) };
    }
    onProgress?.(Math.min(i + 75, ids.length), ids.length);
    if (i + 75 < ids.length) await new Promise((r) => setTimeout(r, delayMs));
  }
  return prices;
}
const num = (v) => (v == null ? null : Number(v));
module.exports = { fetchPrices };
