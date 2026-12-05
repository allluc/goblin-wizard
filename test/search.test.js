'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { normalize, prepare, search, tierNote, within, PHRASE, WORDS, CODES, INSIDE, TYPO } = require('../src/renderer/search');

// Inventory-style rows: the name is searched, set code and collector number only when typed exactly, set name never.
const card = (name, setCode = 'c21', number = '1', setName = 'Commander 2021') => ({ name, setCode, number, setName });
const prep = (c) => prepare({ text: [c.name], codes: [c.setCode, c.number] });
const find = (rows, q) => search(rows, q, prep);
const names = (rows, q) => find(rows, q).rows.map((c) => c.name);

const CARDS = [card('Sol Ring', 'c21', '263'), card('Sol Ring', 'cmm', '464'), card('Lightning Bolt', 'm10', '146'), card("Teferi's Protection"),
  card('Delver of Secrets // Insectile Aberration'), card('Jötun Grunt'), card('Sheoldred, the Apocalypse'), card('Swords to Plowshares'),
  card('Bolt Bend'), card('Boil')];

test('search: normalize drops case, accents, apostrophes and punctuation', () => {
  assert.strictEqual(normalize('Jötun  Grunt'), 'jotun grunt');
  assert.strictEqual(normalize("Teferi's Protection"), 'teferis protection');
  assert.strictEqual(normalize('Delver of Secrets // Insectile Aberration'), 'delver of secrets insectile aberration');
});

// The case from a real collection: "one ring" matched 21 rows, only 5 of them the cards meant.
test('search: "one ring" finds the One Ring cards, not words that merely contain "one" or "ring"', () => {
  const rows = [card('The One Ring', 'ltr', '246'), card('One Ring to Rule Them All', 'ltr', '380'),
    card('Gathering Stone'), card('Altar of Bhaal // Bone Offering'), card('Hushbringer', 'eld', '18', 'Throne of Eldraine'),
    card('Bring the Ending', 'one', '44', 'Phyrexia: All Will Be One'), card('Searing Barrage', 'eld', '138', 'Throne of Eldraine'),
    card('Sol Ring'), card('Cleansing Wildfire'), card('Fire Prophecy'), card('Bonfire of the Damned')];
  assert.deepStrictEqual(names(rows, 'one ring'), ['The One Ring', 'One Ring to Rule Them All']);
  assert.deepStrictEqual(find(rows, 'one ring').tier, PHRASE);
  assert.deepStrictEqual(names(rows, 'ring one'), ['The One Ring', 'One Ring to Rule Them All']); // any order
  assert.deepStrictEqual(names(rows, 'the one'), ['The One Ring']); // not every ONE-set card with "the" in its name
  assert.deepStrictEqual(names(rows, 'ring'), ['The One Ring', 'One Ring to Rule Them All', 'Sol Ring']);
  assert.deepStrictEqual(names(rows, 'rule them'), ['One Ring to Rule Them All']);
  // Words inside words only when nothing starts with them.
  assert.deepStrictEqual(names(rows, 'fire'), ['Fire Prophecy']);
  assert.deepStrictEqual(names(rows, 'wildfire'), ['Cleansing Wildfire']);
  assert.deepStrictEqual(find(rows, 'ffering'), { rows: [rows[3]], tier: INSIDE });
  // The set name is not searched; the set code only when typed as a word of its own.
  assert.deepStrictEqual(names(rows, 'throne'), []);
});

