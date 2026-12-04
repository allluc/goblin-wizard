#!/usr/bin/env node
'use strict';
// Builds Markdown release notes from git history between the previous tag and this one.
// Usage: node tools/release-notes.js <tag> [owner/repo]     (prints Markdown to stdout)
// NOTES_VERSION overrides the version shown (used for dry-run builds from a branch).
const { execFileSync } = require('node:child_process');

const SECTIONS = [
  ['feat', 'New'], ['fix', 'Fixed'], ['perf', 'Faster'], ['docs', 'Documentation'],
  ['refactor', 'Maintenance'], ['chore', 'Maintenance'], ['ci', 'Maintenance'], ['build', 'Maintenance'], ['test', 'Maintenance'], ['style', 'Maintenance'],
];
const ORDER = ['New', 'Fixed', 'Faster', 'Documentation', 'Maintenance', 'Other changes'];

// Conventional prefixes ("feat: ...", "fix(ui): ...") are grouped. Anything else is judged by its first words.
function classify(subject) {
  const m = /^(\w+)(?:\([^)]*\))?!?:\s*(.+)$/.exec(subject);
  if (m) { const s = SECTIONS.find(([k]) => k === m[1].toLowerCase()); if (s) return [s[1], m[2]]; }
  const w = subject.toLowerCase();
  if (/^(add|new|support|introduce|implement)\b/.test(w)) return ['New', subject];
  if (/^(fix|resolve|correct|harden|conform)\b/.test(w)) return ['Fixed', subject];
  return ['Other changes', subject];
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function buildNotes({ tag, prev, commits, repo, version = tag }) {
  const groups = new Map();
  for (const c of commits) {
    if (/^Merge (branch|pull request)/.test(c.subject)) continue;
    const [sec, text] = classify(c.subject);
    if (!groups.has(sec)) groups.set(sec, []);
    groups.get(sec).push(`- ${cap(text)} (${c.hash})`);
  }
  const ver = version.replace(/^v/, '');
  const out = [`## Goblin Wizard ${ver}`, ''];
  if (!groups.size) out.push('No code changes since the previous release.', '');
  for (const sec of ORDER) if (groups.has(sec)) out.push(`### ${sec}`, ...groups.get(sec), '');
  out.push('### Install',
    '- **Windows installer:** `GoblinWizard-' + tag.replace(/^v/, '') + '-nsis.exe`. Pick an install folder, then launch from the Start menu.',
    '- **Portable:** `GoblinWizard-' + tag.replace(/^v/, '') + '-portable.exe`. Runs without installing; keep it anywhere.',
    '- Windows may show a "SmartScreen" warning because the app is not code-signed yet. Choose **More info**, then **Run anyway**.',
    '- Verify a download against `SHA256SUMS.txt`.',
    '',
    '### If something goes wrong',
    'Open the app, click **Log** in the top-right corner, then **Download log** and send the file along. Tokens and emails are removed from it automatically.', '');
  if (repo && prev) out.push(`**Full changelog:** https://github.com/${repo}/compare/${prev}...${tag}`, '');
  return out.join('\n');
}

function git(...args) { return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
function collect(tag) {
  let prev = '';
  try { prev = git('describe', '--tags', '--abbrev=0', `${tag}^`, '--match', 'v*'); } catch { /* first release */ }
  const range = prev ? `${prev}..${tag}` : tag;
  const commits = git('log', range, '--no-merges', '--pretty=format:%h\t%s').split('\n').filter(Boolean)
    .map((l) => { const [hash, ...s] = l.split('\t'); return { hash, subject: s.join('\t') }; });
  return { prev, commits };
}

if (require.main === module) {
  const tag = process.argv[2];
  if (!tag) { console.error('usage: release-notes.js <tag> [owner/repo]'); process.exit(2); }
  const { prev, commits } = collect(tag);
  process.stdout.write(buildNotes({ tag, prev, commits, repo: process.argv[3], version: process.env.NOTES_VERSION || tag }));
}
module.exports = { buildNotes, classify };
