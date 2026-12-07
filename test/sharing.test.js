const test = require('node:test');
const assert = require('node:assert/strict');
const { createDb } = require('../db');

test('owner registration, single-use invite, and replay rejection', () => {
  const db = createDb(':memory:');
  assert.equal(db.hasOwner(), false);
  assert.equal(db.registerOwner('owner-secret-token-123456'), true);
  assert.equal(db.hasOwner(), true);
  // Cannot register a second owner
  assert.equal(db.registerOwner('attacker-token-1234567890'), false);

  const inv = db.createInvite('monitor-view');
  assert.ok(inv && inv.code);

  const accepted = db.acceptInvite(inv.code, 'Girlfriend');
  assert.ok(accepted.token);
  assert.equal(accepted.role, 'monitor-view');

  // Reusing same code fails with distinct "already used" message
  const replay = db.acceptInvite(inv.code);
  assert.equal(replay.error, 'Code already used. Ask for a new one');
  // Unknown code fails with "Code not found"
  assert.equal(db.acceptInvite('XXXX-YYYY').error, 'Code not found');
  db.close();
});

test('expired invite is rejected', () => {
  const db = createDb(':memory:');
  db.registerOwner('owner-secret-token-123456');
  const inv = db.createInvite('monitor-view');
  // Force expiry in the past
  db.raw.prepare('UPDATE invites SET expires_at = ?').run(Date.now() - 1000);
  const res = db.acceptInvite(inv.code);
  assert.equal(res.error, 'Code expired. Ask for a new one');
  db.close();
});

test('role switching and revoking take effect immediately', () => {
  const db = createDb(':memory:');
  const ownerTok = 'owner-secret-token-123456';
  db.registerOwner(ownerTok);

  const inv = db.createInvite('monitor-edit');
  const partner = db.acceptInvite(inv.code, 'Partner');

  assert.equal(db.verifyToken(partner.token).role, 'monitor-edit');

  // Downgrade to read-only
  assert.equal(db.setPartnerRole('monitor-view'), true);
  assert.equal(db.verifyToken(partner.token).role, 'monitor-view');

  // Revoke partner
  db.revokePartner();
  assert.equal(db.verifyToken(partner.token), null);
  // Owner still valid
  assert.equal(db.verifyToken(ownerTok).role, 'owner');
  db.close();
});

test('partner reconnects automatically after server DB wipe when owner re-uploads', () => {
  const db1 = createDb(':memory:');
  const ownerTok = 'owner-secret-token-123456';
  db1.registerOwner(ownerTok);
  const inv = db1.createInvite('monitor-edit');
  const partner = db1.acceptInvite(inv.code, 'Partner');

  // Owner pulls sync_records (including auth_partner)
  const ownerPull = db1.syncRecords(0, [], { isOwner: true });
  const partnerRec = ownerPull.records.find(r => r.kind === 'auth_partner');
  assert.ok(partnerRec, 'Owner receives auth_partner sync record');
  db1.close();

  // Simulate Render server DB wipe
  const db2 = createDb(':memory:');
  assert.equal(db2.hasOwner(), false);
  assert.equal(db2.verifyToken(partner.token), null);

  // Owner re-registers and re-uploads local store
  db2.registerOwner(ownerTok);
  db2.syncRecords(0, ownerPull.records, { isOwner: true });

  // Partner's existing token works again automatically
  const verified = db2.verifyToken(partner.token);
  assert.ok(verified);
  assert.equal(verified.role, 'monitor-edit');
  db2.close();
});

test('existing database with legacy audit_log table migrates cleanly', () => {
  const Database = require('better-sqlite3');
  const fs = require('node:fs');
  const path = '/tmp/legacy-audit-test.db';
  try { fs.unlinkSync(path); } catch {}
  const legacy = new Database(path);
  legacy.exec('CREATE TABLE audit_log(id INTEGER PRIMARY KEY, actor_role TEXT, action TEXT, detail TEXT, created_at INTEGER)');
  legacy.prepare('INSERT INTO audit_log(actor_role, action, detail, created_at) VALUES (?, ?, ?, ?)').run('owner', 'test', 'old', 1);
  legacy.close();

  const db = createDb(path);
  assert.equal(db.hasOwner(), false);
  const status = db.getPeopleStatus();
  assert.deepEqual(status, { partner: null, pendingInvite: null });
  db.close();
  try { fs.unlinkSync(path); } catch {}
});

