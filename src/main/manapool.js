'use strict';
// Mana Pool seller API client, written against https://manapool.com/api/docs/v1/openapi.json
// Auth: X-ManaPool-Email + X-ManaPool-Access-Token headers.
// GET /seller/orders lists orders WITHOUT line items; GET /seller/orders/{id} returns them.

const BASE_URL = process.env.GW_MANAPOOL_BASE || 'https://manapool.com/api/v1'; // env override is a test hook for the end-to-end suite
const SAMPLE_ORDER_ID = '00000000-0000-4000-8000-000000000001'; // documented test order, readable by every seller

const CONDITION = { NM: 'near_mint', LP: 'lightly_played', MP: 'moderately_played', HP: 'heavily_played', DMG: 'damaged', UC: 'unconditioned' };
const FINISH = { NF: 'normal', FO: 'foil', EF: 'etched' };
const LANGUAGE = { CS: 'zhs', CT: 'zht', JA: 'ja', KO: 'ko', PH: 'ph', PT: 'pt' };

const normalizeCondition = (v) => (v ? CONDITION[String(v).toUpperCase()] || String(v).toLowerCase().replace(/\s+/g, '_') : '');

// Best effort: the buyer's name if the order carries one (shipping address or buyer fields).
function customerName(o) {
  const a = o.shipping_address || o.shippingAddress || {};
  const b = o.buyer || o.customer || {};
  return String(a.name || [a.first_name, a.last_name].filter(Boolean).join(' ') || b.name || b.username || o.buyer_name || '').trim();
}

function normalizeSingle(s) {
  return {
    name: s.name,
    setCode: String(s.set || '').toLowerCase(),
    number: String(s.number || ''),
    scryfallId: s.scryfall_id || '',
    finish: FINISH[s.finish_id] || 'normal',
    condition: normalizeCondition(s.condition_id),
    language: LANGUAGE[s.language_id] || String(s.language_id || 'EN').toLowerCase(),
  };
}

function normalizeOrder(o) {
  const items = [];
  let otherItems = 0; // sealed / unique products are not cards in a ManaBox collection
  for (const it of o.items || []) {
    const s = it.product && it.product.single;
    if (!s) { otherItems += Number(it.quantity ?? 1); continue; }
    items.push({
      ...normalizeSingle(s),
      qty: Number(it.quantity ?? 1),
      priceCents: it.price_cents ?? null,
    });
  }
  return {
    id: String(o.id), label: o.label || '',
    customer: customerName(o), createdAt: o.created_at || '',
    status: o.latest_fulfillment_status || 'needs shipping',
    totalCents: o.total_cents ?? null, shippingMethod: o.shipping_method || '',
    items, otherItems,
  };
}

function makeClient({ email, token, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  if (!email || !token) throw new Error('Mana Pool email and access token are required (Settings).');
  const headers = { 'X-ManaPool-Email': email, 'X-ManaPool-Access-Token': token, Accept: 'application/json' };
  async function get(path, params = {}, extraHeaders = {}) {
    const url = new URL(BASE_URL + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
    for (let attempt = 0; ; attempt++) {
      let res;
      try { res = await fetchImpl(url, { headers: { ...headers, ...extraHeaders } }); }
      catch (err) {
        const why = (err.cause && (err.cause.code || err.cause.message)) || err.message;
        throw new Error(`Couldn't reach Mana Pool (${why}). Check your internet connection and try again.`, { cause: err });
      }
      if (res.status === 429 && attempt < 4) { await sleep(1000 * 2 ** attempt); continue; }
      if (res.status === 401 || res.status === 403) throw new Error(`Mana Pool rejected your email or token (HTTP ${res.status}). Re-enter them in Settings.`);
      if (!res.ok) throw new Error(`Mana Pool API error: HTTP ${res.status} on ${path}`);
      return res.json();
    }
  }
  return { get };
}

async function mapLimit(list, n, fn) {
  const out = new Array(list.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const k = i++; out[k] = await fn(list[k]); }
  }));
  return out;
}

// `only(summary)`, if given, picks which order summaries get their line items fetched (and are returned).
async function fetchOrders({ email, token, since, needsShipping = false, limit = 100, maxPages = 50, fetchImpl, sleep, withItems = true, only }) {
  const api = makeClient({ email, token, fetchImpl, sleep });
  const summaries = [];
  let cursor;
  for (let page = 0; page < maxPages; page++) {
    const body = await api.get('/seller/orders', { limit, cursor, since, needs_shipping: needsShipping ? 'true' : undefined });
    summaries.push(...(body.orders || []));
    cursor = body.pagination && body.pagination.next_cursor;
    if (!cursor) break;
  }
  const picked = only ? summaries.filter(only) : summaries;
  if (!withItems) return picked.map(normalizeOrder);
  return mapLimit(picked, 4, async (s) => normalizeOrder((await api.get(`/seller/orders/${s.id}`)).order));
}

