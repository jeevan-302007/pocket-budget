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
