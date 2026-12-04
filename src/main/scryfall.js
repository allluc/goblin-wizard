'use strict';
// Fetch market prices from Scryfall's /cards/collection (75 ids per request).
// Scryfall allows 2 requests/second on /cards/collection and answers faster bursts with 429
// (repeated 429s can get the client temporarily blocked), so requests are spaced at least
// `minIntervalMs` apart start-to-start, and a 429/503 waits for Retry-After (or backs off) and retries.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i; // one malformed id 400s the whole batch
const BATCH = 75;

async function fetchPrices(scryfallIds, {
  fetchImpl = fetch,
  onProgress,
  onRetry,
  minIntervalMs = 550,
  maxRetries = 5,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
  userAgent = 'GoblinWizard',
} = {}) {
  const ids = [...new Set(scryfallIds.filter((id) => UUID.test(id || '')))];
  const prices = {};
  let lastStart = -Infinity;

  async function post(batch) {
    for (let attempt = 0; ; attempt++) {
      const wait = lastStart + minIntervalMs - now();
      if (wait > 0) await sleep(wait);
      lastStart = now();
      let res;
      try {
        res = await fetchImpl('https://api.scryfall.com/cards/collection', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': userAgent },
          body: JSON.stringify({ identifiers: batch.map((id) => ({ id })) }),
        });
      } catch (err) {
        throw new Error(`Couldn't reach Scryfall (${(err.cause && err.cause.code) || err.message}). Check your internet connection and try again.`, { cause: err });
      }
      if ((res.status === 429 || res.status === 503) && attempt < maxRetries) {
        const delay = retryAfterMs(res) ?? 1000 * 2 ** attempt;
        onRetry?.({ status: res.status, attempt: attempt + 1, delayMs: delay });
        await sleep(delay);
        continue;
      }
      if (res.status === 429) throw new Error('Scryfall is rate limiting price lookups (HTTP 429). Wait a minute and try again.');
      if (!res.ok) throw new Error(`Scryfall error: HTTP ${res.status}`);
      return res.json();
    }
  }

  for (let i = 0; i < ids.length; i += BATCH) {
    const body = await post(ids.slice(i, i + BATCH));
    for (const c of body.data || []) {
      prices[c.id] = { normal: num(c.prices?.usd), foil: num(c.prices?.usd_foil), etched: num(c.prices?.usd_etched) };
    }
    onProgress?.(Math.min(i + BATCH, ids.length), ids.length);
  }
  return prices;
}

// Retry-After is either seconds or an HTTP date; capped so a bad header can't stall the app.
function retryAfterMs(res) {
  const v = res.headers?.get?.('retry-after');
  if (!v) return null;
  const secs = Number(v);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(v) - Date.now();
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, 60_000) : null;
}

const num = (v) => (v == null ? null : Number(v));
module.exports = { fetchPrices };