// Every single-card listing (GET /seller/inventory, read only), sold-out listings included, with Mana Pool's
// market price and its over/underpriced flag. Sealed products are skipped.
async function fetchInventory({ email, token, fetchImpl, sleep, limit = 1000, maxPages = 200, onPage }) {
  const api = makeClient({ email, token, fetchImpl, sleep });
  const out = [];
  let cursor;
  for (let page = 0; page < maxPages; page++) {
    const body = await api.get('/seller/inventory', { type: 'mtg_single', includeMarketPrices: 'true', limit, cursor });
    for (const it of body.inventory || []) {
      const s = it.product && it.product.single;
      if (!s) continue;
      const a = it.pricing_anomaly;
      out.push({
        ...normalizeSingle(s), listingId: String(it.id || ''), qty: Number(it.quantity ?? 0), priceCents: it.price_cents ?? null,
        marketCents: it.market_price_cents ?? null, anomaly: a ? { type: String(a.anomaly_type || ''), ratio: a.ratio ?? null } : null,
      });
    }
    if (onPage) onPage(out.length, body.pagination && body.pagination.total);
    cursor = body.pagination && body.pagination.next_cursor;
    if (!cursor) return out;
  }
  throw new Error(`Mana Pool returned more than ${maxPages} pages of inventory; stopped so the check would not run forever.`);
}

// Raw order summaries, all pages (no line items). Used by the Sales tab to find new orders and status changes.
async function listOrderSummaries({ email, token, since, fetchImpl, sleep, limit = 500, maxPages = 400 }) {
  const api = makeClient({ email, token, fetchImpl, sleep });
  const out = [];
  let cursor;
  for (let page = 0; page < maxPages; page++) {
    const body = await api.get('/seller/orders', { limit, cursor, since });
    out.push(...(body.orders || []));
    cursor = body.pagination && body.pagination.next_cursor;
    if (!cursor) return out;
  }
  throw new Error(`Mana Pool returned more than ${maxPages} pages of orders; stopped so the sync would not run forever.`);
}

// Raw order details (line items, payment, shipping address) for the given ids, 4 at a time.
async function fetchOrderDetails({ email, token, ids, fetchImpl, sleep, onEach }) {
  const api = makeClient({ email, token, fetchImpl, sleep });
  let done = 0;
  return mapLimit(ids, 4, async (id) => {
    const o = (await api.get(`/seller/orders/${encodeURIComponent(id)}`)).order;
    onEach?.(++done, ids.length);
    return o;
  });
}

// Every payout, newest first as Mana Pool returns them.
async function fetchPayouts({ email, token, fetchImpl, sleep, maxPages = 100 }) {
  const api = makeClient({ email, token, fetchImpl, sleep });
  const out = [];
  let cursor;
  for (let page = 0; page < maxPages; page++) {
    const body = await api.get('/seller/payouts', { limit: 100, cursor });
    out.push(...(body.payouts || []));
    cursor = body.pagination && body.pagination.next_cursor;
    if (!cursor) break;
  }
  return out;
}

// Cheap credential check: asks for one order summary.
async function testConnection(creds) {
  const api = makeClient(creds);
  await api.get('/seller/orders', { limit: 1 });
  return true;
}

// Mana Pool's market price for each printing, from its public catalog (GET /products/singles, no login needed), in
// dollars: { [scryfallId]: { normal, foil, etched } }. Foil and etched share Mana Pool's one foil market price
// (price_market_foil). The price is per printing, the same for every language. A card Mana Pool doesn't know is left
// out; a price it doesn't have is null.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function fetchMarketPrices(ids, { fetchImpl = fetch, userAgent, onProgress, onRetry, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pauseMs = 150 } = {}) {
  const want = [...new Set(ids.filter((id) => UUID.test(String(id || ''))))], out = {};
  const dollars = (v) => (typeof v === 'number' && Number.isFinite(v) ? v / 100 : null);
  // `partial`: callers can keep the batches that did arrive.
  const failed = (msg, cause) => Object.assign(new Error(msg, { cause }), { partial: out });
  for (let i = 0; i < want.length; i += 100) {
    if (i) await sleep(pauseMs);
    const url = new URL(BASE_URL + '/products/singles');
    for (const id of want.slice(i, i + 100)) url.searchParams.append('scryfall_ids', id);
    let body;
    for (let attempt = 0; ; attempt++) {
      let res;
      try { res = await fetchImpl(url, { headers: { Accept: 'application/json', ...(userAgent ? { 'User-Agent': userAgent } : {}) } }); }
      catch (err) {
        const why = (err.cause && (err.cause.code || err.cause.message)) || err.message;
        throw failed(`Couldn't reach Mana Pool for prices (${why}). Check your internet connection and try again.`, err);
      }
      if (res.status === 429 && attempt < 5) {
        const after = Number(res.headers && res.headers.get && res.headers.get('retry-after'));
        const delayMs = after > 0 ? Math.min(after * 1000, 60000) : 1000 * 2 ** attempt;
        if (onRetry) onRetry({ status: 429, attempt: attempt + 1, delayMs });
        await sleep(delayMs); continue;
      }
      if (!res.ok) throw failed(`Mana Pool price lookup failed: HTTP ${res.status}`);
      body = await res.json(); break;
    }
    for (const p of body.data || []) {
      const price = { normal: dollars(p.price_market), foil: dollars(p.price_market_foil), etched: dollars(p.price_market_foil) };
      // Several products can share a Scryfall ID (a thick display copy, say): keep the first one that has a price.
      for (const id of new Set([p.scryfall_id, ...(p.scryfall_ids || [])].filter(Boolean))) {
        const had = out[id];
        if (!had || (had.normal == null && had.foil == null)) out[id] = price;
      }
    }
    if (onProgress) onProgress(Math.min(i + 100, want.length), want.length);
  }
  return out;
}

module.exports = { fetchMarketPrices, fetchOrders, fetchInventory, listOrderSummaries, fetchOrderDetails, fetchPayouts, testConnection, normalizeOrder, normalizeSingle, normalizeCondition, BASE_URL, SAMPLE_ORDER_ID };
