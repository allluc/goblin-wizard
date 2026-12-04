'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Logger, redact, redactString } = require('../src/main/logger');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gw-log-'));

test('redacts tokens, emails and secret-looking keys', () => {
  assert.strictEqual(redactString('auth mpat_abc123XYZ_-9 for me@shop.com'), 'auth [token] for [email]');
  assert.deepStrictEqual(redact({ a: 1, token: 'x', headers: { 'X-ManaPool-Access-Token': 'y', Accept: 'json' }, email: 'me@shop.com' }),
    { a: 1, token: '[redacted]', headers: { 'X-ManaPool-Access-Token': '[redacted]', Accept: 'json' }, email: '[redacted]' });
});

test('writes lines, counts errors, keeps stacks, hides home folder', () => {
  const l = new Logger({ dir: tmp() });
  l.info('app', 'started');
  l.error('orders:fetch', new Error(`failed for ${os.homedir()}/x with mpat_secret123456`));
  const txt = fs.readFileSync(l.file, 'utf8');
  assert.match(txt, /INFO  \[app\] started/);
  assert.match(txt, /ERROR \[orders:fetch\] failed for ~\/x with \[token\]/);
  assert.match(txt, /\n    Error: failed/); // stack follows
  assert.ok(!txt.includes('mpat_secret'));
  assert.strictEqual(l.errorCount, 1);
});

test('rotates when the file gets too big and export includes older entries', () => {
  const l = new Logger({ dir: tmp(), maxBytes: 300, keep: 2 });
  for (let i = 0; i < 30; i++) l.info('t', `line number ${i} ${'x'.repeat(20)}`);
  assert.ok(fs.existsSync(l.file + '.1'));
  const out = l.exportText();
  assert.match(out, /Goblin Wizard diagnostic log/);
  assert.match(out, /line number 29/);
});

test('export header carries diagnostics but redacts values', () => {
  const l = new Logger({ dir: tmp(), meta: () => ({ Version: '1.2.3', Account: 'me@shop.com' }) });
  l.warn('x', 'hello');
  const out = l.exportText();
  assert.match(out, /Version:\s+1\.2\.3/);
  assert.match(out, /Account:\s+\[email\]/);
});
