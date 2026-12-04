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

function normalizeOrder(o) {
  const items = [];
  let otherItems = 0; // sealed / unique products are not cards in a ManaBox collection
  for (const it of o.items || []) {
    const s = it.product && it.product.single;
    if (!s) { otherItems += Number(it.quantity ?? 1); continue; }
    items.push({
      name: s.name,
      setCode: String(s.set || '').toLowerCase(),
      number: String(s.number || ''),
      scryfallId: s.scryfall_id || '',
      finish: FINISH[s.finish_id] || 'normal',
      condition: normalizeCondition(s.condition_id),
      language: LANGUAGE[s.language_id] || String(s.language_id || 'EN').toLowerCase(),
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

async function fetchOrders({ email, token, since, needsShipping = false, limit = 100, maxPages = 50, fetchImpl, sleep, withItems = true }) {
  const api = makeClient({ email, token, fetchImpl, sleep });
  const summaries = [];
  let cursor;
  for (let page = 0; page < maxPages; page++) {
    const body = await api.get('/seller/orders', { limit, cursor, since, needs_shipping: needsShipping ? 'true' : undefined });
    summaries.push(...(body.orders || []));
    cursor = body.pagination && body.pagination.next_cursor;
    if (!cursor) break;
  }
  if (!withItems) return summaries.map(normalizeOrder);
  return mapLimit(summaries, 4, async (s) => normalizeOrder((await api.get(`/seller/orders/${s.id}`)).order));
}

// Cheap credential check: asks for one order summary.
async function testConnection(creds) {
  const api = makeClient(creds);
  await api.get('/seller/orders', { limit: 1 });
  return true;
}

module.exports = { fetchOrders, testConnection, normalizeOrder, normalizeCondition, BASE_URL, SAMPLE_ORDER_ID };
