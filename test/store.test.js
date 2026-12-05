const test = require('node:test');
const assert = require('node:assert/strict');
const { uuid, mergeRecords, createLocalStore } = require('../public/store');
const { createDb } = require('../db');

function memStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

test('uuid generates unique IDs', () => {
  const a = uuid();
  const b = uuid();
  assert.notEqual(a, b);
  assert.match(a, /^[0-9a-f-]{36}$/i);
});

test('local store writes locally, uses tombstones for deletes, and seeds offline', () => {
  const store = createLocalStore(memStorage());
  store.ensureSeeded();
  assert.ok(store.list('budget').length >= 7);

  const tx = store.upsert('tx', null, { type: 'expense', title: 'Tea', category: 'Food', amount: 2000, date: '2026-12-04' });
  assert.equal(tx.dirty, true);
  assert.equal(tx.deleted, false);
  assert.equal(store.list('tx').length, 1);

  assert.equal(store.remove('tx', tx.id), true);
  assert.equal(store.list('tx').length, 0);
  const withDeleted = store.list('tx', { includeDeleted: true });
  assert.equal(withDeleted.length, 1);
  assert.equal(withDeleted[0].deleted, true);
  assert.equal(withDeleted[0].dirty, true);
});

test('mergeRecords resolves offline conflicts deterministically', () => {
  const phoneA = [
    { kind: 'tx', id: 'id-1', data: { amount: 5000 }, updatedAt: 1000, deviceId: 'dev-a', deleted: false },
    { kind: 'tx', id: 'id-2', data: { amount: 2000 }, updatedAt: 2000, deviceId: 'dev-a', deleted: false },
  ];
  const phoneB = [
    { kind: 'tx', id: 'id-1', data: { amount: 7500 }, updatedAt: 1500, deviceId: 'dev-b', deleted: false },
    { kind: 'tx', id: 'id-2', data: { amount: 2000 }, updatedAt: 2000, deviceId: 'dev-b', deleted: true },
  ];

  const mergedAB = mergeRecords(phoneA, phoneB).records;
  const mergedBA = mergeRecords(phoneB, phoneA).records;

  // Newer timestamp wins for id-1
  assert.equal(mergedAB.find(r => r.id === 'id-1').data.amount, 7500);
  // Equal timestamp tie-breaks on deviceId ('dev-b' > 'dev-a'), so both phones converge identically
  assert.equal(mergedAB.find(r => r.id === 'id-2').deleted, true);
  assert.equal(mergedBA.find(r => r.id === 'id-2').deleted, true);
});

test('db.syncRecords signals serverEmpty and accepts full re-upload without duplicates', () => {
  const db = createDb(':memory:');
  const firstPoll = db.syncRecords(1000, []);
  assert.equal(firstPoll.serverEmpty, true);

  const reupload = db.syncRecords(0, [
    { kind: 'tx', id: 'u1', data: { type: 'expense', amount: 5000 }, updatedAt: 1000, deviceId: 'dev-a', deleted: false },
  ]);
  assert.equal(reupload.serverEmpty, false);
  assert.equal(reupload.records.length, 1);

  // Retry same record with same ID never duplicates
  const retry = db.syncRecords(0, [
    { kind: 'tx', id: 'u1', data: { type: 'expense', amount: 5000 }, updatedAt: 1000, deviceId: 'dev-a', deleted: false },
  ]);
  assert.equal(retry.records.length, 1);
  db.close();

  // Server wiped while client has since > 0 AND 1 dirty record still signals serverEmpty
  const wipedDb = createDb(':memory:');
  const dirtyAfterWipe = wipedDb.syncRecords(1000, [
    { kind: 'tx', id: 'u2', data: { type: 'expense', amount: 2500 }, updatedAt: 2000, deviceId: 'dev-a', deleted: false },
  ]);
  assert.equal(dirtyAfterWipe.serverEmpty, true);
  wipedDb.close();
});