async function withTestServer(setupSecret, fn) {
  const { createApp } = require('../server');
  const db = createDb(':memory:');
  const app = createApp(db, { setupSecret });
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn({ baseUrl, db });
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
}

test('setup secret: no owner and no SETUP_SECRET returns 428 and registers no owner', async () => {
  await withTestServer('', async ({ baseUrl, db }) => {
    const res = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-owner-token-0001',
        'X-Pocket-Role': 'owner',
      },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    assert.equal(res.status, 428);
    assert.deepEqual(await res.json(), { error: 'setup_required' });
    assert.equal(db.hasOwner(), false);
  });
});

test('setup secret: wrong X-Setup-Secret returns 428 and registers no owner', async () => {
  await withTestServer('test-setup-secret-alpha', async ({ baseUrl, db }) => {
    const res = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-owner-token-0002',
        'X-Pocket-Role': 'owner',
        'X-Setup-Secret': 'wrong-secret-value',
      },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    assert.equal(res.status, 428);
    assert.deepEqual(await res.json(), { error: 'setup_required' });
    assert.equal(db.hasOwner(), false);
  });
});

test('setup secret: correct X-Setup-Secret registers owner and blocks unknown tokens afterward', async () => {
  const secret = 'test-setup-secret-beta';
  await withTestServer(secret, async ({ baseUrl, db }) => {
    const okRes = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-owner-token-0003',
        'X-Pocket-Role': 'owner',
        'X-Setup-Secret': secret,
      },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(db.hasOwner(), true);

    // Unknown token with valid setup secret still gets 401 once owner exists
    const strangerRes = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer stranger-token-9999',
        'X-Pocket-Role': 'owner',
        'X-Setup-Secret': secret,
      },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    assert.equal(strangerRes.status, 401);
  });
});

test('setup secret: wiped DB followed by owner re-upload with secret restores partner connection', async () => {
  const secret = 'test-setup-secret-gamma';
  const ownerToken = 'test-owner-token-0004';
  let partnerToken;
  let ownerRecords;

  await withTestServer(secret, async ({ baseUrl }) => {
    const reg = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
        'X-Pocket-Role': 'owner',
        'X-Setup-Secret': secret,
      },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    assert.equal(reg.status, 200);

    const invRes = await fetch(`${baseUrl}/api/invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
        'X-Pocket-Role': 'owner',
      },
      body: JSON.stringify({ role: 'monitor-edit' }),
    });
    const inv = await invRes.json();

    const accRes = await fetch(`${baseUrl}/api/invites/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: inv.code, label: 'Partner' }),
    });
    const accepted = await accRes.json();
    partnerToken = accepted.token;

    const pullRes = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
        'X-Pocket-Role': 'owner',
      },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    ownerRecords = (await pullRes.json()).records;
  });

  // Fresh wiped DB with same setup secret
  await withTestServer(secret, async ({ baseUrl }) => {
    // Partner syncing before owner gets 503
    const beforeOwner = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${partnerToken}`,
        'X-Pocket-Role': 'monitor-edit',
      },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    assert.equal(beforeOwner.status, 503);

    // Owner re-uploads with setup secret
    const reupload = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
        'X-Pocket-Role': 'owner',
        'X-Setup-Secret': secret,
      },
      body: JSON.stringify({ since: 0, records: ownerRecords }),
    });
    assert.equal(reupload.status, 200);

    // Partner reconnects automatically without a new invite
    const afterOwner = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${partnerToken}`,
        'X-Pocket-Role': 'monitor-edit',
      },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    assert.equal(afterOwner.status, 200);
  });
});

