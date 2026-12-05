import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const e2eSetupSecret = process.env.E2E_SETUP_SECRET;
if (!e2eSetupSecret) {
  console.error('Error: E2E_SETUP_SECRET environment variable is required.');
  process.exit(1);
}

const DB_PATH = '/tmp/pocket-two-client-e2e.db';
for (const ext of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(DB_PATH + ext); } catch {}
}

const PORT = 3457;
const BASE = `http://localhost:${PORT}`;
const server = spawn('node', ['server.js'], {
  env: { ...process.env, PORT: String(PORT), DB_PATH, SETUP_SECRET: e2eSetupSecret },
  stdio: 'ignore',
});

await new Promise(r => setTimeout(r, 800));

const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
});

try {
  // 0. Check /healthz
  const ownerCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const partnerCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  const owner = await ownerCtx.newPage();
  const partner = await partnerCtx.newPage();

  const hz = await owner.request.get(`${BASE}/healthz`);
  assert.equal(hz.status(), 200);
  const hzBody = await hz.json();
  assert.equal(hzBody.ok, true);

  // 1. Owner loads app, enters setup code, creates a new category via bottom sheet, and invites partner (Can view)
  await owner.goto(BASE, { waitUntil: 'networkidle' });
  await owner.waitForSelector('#setupSheet[open]');
  await owner.fill('#setupCode', e2eSetupSecret);
  await owner.click('#setupForm button.primary');
  await owner.waitForFunction(() => document.querySelector('#syncStatus')?.innerText === 'Synced');
  await owner.click('nav.tabs [data-v="ins"]');
  await owner.click('#openNewCat');
  await owner.fill('#catName', 'Coffee');
  await owner.click('[data-pick-em="☕"]');
  await owner.fill('#catBudget', '500');
  await owner.click('#catSaveBtn');

  await owner.click('nav.tabs [data-v="home"]');
  await owner.waitForFunction(() => document.querySelector('#cats')?.innerText.includes('Coffee'));

  // Create invite (Can view)
  await owner.click('nav.tabs [data-v="ins"]');
  await owner.selectOption('#invRole', 'monitor-view');
  await owner.click('#mkInvite');
  await owner.waitForSelector('.code-pill');
  const inviteCode = (await owner.locator('.code-pill').innerText()).trim();
  assert.ok(inviteCode.length >= 8, 'Invite code generated');

  // 2. Partner joins via invite link, sees Coffee category
  await partner.goto(`${BASE}/?invite=${inviteCode}`, { waitUntil: 'networkidle' });
  await partner.waitForFunction(() => document.querySelector('#cats')?.innerText.includes('Coffee'));

  // View-only partner cannot write: server returns 403
  const partnerToken = await partner.evaluate(() => JSON.parse(localStorage.getItem('pocket-auth-v1')).token);
  const forbiddenRes = await partner.request.post(`${BASE}/api/sync`, {
    headers: { Authorization: `Bearer ${partnerToken}`, 'Content-Type': 'application/json' },
    data: {
      since: 0,
      records: [{ kind: 'tx', id: 'evil-1', data: { type: 'expense', title: 'Hack', category: 'Food', amount: 100, date: '2026-12-06' }, updatedAt: Date.now() }],
    },
  });
  assert.equal(forbiddenRes.status(), 403);

  // 3. Owner adds an expense -> partner sees it within ~20s (app open)
  await owner.click('nav.tabs [data-v="home"]');
  await owner.click('#add');
  await owner.fill('#fAmt', '120');
  await owner.fill('#fName', 'Latte');
  await owner.selectOption('#fCat', 'Coffee');
  await owner.click('#form button.primary');

  // Partner should receive it via 20s poll (or sooner)
  await partner.waitForFunction(() => document.querySelector('#recent')?.innerText.includes('Latte'), null, { timeout: 24000 });

  // 4. Switch partner to Can edit, partner edits offline -> reconnects -> merges with no duplicates
  await owner.click('nav.tabs [data-v="ins"]');
  await owner.selectOption('#partnerRole', 'monitor-edit');
  await owner.waitForTimeout(300);

  // Trigger sync on partner so partner learns its new 'monitor-edit' role
  await partner.click('#syncStatus');
  await partner.waitForFunction(() => document.querySelector('#add')?.style.display !== 'none');

  // Partner goes offline and adds an expense
  await partnerCtx.setOffline(true);
  await partner.click('#add');
  await partner.fill('#fAmt', '85');
  await partner.fill('#fName', 'Bus pass');
  await partner.click('#form button.primary');
  await partner.waitForFunction(() => document.querySelector('#syncStatus')?.innerText.includes('Offline'));

  // Partner reconnects (simulate cold start: delay first /api/sync by 3s to trigger "Waking server…")
  let delayedOnce = false;
  await partner.route('**/api/sync', async route => {
    if (!delayedOnce) {
      delayedOnce = true;
      await new Promise(r => setTimeout(r, 3000));
    }
    await route.continue();
  });

  await partnerCtx.setOffline(false);
  await partner.click('#syncStatus');
  await partner.waitForFunction(() => document.querySelector('#syncStatus')?.innerText === 'Synced', null, { timeout: 15000 });

  // Owner syncs and sees 'Bus pass' once (no duplicates)
  await owner.click('#syncStatus');
  await owner.waitForFunction(() => document.querySelector('#recent')?.innerText.includes('Bus pass'), null, { timeout: 10000 });
  const busCount = await owner.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('pocket-store-v1'));
    return raw.records.filter(r => r.kind === 'tx' && r.data.title === 'Bus pass').length;
  });
  assert.equal(busCount, 1, 'No duplicate Bus pass entries');

  // 5. Revoked partner is cut off (401)
  await owner.click('#revokePartner');
  await owner.waitForTimeout(300);
  await partner.click('#syncStatus');
  await partner.waitForFunction(() => document.querySelector('#syncStatus')?.innerText.includes('Access revoked'), null, { timeout: 10000 });

  console.log('ALL TWO-CLIENT E2E CHECKS PASSED');
} finally {
  await browser.close();
  server.kill();
}
