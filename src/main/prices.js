'use strict';
// Market price per card ({ scryfallId, finish }), in dollars: Mana Pool's market price, or TCGplayer's (via Scryfall)
// when Mana Pool has none for that printing and finish. A card is only ever given the price of its own finish.
//
// Returns { prices, error }. prices[i] belongs to items[i]: { price, source } with source 'manapool', 'tcgplayer' or
// null (no price anywhere), or undefined when the price is not known, so the card should keep the one it has.
// When a service fails partway, `error` is what went wrong and `prices` still holds everything fetched before it.
// fetchMarket and fetchTcg take Scryfall ids and give { [id]: { normal, foil, etched } }; on failure they throw an
// error whose `partial` is what they had so far.
async function marketPrices(items, { fetchMarket, fetchTcg }) {
  let error = null;
  const get = async (fetcher, list) => {
    try { return await fetcher(list.map((c) => c.scryfallId)); }
    catch (err) { error = err; return err.partial || {}; }
  };
  const priceOf = (found, c) => (found[c.scryfallId] ? found[c.scryfallId][c.finish || 'normal'] ?? null : null);

  const mp = await get(fetchMarket, items);
  const prices = items.map((c) => { const v = priceOf(mp, c); return v == null ? undefined : { price: v, source: 'manapool' }; });
  if (error) return { prices, error }; // without Mana Pool's full answer, nobody knows which cards it has no price for
  const rest = items.filter((c, i) => !prices[i] && c.scryfallId);
  if (!rest.length) return { prices, error };
  const sf = await get(fetchTcg, rest);
  items.forEach((c, i) => {
    if (prices[i]) return;
    const v = priceOf(sf, c);
    if (v != null) prices[i] = { price: v, source: 'tcgplayer' };
    else if (sf[c.scryfallId] || (mp[c.scryfallId] && !error)) prices[i] = { price: null, source: null };
  });
  return { prices, error };
}

module.exports = { marketPrices };