test('search: partial words in any order, set code and collector number, no spaces', () => {
  assert.deepStrictEqual(names(CARDS, 'ring sol'), ['Sol Ring', 'Sol Ring']);
  assert.deepStrictEqual(names(CARDS, 'light bol'), ['Lightning Bolt']);
  assert.deepStrictEqual(names(CARDS, 'teferis'), ["Teferi's Protection"]);
  assert.deepStrictEqual(names(CARDS, "teferi's prot"), ["Teferi's Protection"]);
  assert.deepStrictEqual(names(CARDS, 'jotun'), ['Jötun Grunt']);
  assert.deepStrictEqual(names(CARDS, 'insectile'), ['Delver of Secrets // Insectile Aberration']);
  assert.deepStrictEqual(names(CARDS, 'sheoldred apocalypse'), ['Sheoldred, the Apocalypse']);
  assert.deepStrictEqual(find(CARDS, 'sol ring c21'), { rows: [CARDS[0]], tier: CODES });
  assert.deepStrictEqual(find(CARDS, 'sol ring 464').rows, [CARDS[1]]);
  assert.deepStrictEqual(find(CARDS, 'solring').tier, WORDS); // spaces left out: a normal match, no note
  assert.deepStrictEqual(find(CARDS, 'olring').tier, INSIDE);
  assert.deepStrictEqual(names(CARDS, 'solring'), ['Sol Ring', 'Sol Ring']);
  assert.deepStrictEqual(find(CARDS, '  '), { rows: CARDS, tier: 0 });
});

test('search: typos are a last resort, with a note', () => {
  assert.deepStrictEqual(find(CARDS, 'lightening bolt'), { rows: [CARDS[2]], tier: TYPO });
  assert.deepStrictEqual(names(CARDS, 'sheoldread'), ['Sheoldred, the Apocalypse']);
  assert.deepStrictEqual(names(CARDS, 'swrods plowshares'), ['Swords to Plowshares']); // swapped letters
  assert.deepStrictEqual(names(CARDS, 'protecton'), ["Teferi's Protection"]);
  assert.deepStrictEqual(names(CARDS, 'tefri'), ["Teferi's Protection"]); // typo in the start of a longer word
  assert.deepStrictEqual(names(CARDS, 'bolt'), ['Lightning Bolt', 'Bolt Bend']); // not the typo match "Boil"
  assert.deepStrictEqual(names(CARDS, 'sok'), []); // no typo allowed under 4 letters
  assert.deepStrictEqual(names(CARDS, 'zzzzzz'), []);
  assert.match(tierNote(TYPO), /typo/); assert.match(tierNote(INSIDE), /inside words/);
  assert.strictEqual(tierNote(PHRASE), ''); assert.strictEqual(tierNote(WORDS), '');
});

// Pick sheet lines: card name, location and orders are text; set code and number are codes.
test('search: pick sheet lines by card, location or order; short numbers must be whole words', () => {
  const lines = [['Sol Ring', 'c21', '263', 'Box 1', '#1001 x2'], ["Teferi's Protection", 'c17', '8', 'Box 2', '#1002'], ['Proof of Concept', 'x', '1', 'Box 1', '']];
  const hit = (q) => search(lines, q, (l) => prepare({ text: [l[0], l[3], l[4]], codes: [l[1], l[2]] })).rows.map((l) => l[0]);
  assert.deepStrictEqual(hit('box 2'), ["Teferi's Protection"]);
  assert.deepStrictEqual(hit('box 1'), ['Sol Ring', 'Proof of Concept']);
  assert.deepStrictEqual(hit('263'), ['Sol Ring']);
  assert.deepStrictEqual(hit('26'), []);
  assert.deepStrictEqual(hit('1002'), ["Teferi's Protection"]);
  assert.deepStrictEqual(hit('of'), ['Proof of Concept']); // the word "of", not the "of" inside "Proof"
  assert.deepStrictEqual(hit('pr'), ["Teferi's Protection", 'Proof of Concept']);
  assert.deepStrictEqual(hit('1263'), []); // numbers get no typo allowance
});

test('search: edit-distance check', () => {
  assert.strictEqual(within('abcd', 'abdc', 1), true);
  assert.strictEqual(within('abcd', 'xyzw', 2), false);
  assert.strictEqual(within('kitten', 'sitting', 2), false);
  assert.strictEqual(within('kitten', 'sitting', 3), true);
});
