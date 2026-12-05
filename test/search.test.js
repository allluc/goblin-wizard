'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { normalize, prepare, makeMatcher, search, within, EXACT, CLOSE } = require('../src/renderer/search');

const CARDS = ['Sol Ring', 'Lightning Bolt', "Teferi's Protection", 'Delver of Secrets // Insectile Aberration',
  'Jötun Grunt', 'Sheoldred, the Apocalypse', 'Swords to Plowshares', 'Bolt Bend', 'Boil'].map((name) => ({ name, setCode: 'c21' }));
const prep = (c) => prepare(c.name, c.setCode);
const names = (q) => search(CARDS, q, prep).rows.map((c) => c.name);

test('search: normalize drops case, accents, apostrophes and punctuation', () => {
  assert.strictEqual(normalize("Jötun  Grunt"), 'jotun grunt');
  assert.strictEqual(normalize("Teferi's Protection"), 'teferis protection');
  assert.strictEqual(normalize('Delver of Secrets // Insectile Aberration'), 'delver of secrets insectile aberration');
});

test('search: partial words in any order, punctuation and accents ignored', () => {
  assert.deepStrictEqual(names('ring sol'), ['Sol Ring']);
  assert.deepStrictEqual(names('light bol'), ['Lightning Bolt']);
  assert.deepStrictEqual(names('teferis'), ["Teferi's Protection"]);
  assert.deepStrictEqual(names("teferi's prot"), ["Teferi's Protection"]);
  assert.deepStrictEqual(names('jotun'), ['Jötun Grunt']);
  assert.deepStrictEqual(names('insectile'), ['Delver of Secrets // Insectile Aberration']);
  assert.deepStrictEqual(names('sheoldred apocalypse'), ['Sheoldred, the Apocalypse']);
  assert.deepStrictEqual(names('solring'), ['Sol Ring']);
  assert.deepStrictEqual(names('  '), CARDS.map((c) => c.name));
});

test('search: typos fall back to close matches only when nothing matches exactly', () => {
  assert.deepStrictEqual(search(CARDS, 'lightening bolt', prep), { rows: [CARDS[1]], close: true });
  assert.deepStrictEqual(names('sheoldread'), ['Sheoldred, the Apocalypse']);
  assert.deepStrictEqual(names('swrods plowshares'), ['Swords to Plowshares']); // swapped letters
  assert.deepStrictEqual(names('protecton'), ["Teferi's Protection"]);
  // "bolt" matches Lightning Bolt and Bolt Bend exactly, so the typo match "Boil" is not shown.
  assert.deepStrictEqual(names('bolt'), ['Lightning Bolt', 'Bolt Bend']);
  assert.deepStrictEqual(names('tefri'), ["Teferi's Protection"]); // typo in the start of a longer word
  // Short words need an exact match: no typo allowed under 4 letters.
  assert.deepStrictEqual(names('sok'), []);
  assert.deepStrictEqual(names('zzzzzz'), []);
});

test('search: short numbers must be whole words, short words must start a word', () => {
  const lines = [['Sol Ring', 'c21', '263', 'Box 1', '#1001 x2'], ["Teferi's Protection", 'c17', '8', 'Box 2', '#1002'], ['Proof of Concept', 'x', '1', 'Box 1', '']];
  const hit = (q) => search(lines, q, (l) => prepare(...l)).rows.map((l) => l[0]);
  assert.deepStrictEqual(hit('box 2'), ["Teferi's Protection"]);
  assert.deepStrictEqual(hit('263'), ['Sol Ring']);
  assert.deepStrictEqual(hit('26'), []);
  assert.deepStrictEqual(hit('1002'), ["Teferi's Protection"]);
  assert.deepStrictEqual(hit('of'), ['Proof of Concept']); // the word "of", not the "of" inside "Proof"
  assert.deepStrictEqual(hit('pr'), ["Teferi's Protection", 'Proof of Concept']);
  assert.deepStrictEqual(hit('1263'), []); // numbers get no typo allowance
});

test('search: matcher scores and the edit-distance check', () => {
  const m = makeMatcher('lightnig');
  assert.strictEqual(m(prepare('Lightning Bolt')), CLOSE);
  assert.strictEqual(makeMatcher('lightn')(prepare('Lightning Bolt')), EXACT);
  assert.strictEqual(makeMatcher(''), null);
  assert.strictEqual(within('abcd', 'abdc', 1), true);
  assert.strictEqual(within('abcd', 'xyzw', 2), false);
  assert.strictEqual(within('kitten', 'sitting', 2), false);
  assert.strictEqual(within('kitten', 'sitting', 3), true);
});
