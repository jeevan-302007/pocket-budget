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
