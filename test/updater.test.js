'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { Updater, compareVersions, plainNotes } = require('../src/main/updater');

const quiet = { info() {}, warn() {}, error() {} };

test('version ordering incl. pre-releases', () => {
  assert.ok(compareVersions('v1.2.0', '1.1.9') > 0);
  assert.ok(compareVersions('0.10.0', '0.9.0') > 0);          // numeric, not lexical
  assert.ok(compareVersions('1.0.0', '1.0.0-beta.2') > 0);    // release beats its pre-release
  assert.ok(compareVersions('1.0.0-beta.10', '1.0.0-beta.2') > 0);
  assert.strictEqual(compareVersions('v1.0.0', '1.0.0'), 0);
  assert.strictEqual(compareVersions('garbage', '1.0.0'), 0);
});

test('release notes are reduced to safe plain text', () => {
  const out = plainNotes('<h2>New</h2><ul><li>Fast <b>import</b></li></ul><script>alert(1)</script> a &amp; b');
  assert.ok(!/[<>]/.test(out.replace(/&/g, '')) || !out.includes('<script'));
  assert.match(out, /Fast import/); assert.match(out, /a & b/);
  assert.strictEqual(plainNotes([{ note: 'one' }, { note: 'two' }]), 'one\n\ntwo');
});

test('manual mode (portable/dev): newer release -> available with download url', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ tag_name: 'v0.3.0', body: '## Fixed\n- thing', html_url: 'https://github.com/o/r/releases/tag/v0.3.0' }) });
  const u = new Updater({ currentVersion: '0.2.0', repo: 'o/r', log: quiet, fetchImpl });
  const seen = []; u.on('state', (s) => seen.push(s.status));
  const s = await u.check();
  assert.deepStrictEqual([s.status, s.version, s.url], ['available', '0.3.0', 'https://github.com/o/r/releases/tag/v0.3.0']);
  assert.deepStrictEqual(seen, ['checking', 'available']);
  await assert.rejects(u.download(), /cannot update itself/);
});

test('manual mode: same version, no releases (404) and network errors', async () => {
  const mk = (fetchImpl) => new Updater({ currentVersion: '0.2.0', repo: 'o/r', log: quiet, fetchImpl });
  assert.strictEqual((await mk(async () => ({ ok: true, status: 200, json: async () => ({ tag_name: 'v0.2.0' }) })).check()).status, 'none');
  assert.strictEqual((await mk(async () => ({ ok: false, status: 404 })).check()).status, 'none');
  const bad = await mk(async () => { const e = new TypeError('fetch failed'); e.cause = { code: 'ENOTFOUND' }; throw e; }).check();
  assert.strictEqual(bad.status, 'error'); assert.match(bad.error, /ENOTFOUND/);
});

test('auto mode: check -> download -> ready -> install uses electron-updater', async () => {
  const au = new EventEmitter(); const calls = [];
  au.checkForUpdates = async () => { calls.push('check'); au.emit('update-available', { version: '0.3.0', releaseNotes: '<p>Hello</p>' }); };
  au.downloadUpdate = async () => { calls.push('download'); au.emit('download-progress', { percent: 41.6 }); au.emit('update-downloaded', { version: '0.3.0' }); };
  au.quitAndInstall = (...a) => calls.push(['install', ...a]);
  const u = new Updater({ currentVersion: '0.2.0', repo: 'o/r', log: quiet, autoUpdater: au, canAuto: true });
  assert.strictEqual(au.autoDownload, false); // never downloads without the user's click
  let s = await u.check(); assert.deepStrictEqual([s.status, s.notes], ['available', 'Hello']);
  assert.throws(() => u.install(), /No downloaded update/);
  await u.download(); assert.strictEqual(u.state.status, 'ready');
  u.install(); assert.deepStrictEqual(calls, ['check', 'download', ['install', false, true]]);
});

test('auto mode surfaces updater errors', async () => {
  const au = new EventEmitter(); au.checkForUpdates = async () => au.emit('error', new Error('signature mismatch'));
  const u = new Updater({ currentVersion: '0.2.0', repo: 'o/r', log: quiet, autoUpdater: au, canAuto: true });
  await u.check(); assert.deepStrictEqual([u.state.status, u.state.error], ['error', 'signature mismatch']);
});
