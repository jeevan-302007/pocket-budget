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

  // Reusing same code fails
  const replay = db.acceptInvite(inv.code);
  assert.ok(replay.error);
  db.close();
});

test('expired invite is rejected', () => {
  const db = createDb(':memory:');
  db.registerOwner('owner-secret-token-123456');
  const inv = db.createInvite('monitor-view');
  // Force expiry in the past
  db.raw.prepare('UPDATE invites SET expires_at = ?').run(Date.now() - 1000);
  const res = db.acceptInvite(inv.code);
  assert.equal(res.error, 'Invite code expired');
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
