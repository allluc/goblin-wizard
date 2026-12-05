'use strict';
// Card search, shared by the Inventory table and the pick sheet (and loaded by the tests with require).
// Case, accents and punctuation never matter ("jotun" = "Jötun", "teferis" = "Teferi's"). Matches are ranked, and
// only the best tier that has any results is shown, so a search stays as narrow as what you typed:
//   1 PHRASE  the words, in order, starting at a word of the name (or another text field): "one ring", "the one"
//   2 WORDS   every word starts a word of the name / text fields, any order: "ring one", "bolt lightning"
//   3 CODES   as 2, but a word may also be the exact set code or collector number: "sol ring c21"
//   4 INSIDE  words found inside other words, or typed without spaces: "bonfi" finds nothing at a word start, so
//             "fire" inside "Bonfire" only shows when no name has a word starting with "fire"; "solring" = "Sol Ring"
//   5 TYPO    small typos: one in a word of 4–7 letters, two in a longer word ("lightening", "sheoldread")
// Numbers of one or two digits must be a whole word everywhere ("box 2" must not match collector number 263).
(function (root) {
  const PHRASE = 1, WORDS = 2, CODES = 3, INSIDE = 4, TYPO = 5;

  const normalize = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[’'`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

  // Searchable form of a row: `text` fields (card name first, then e.g. location and orders) are matched by phrase,
  // word starts and so on; `codes` (set code, collector number) only match when typed exactly. Cache it per row.
  function prepare({ text = [], codes = [] }) {
    const fields = text.map(normalize).filter(Boolean);
    const words = fields.flatMap((f) => f.split(' '));
    // Each field without spaces from every word start on ("solring", "ring"), for queries typed without spaces.
    const tails = fields.flatMap((f) => { const w = f.split(' '); return w.map((_, i) => w.slice(i).join('')); });
    return { fields, words, tails, codes: new Set(codes.map(normalize).filter(Boolean)), compact: fields.map((f) => f.replace(/ /g, '')) };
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

  const shortNumber = (w) => /^\d{1,2}$/.test(w);
  const startsWord = (w, p) => (shortNumber(w) ? p.words.includes(w) : p.words.some((x) => x.startsWith(w)));
  const inside = (w, p) => !shortNumber(w) && p.fields.some((f) => f.includes(w));
  function nearWord(w, p) {
    const k = typoLimit(w.length);
    if (!k || /^\d+$/.test(w)) return false;
    return p.words.some((x) => {
      if (within(w, x, k)) return true;
      for (let len = w.length - k; len <= w.length + k; len++) if (len > 0 && len < x.length && within(w, x.slice(0, len), k)) return true;
      return false;
    });
  }

  // The best tier a prepared row reaches for query words `q` (phrase = q joined), or 0; tiers worse than `cap` are skipped.
  function tierOf(q, phrase, compactQ, p, cap) {
    if (p.fields.some((f) => (' ' + f).includes(' ' + phrase)) && q.every((w) => !shortNumber(w) || p.words.includes(w))) return PHRASE;
    if (cap < WORDS) return 0;
    if (q.every((w) => startsWord(w, p))) return WORDS;
    if (compactQ.length >= 4 && /[a-z]/.test(compactQ) && p.tails.some((t) => t.startsWith(compactQ))) return WORDS; // "solring"
    if (cap < CODES) return 0;
    if (q.every((w) => startsWord(w, p) || p.codes.has(w))) return CODES;
    if (cap < INSIDE) return 0;
    if (q.every((w) => startsWord(w, p) || p.codes.has(w) || inside(w, p))) return INSIDE;
    if (compactQ.length >= 4 && /[a-z]/.test(compactQ) && p.compact.some((c) => c.includes(compactQ))) return INSIDE;
    if (cap < TYPO) return 0;
    if (q.every((w) => startsWord(w, p) || p.codes.has(w) || inside(w, p) || nearWord(w, p))) return TYPO;
    return 0;
  }

  // Filters `rows` with `query`; prep(row) gives the row's prepared form. Returns { rows, tier }: the rows of the best
  // tier that matched anything (tier 0 when the query is empty and every row is returned).
  function search(rows, query, prep) {
    const q = normalize(query).split(' ').filter(Boolean);
    if (!q.length) return { rows, tier: 0 };
    const phrase = q.join(' '), compactQ = q.join('');
    let best = TYPO, hits = [];
    for (const r of rows) {
      const t = tierOf(q, phrase, compactQ, prep(r), best);
      if (!t) continue;
      if (t < best) { best = t; hits = [r]; } else hits.push(r);
    }
    return { rows: hits, tier: hits.length ? best : 0 };
  }

  // A short note for the UI when the results are a fallback the user might not expect, else ''.
  const tierNote = (tier) => (tier === INSIDE ? 'No match at the start of a word, so matches inside words are shown.'
    : tier === TYPO ? 'No exact match, so close matches (small typos) are shown.' : '');

  const api = { normalize, prepare, search, tierNote, within, PHRASE, WORDS, CODES, INSIDE, TYPO };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CardSearch = api;
})(typeof window !== 'undefined' ? window : globalThis);
