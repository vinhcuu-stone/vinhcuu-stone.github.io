'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const ROOT = path.resolve(__dirname, '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function startServer() {
  const srv = http.createServer((req, res) => {
    const clean = (req.url || '/').split('?')[0];
    const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => srv.listen(0, '127.0.0.1', () => resolve(srv)));
}

test('login gate blocks unauthenticated access and inline packing/features render cleanly', async () => {
  const srv = await startServer();
  const port = srv.address().port;
  const browser = await chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await page.waitForSelector('#vcLoginOverlay');
    await page.waitForSelector('#vcThemeToggle');
    const hidden = await page.getAttribute('#vcLoginOverlay', 'hidden');
    assert.equal(hidden, null, 'Login overlay must be visible before login');

    // Verify VCFeatures and VCInline loaded and mounted without runtime errors.
    const check = await page.evaluate(() => {
      return {
        hasSecurity: typeof globalThis.VCSecurity === 'object',
        hasFeatures: typeof globalThis.VCFeatures === 'object',
        hasInline: typeof globalThis.VCInline === 'object',
        hasData: typeof VCData === 'object',
        inlinePackExists: !!document.getElementById('vcInlinePacking'),
        themeBtnExists: !!document.getElementById('vcThemeToggle'),
        portPathExists: !!document.getElementById('vcPortPath')
      };
    });
    assert.equal(check.hasSecurity, true);
    assert.equal(check.hasFeatures, true);
    assert.equal(check.hasInline, true);
    assert.equal(check.hasData, true);
    assert.equal(check.inlinePackExists, true);
    assert.equal(check.themeBtnExists, true);
    assert.equal(check.portPathExists, true);

    // Editing payloadKg updates inline packing calculation locally with 0 Firestore writes.
    await page.fill('#vcInlinePayloadKg', '20000');
    await page.dispatchEvent('#vcInlinePayloadKg', 'change');
    const textAfter = await page.textContent('#vcInlinePacking');
    assert.ok(textAfter.includes('20.000') || textAfter.includes('20,000') || textAfter.includes('20000'));
    const usage = await page.evaluate(() => globalThis.VCSecurity.getUsage());
    assert.equal(usage.sessionWrites, 0, 'Editing inline packing must trigger 0 Cloud writes');
    assert.deepEqual(errors, [], 'Page should have 0 uncaught runtime errors');
  } finally {
    await browser.close();
    srv.close();
  }
});
