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
let server = spawn('node', ['server.js'], {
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

  // 2a. iPhone Safari tab opening ?invite=CODE must NOT consume the code and must show install hint + Copy button
  const iosTabCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const iosPage = await iosTabCtx.newPage();
  await iosPage.goto(`${BASE}/?invite=${inviteCode}`, { waitUntil: 'networkidle' });
  await iosPage.waitForSelector('#joinSheet[open]');
  const iosHintVisible = await iosPage.locator('#iosInstallHint').isVisible();
  const copyBtnVisible = await iosPage.locator('#copyJoinCodeBtn').isVisible();
  const joinBtnHidden = await iosPage.locator('#joinSubmitBtn').isHidden();
  assert.equal(iosHintVisible, true, 'iOS Safari tab shows install hint');
  assert.equal(copyBtnVisible, true, 'iOS Safari tab shows Copy code button');
  assert.equal(joinBtnHidden, true, 'iOS Safari tab hides Join button so code is not consumed');
  await iosTabCtx.close();

  // 2b. Setup key typed on partner join screen is rejected with clear message and changes nothing
  await partner.goto(`${BASE}/?invite=${inviteCode}`, { waitUntil: 'networkidle' });
  await partner.waitForSelector('#joinSheet[open]');
  await partner.fill('#joinCode', e2eSetupSecret);
  await partner.click('#joinSubmitBtn');
  await partner.waitForFunction(() => document.querySelector('#joinError')?.innerText.includes("This is the owner key"));

  // 2c. Partner joins once in one tap with the real invite code, lands on Home, sees Coffee category
  await partner.fill('#joinCode', inviteCode);
  await partner.click('#joinSubmitBtn');
  await partner.waitForFunction(() => !document.querySelector('#joinSheet')?.open);
  await partner.waitForFunction(() => document.querySelector('#cats')?.innerText.includes('Coffee'));

  // Reusing the same invite code fails with "Code already used. Ask for a new one"
  const replayRes = await partner.request.post(`${BASE}/api/invites/accept`, {
    data: { code: inviteCode, label: 'Replay' },
  });
  assert.equal(replayRes.status(), 400);
  assert.equal((await replayRes.json()).error, 'Code already used. Ask for a new one');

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

  // 4b. Partner stays connected after app restart (reload)
  await partner.reload({ waitUntil: 'networkidle' });
  await partner.waitForFunction(() => document.querySelector('#syncStatus')?.innerText === 'Synced', null, { timeout: 10000 });
  await partner.waitForFunction(() => document.querySelector('#recent')?.innerText.includes('Latte'));

  // 5. Server DB wipe -> partner sees waiting message (NOT revoked), owner auto-recovers, partner reconnects silently
  server.kill();
  await new Promise(r => setTimeout(r, 400));
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(DB_PATH + ext); } catch {}
  }
  server = spawn('node', ['server.js'], {
    env: { ...process.env, PORT: String(PORT), DB_PATH, SETUP_SECRET: e2eSetupSecret },
    stdio: 'ignore',
  });
  await new Promise(r => setTimeout(r, 800));

  // Partner syncs before owner -> sees "Waiting for the owner's phone to reconnect", NOT "Access revoked"
  await partner.click('#syncStatus');
  await partner.waitForFunction(
    () => document.querySelector('#syncStatus')?.innerText.includes("Waiting for the owner's phone to reconnect"),
    null,
    { timeout: 10000 }
  );

  // Owner syncs -> auto-re-registers with saved setup key and re-uploads partner token
  await owner.click('#syncStatus');
  await owner.waitForFunction(() => document.querySelector('#syncStatus')?.innerText === 'Synced', null, { timeout: 15000 });

  // Partner syncs -> reconnects silently without a new invite!
  await partner.click('#syncStatus');
  await partner.waitForFunction(() => document.querySelector('#syncStatus')?.innerText === 'Synced', null, { timeout: 15000 });

  // 6. Owner revokes partner -> partner sees "The owner removed your access" ONLY then
  await owner.click('nav.tabs [data-v="ins"]');
  await owner.waitForSelector('#revokePartner');
  await owner.click('#revokePartner');
  await owner.waitForTimeout(300);
  await partner.click('#syncStatus');
  await partner.waitForFunction(
    () => document.querySelector('#syncStatus')?.innerText.includes('The owner removed your access'),
    null,
    { timeout: 10000 }
  );

  console.log('ALL TWO-CLIENT E2E CHECKS PASSED');
} finally {
  await browser.close();
  server.kill();
}
