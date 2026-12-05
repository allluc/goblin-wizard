'use strict';
// Forgiving card search, shared by the Inventory table and the pick sheet (and loaded by the tests with require).
//   - case, accents and punctuation are ignored: "jotun" finds "Jötun", "teferis" finds "Teferi's", "// " is skipped
//   - words can come in any order and be partial: "ring sol", "light bol"
//   - spaces can be left out: "solring"
//   - small typos are allowed: one in a word of 4–7 letters, two in a longer word ("lightening", "sheoldread")
// A matcher returns EXACT (2), CLOSE (1, needed a typo) or 0. Callers show only EXACT results when there are any,
// and fall back to CLOSE ones otherwise, so typo tolerance never buries the cards you actually typed.
(function (root) {
  const EXACT = 2, CLOSE = 1;

  const normalize = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[’'`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

  // Searchable form of some text; worth caching per row since it is reused on every keystroke.
  function prepare(...fields) {
    const text = normalize(fields.join(' '));
    const words = text ? text.split(' ') : [];
    return { text, words, compact: words.join('') };
  }

  const typoLimit = (len) => (len >= 8 ? 2 : len >= 4 ? 1 : 0);

  // Optimal-string-alignment distance (adjacent swaps count as one edit) is at most k.
  function within(a, b, k) {
    if (Math.abs(a.length - b.length) > k) return false;
    let prev2 = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i]; let best = i;
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
        cur.push(v); if (v < best) best = v;
      }
      if (best > k) return false;
      prev2 = prev; prev = cur;
    }
    return prev[b.length] <= k;
  }

  // A query word against one row: EXACT if it appears in the text, CLOSE if a word (or the start of one) is a typo away.
  // Short numbers must be a whole word ("box 2" must not match collector number 263 or order "x2"), and other
  // words of one or two letters must start a word ("of" should not match "proof").
  function wordScore(qw, p) {
    if (/^\d{1,2}$/.test(qw)) return p.words.includes(qw) ? EXACT : 0;
    if (qw.length <= 2) return p.words.some((w) => w.startsWith(qw)) ? EXACT : 0;
    if (p.text.includes(qw)) return EXACT;
    const k = typoLimit(qw.length);
    if (!k || /^\d+$/.test(qw)) return 0;
    const near = (w) => {
      if (within(qw, w, k)) return true;
      for (let len = qw.length - k; len <= qw.length + k; len++) if (len > 0 && len < w.length && within(qw, w.slice(0, len), k)) return true;
      return false;
    };
    return p.words.some(near) ? CLOSE : 0;
  }

  // Returns null for an empty query (everything matches), else a function (prepared row) -> EXACT | CLOSE | 0.
  function makeMatcher(query) {
    const q = normalize(query).split(' ').filter(Boolean);
    if (!q.length) return null;
    const compactQ = q.join('');
    return (p) => {
      let score = EXACT;
      for (const w of q) { const s = wordScore(w, p); if (!s) { score = 0; break; } if (s < score) score = s; }
      if (score === EXACT) return EXACT;
      if (compactQ.length >= 4 && /[a-z]/.test(compactQ) && p.compact.includes(compactQ)) return EXACT; // spaces left out or misplaced: "solring", "so lring"
      return score;
    };
  }

  // Filters `rows` with `query`; prep(row) gives the row's prepared text. Returns { rows, close } where close is
  // true when nothing matched exactly and the rows shown are typo matches.
  function search(rows, query, prep) {
    const m = makeMatcher(query);
    if (!m) return { rows, close: false };
    const exact = [], close = [];
    for (const r of rows) { const s = m(prep(r)); if (s === EXACT) exact.push(r); else if (s === CLOSE) close.push(r); }
    return exact.length || !close.length ? { rows: exact, close: false } : { rows: close, close: true };
  }

  const api = { normalize, prepare, makeMatcher, search, within, EXACT, CLOSE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CardSearch = api;
})(typeof window !== 'undefined' ? window : globalThis);
