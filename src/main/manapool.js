'use strict';
// Mana Pool seller API client.
// NOTE: written from memory of the public docs (https://manapool.com/api/docs) and NOT verified
// against the live spec. Everything API-specific (base URL, auth headers, paths, field names)
// is confined to this file and parsed defensively. Adjust here if the spec differs.

const BASE_URL = 'https://manapool.com/api/v1';

const CONDITION = { NM: 'near_mint', LP: 'lightly_played', MP: 'moderately_played', HP: 'heavily_played', DMG: 'damaged' };
const FINISH = { NF: 'normal', FO: 'foil', EF: 'etched', normal: 'normal', foil: 'foil', etched: 'etched' };

function normalizeCondition(v) {
  if (!v) return '';
  const s = String(v).trim();
  return CONDITION[s.toUpperCase()] || s.toLowerCase().replace(/\s+/g, '_');
}

function normalizeOrder(o) {
  const items = (o.items || o.line_items || o.order_items || []).map((it) => {
    const p = it.product || it;
    const s = p.single || p.card || p;
    return {
      name: s.name || p.name || '',
      setCode: String(s.set || s.set_code || '').toLowerCase(),
      number: String(s.number || s.collector_number || ''),
      scryfallId: s.scryfall_id || '',
      finish: FINISH[s.finish_id || s.finish] || (s.foil ? 'foil' : 'normal'),
      condition: normalizeCondition(s.condition_id || s.condition),
      language: String(s.language_id || s.language || 'en').toLowerCase(),
      qty: Number(it.quantity ?? it.qty ?? 1),
      priceCents: it.price_cents ?? null,
    };
  });
  const status = String(
    o.fulfillment_status || o.status || (o.fulfillment && o.fulfillment.status) ||
    (Array.isArray(o.fulfillments) && o.fulfillments.length ? o.fulfillments[o.fulfillments.length - 1].status : '') ||
    'pending',
  ).toLowerCase();
  return {
    id: String(o.id), label: o.label || o.order_number || '', createdAt: o.created_at || '',
    status, totalCents: o.total_cents ?? null, items,
  };
}

async function fetchOrders({ email, token, since, fetchImpl = fetch, limit = 100, maxPages = 50 }) {
  if (!email || !token) throw new Error('Mana Pool email and access token are required (Settings).');
  const orders = [];
  for (let page = 0; page < maxPages; page++) {
    const url = new URL(`${BASE_URL}/seller/orders`);
    url.searchParams.set('limit', limit);
    url.searchParams.set('offset', page * limit);
    if (since) url.searchParams.set('since', since);
    const res = await fetchImpl(url, {
      headers: { 'X-ManaPool-Email': email, 'X-ManaPool-Access-Token': token, Accept: 'application/json' },
    });
    if (res.status === 401 || res.status === 403) throw new Error('Mana Pool rejected the credentials (HTTP ' + res.status + ').');
    if (!res.ok) throw new Error(`Mana Pool API error: HTTP ${res.status}`);
    const body = await res.json();
    const batch = Array.isArray(body) ? body : body.orders || body.data || [];
    orders.push(...batch.map(normalizeOrder));
    if (batch.length < limit) break;
  }
  return orders;
}

module.exports = { fetchOrders, normalizeOrder, normalizeCondition, BASE_URL };
