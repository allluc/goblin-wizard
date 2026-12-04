'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildNotes, classify } = require('../tools/release-notes');

test('classify handles conventional and plain subjects', () => {
  assert.deepStrictEqual(classify('feat(ui): drag and drop'), ['New', 'drag and drop']);
  assert.deepStrictEqual(classify('fix: crash on import'), ['Fixed', 'crash on import']);
  assert.deepStrictEqual(classify('Add Windows release build'), ['New', 'Add Windows release build']);
  assert.deepStrictEqual(classify('Conform client to spec'), ['Fixed', 'Conform client to spec']);
  assert.deepStrictEqual(classify('Update things'), ['Other changes', 'Update things']);
});

test('notes group sections in order, skip merges, link the changelog', () => {
  const md = buildNotes({ tag: 'v1.2.0', prev: 'v1.1.0', repo: 'me/app', commits: [
    { hash: 'a1', subject: 'chore: bump deps' }, { hash: 'b2', subject: 'fix: pick sheet total' },
    { hash: 'c3', subject: 'feat: log download' }, { hash: 'd4', subject: 'Merge pull request #3 from x/y' } ] });
  assert.ok(md.indexOf('### New') < md.indexOf('### Fixed') && md.indexOf('### Fixed') < md.indexOf('### Maintenance'));
  assert.match(md, /- Log download \(c3\)/);
  assert.ok(!md.includes('Merge pull request'));
  assert.match(md, /GoblinWizard-1\.2\.0-nsis\.exe/);
  assert.match(md, /compare\/v1\.1\.0\.\.\.v1\.2\.0/);
  assert.match(md, /Log\*\* in the top-right/);
});

test('no commits still produces notes', () => {
  assert.match(buildNotes({ tag: 'v1.0.0', prev: '', commits: [] }), /No code changes/);
});