test('setup key on join screen is rejected with clear message and changes nothing', async () => {
  const secret = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  await withTestServer(secret, async ({ baseUrl, db }) => {
    const res = await fetch(`${baseUrl}/api/invites/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: secret, label: 'Partner' }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "This is the owner key. Don't share it. Ask your partner for a short invite code.");
    assert.equal(db.hasOwner(), false);
    assert.deepEqual(db.getPeopleStatus(), { partner: null, pendingInvite: null });
  });
});

test('owner recovery reclaims ownership even if another device took the owner slot, preserving data', async () => {
  const secret = 'test-setup-secret-recover-64chars-000000000000000000000000000000';
  const wrongToken = 'wrong-device-token-1234567890';
  const realOwnerToken = 'real-owner-token-1234567890';

  await withTestServer(secret, async ({ baseUrl, db }) => {
    // Wrong device registers as owner first
    const wrongReg = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${wrongToken}`,
        'X-Pocket-Role': 'owner',
        'X-Setup-Secret': secret,
      },
      body: JSON.stringify({
        since: 0,
        records: [{ kind: 'tx', id: 'tx-keep-1', data: { type: 'expense', title: 'Tea', category: 'Food', amount: 2000, date: '2026-12-06' }, updatedAt: 1000 }],
      }),
    });
    assert.equal(wrongReg.status, 200);

    // Wrong key on recover fails with 403
    const badRecover = await fetch(`${baseUrl}/api/owner/recover`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${realOwnerToken}`,
        'X-Setup-Secret': 'wrong-key',
      },
      body: JSON.stringify({}),
    });
    assert.equal(badRecover.status, 403);

    // Real owner recovers with setup key
    const okRecover = await fetch(`${baseUrl}/api/owner/recover`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${realOwnerToken}`,
        'X-Setup-Secret': secret,
      },
      body: JSON.stringify({}),
    });
    assert.equal(okRecover.status, 200);

    // Wrong device is now locked out (401 revoked)
    const wrongSync = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${wrongToken}`,
        'X-Pocket-Role': 'owner',
      },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    assert.equal(wrongSync.status, 401);

    // Real owner can sync and still has the data, and can create an invite
    const ownerSync = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${realOwnerToken}`,
        'X-Pocket-Role': 'owner',
      },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    assert.equal(ownerSync.status, 200);
    const syncData = await ownerSync.json();
    assert.ok(syncData.records.some(r => r.id === 'tx-keep-1'), 'Data preserved after owner recovery');

    const invRes = await fetch(`${baseUrl}/api/invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${realOwnerToken}`,
        'X-Pocket-Role': 'owner',
      },
      body: JSON.stringify({ role: 'monitor-view' }),
    });
    assert.equal(invRes.status, 200);
    assert.ok((await invRes.json()).code);
  });
});

test('partner stays connected after 30 days idle and sees distinct revoked message only when revoked', async () => {
  const secret = 'test-setup-secret-idle-30d';
  const ownerToken = 'owner-token-idle-test-0001';
  await withTestServer(secret, async ({ baseUrl, db }) => {
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
        'X-Pocket-Role': 'owner',
        'X-Setup-Secret': secret,
      },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    const inv = await (await fetch(`${baseUrl}/api/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}`, 'X-Pocket-Role': 'owner' },
      body: JSON.stringify({ role: 'monitor-view' }),
    })).json();
    const acc = await (await fetch(`${baseUrl}/api/invites/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: inv.code, label: 'Partner' }),
    })).json();

    // Simulate 30 days idle
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    db.raw.prepare("UPDATE auth_tokens SET created_at = ?, last_seen = ? WHERE role != 'owner'").run(thirtyDaysAgo, thirtyDaysAgo);

    const stillOk = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${acc.token}`, 'X-Pocket-Role': 'monitor-view' },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    assert.equal(stillOk.status, 200);

    // Now owner revokes -> partner gets 401 with "The owner removed your access"
    await fetch(`${baseUrl}/api/people/partner`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${ownerToken}`, 'X-Pocket-Role': 'owner' },
    });
    const revokedRes = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${acc.token}`, 'X-Pocket-Role': 'monitor-view' },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    assert.equal(revokedRes.status, 401);
    const revokedBody = await revokedRes.json();
    assert.equal(revokedBody.revoked, true);
    assert.equal(revokedBody.error, 'The owner removed your access');
  });
});

test('invite code typed in lowercase with extra spaces is accepted', async () => {
  const secret = 'test-setup-secret-case-trim';
  const ownerToken = 'owner-token-case-trim-0001';
  await withTestServer(secret, async ({ baseUrl }) => {
    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
        'X-Pocket-Role': 'owner',
        'X-Setup-Secret': secret,
      },
      body: JSON.stringify({ since: 0, records: [] }),
    });
    const inv = await (await fetch(`${baseUrl}/api/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}`, 'X-Pocket-Role': 'owner' },
      body: JSON.stringify({ role: 'monitor-view' }),
    })).json();
    const paddedLower = `  ${inv.code.toLowerCase()}  `;
    const res = await fetch(`${baseUrl}/api/invites/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: paddedLower, label: 'Partner' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.token);
    assert.equal(body.role, 'monitor-view');
  });
});
