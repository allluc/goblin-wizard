'use strict';
// Invoice money math, shared by the Invoices tab (live totals while editing) and the main process
// (the numbers saved when an invoice is finished). Everything is in whole cents.
//
// Prices are what the buyer pays, sales tax included. The invoice shows them before tax: the tax is split
// out of the total once, and the pre-tax amounts are spread over the lines so they add up exactly, so
// "Total" always equals the prices entered (less any discount), to the cent.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.InvoiceMath = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DEFAULT_RULE = { pct: 100, step: 25, min: 25 }; // % of market, round up to step (cents; 1 = no rounding), minimum price

  const toCents = (dollars) => { const n = Number(String(dollars).replace(/[$,\s]/g, '')); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null; };

  // The rule's price for one card (tax included), or null when there is no market price to start from.
  function rulePrice(marketCents, rule = DEFAULT_RULE) {
    if (marketCents == null || !(marketCents > 0)) return null;
    const pct = Number.isFinite(+rule.pct) && +rule.pct > 0 ? +rule.pct : 100;
    const step = Math.max(1, Math.round(+rule.step || 1));
    const raw = (marketCents * pct) / 100;
    const up = Math.ceil(Math.round(raw * 1000) / 1000 / step) * step; // round up; the inner round stops 0.1+0.2-style dust
    return Math.max(up, Math.max(0, Math.round(+rule.min || 0)));
  }

  // Each card's price: the typed price if there is one, else the rule's.
  const unitPrice = (line, rule) => (line.priceCents != null ? line.priceCents : rulePrice(line.marketCents, rule));

  // Splits `total` cents over `weights` in proportion, largest remainders first, so the parts add up to `total` exactly.
  function allocate(total, weights) {
    const sum = weights.reduce((a, b) => a + b, 0);
    if (!sum) return weights.map(() => 0);
    const raw = weights.map((w) => (total * w) / sum), out = raw.map(Math.floor);
    let left = total - out.reduce((a, b) => a + b, 0);
    raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).forEach(([, i]) => { if (left > 0) { out[i]++; left--; } });
    return out;
  }

  // Lines with several copies get an amount that is a whole number of cents per copy, so "2 × $1.17" reads $2.34.
  // The cent or two that moves goes onto the biggest single-copy line, so the lines still add up exactly.
  function evenLines(pre, lines) {
    const out = pre.slice();
    lines.forEach((l, i) => { if (l.qty > 1) out[i] = Math.round(out[i] / l.qty) * l.qty; });
    let left = pre.reduce((a, b) => a + b, 0) - out.reduce((a, b) => a + b, 0);
    const singles = lines.map((l, i) => i).filter((i) => lines[i].qty === 1).sort((a, b) => lines[b].incl - lines[a].incl);
    for (const i of singles) {
      if (!left) break;
      const move = left > 0 ? left : Math.max(left, -out[i]); // never below $0
      out[i] += move; left -= move;
    }
    return left ? pre : out; // no single-copy line could take it: keep exact amounts (the price each is then rounded)
  }

  function compute(inv, taxRatePct) {
    const rate = Math.max(0, Number(taxRatePct) || 0) / 100, rule = inv.rule || DEFAULT_RULE;
    const lines = (inv.lines || []).map((l) => {
      const qty = Math.max(1, Math.floor(+l.qty || 1)), unit = unitPrice(l, rule);
      return { lineId: l.lineId, qty, unit, fromRule: l.priceCents == null, missing: unit == null, incl: unit == null ? 0 : unit * qty };
    });
    const gross = lines.reduce((n, l) => n + l.incl, 0);
    const d = inv.discount || {};
    const dv = Math.max(0, Number(d.value) || 0);
    const discount = Math.min(gross, d.type === 'amount' ? Math.round(dv * 100) : Math.round((gross * Math.min(dv, 100)) / 100));
    const total = gross - discount;
    const preGross = Math.round(gross / (1 + rate)), subtotal = Math.round(total / (1 + rate));
    const pre = evenLines(allocate(preGross, lines.map((l) => l.incl)), lines);
    lines.forEach((l, i) => { l.pre = pre[i]; l.preEach = Math.round(pre[i] / l.qty); });
    return {
      lines, cards: lines.reduce((n, l) => n + l.qty, 0), missing: lines.filter((l) => l.missing).length,
      gross, discount, total, preGross, discountPre: preGross - subtotal, subtotal, tax: total - subtotal, taxRate: Math.max(0, Number(taxRatePct) || 0),
    };
  }

  return { DEFAULT_RULE, rulePrice, unitPrice, allocate, compute, toCents };
});
