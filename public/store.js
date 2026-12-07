(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PocketStore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORE_KEY = 'pocket-store-v1';
  const DEVICE_KEY = 'pocket-device-id';
  const IDB_NAME = 'pocket-idb-v1';
  const IDB_STORE = 'kv';

  function openIdb() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    return new Promise(resolve => {
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function idbSet(key, value) {
    const db = await openIdb();
    if (!db) return;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async function idbDel(key) {
    const db = await openIdb();
    if (!db) return;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async function idbGet(key) {
    const db = await openIdb();
    if (!db) return null;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function idbRestoreKeys(storage, keys) {
    if (!storage) return;
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(() => {});
    }
    for (const k of keys) {
      try {
        const lsVal = storage.getItem(k);
        if (lsVal !== null) {
          await idbSet(k, lsVal);
        } else {
          const idbVal = await idbGet(k);
          if (idbVal !== null && typeof idbVal === 'string') {
            storage.setItem(k, idbVal);
          }
        }
      } catch {}
    }
  }

  const DEFAULT_BUDGETS = [
    { category: 'Rent', planned: 500000 },
    { category: 'Food', planned: 300000 },
    { category: 'Transport', planned: 80000 },
    { category: 'Books', planned: 50000 },
    { category: 'Phone', planned: 30000 },
    { category: 'Fun', planned: 100000 },
    { category: 'Other', planned: 50000 },
  ];

  function uuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function getDeviceId(storage) {
    if (!storage) return 'device-' + uuid().slice(0, 8);
    try {
      let id = storage.getItem(DEVICE_KEY);
      if (!id) {
        id = uuid();
        storage.setItem(DEVICE_KEY, id);
        idbSet(DEVICE_KEY, id);
      }
      return id;
    } catch {
      return 'device-' + uuid().slice(0, 8);
    }
  }

  /**
   * Deterministic last-write-wins merge for two records with the same (kind, id).
   * Tie-breaks on deviceId so two offline phones converge to the exact same state.
   */
  function pickWinner(a, b) {
    if (!a) return b;
    if (!b) return a;
    const ta = Number(a.updatedAt) || 0;
    const tb = Number(b.updatedAt) || 0;
    if (tb > ta) return b;
    if (ta > tb) return a;
    const da = String(a.deviceId || '');
    const db = String(b.deviceId || '');
    return db > da ? b : a;
  }

  /**
   * Merge incoming remote records into local records array.
   * Returns { records, changed }.
   */
  function mergeRecords(localRecords, remoteRecords) {
    const map = new Map();
    for (const r of localRecords || []) {
      if (r && r.kind && r.id) map.set(`${r.kind}:${r.id}`, { ...r });
    }
    let changed = false;
    for (const r of remoteRecords || []) {
      if (!r || !r.kind || !r.id) continue;
      const key = `${r.kind}:${r.id}`;
      const existing = map.get(key);
      const winner = pickWinner(existing, r);
      if (!existing || winner !== existing) {
        map.set(key, { ...winner, dirty: false });
        changed = true;
      } else if (existing.dirty && Number(existing.updatedAt) === Number(r.updatedAt)) {
        map.set(key, { ...existing, dirty: false });
      }
    }
    return { records: [...map.values()], changed };
  }

  function createLocalStore(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
    const deviceId = getDeviceId(storage);

    function loadState() {
      if (!storage) return { records: [], lastSyncAt: 0 };
      try {
        const raw = storage.getItem(STORE_KEY);
        if (!raw) return { records: [], lastSyncAt: 0 };
        const parsed = JSON.parse(raw);
        return {
          records: Array.isArray(parsed.records) ? parsed.records : [],
          lastSyncAt: Number(parsed.lastSyncAt) || 0,
        };
      } catch {
        return { records: [], lastSyncAt: 0 };
      }
    }

    function saveState(state) {
      if (!storage) return;
      const raw = JSON.stringify(state);
      storage.setItem(STORE_KEY, raw);
      idbSet(STORE_KEY, raw);
    }

    function ensureSeeded() {
      const state = loadState();
      const hasBudgets = state.records.some(r => r.kind === 'budget' && !r.deleted);
      if (state.records.length === 0 || !hasBudgets) {
        const now = Date.now();
        if (!hasBudgets) {
          for (const b of DEFAULT_BUDGETS) {
            state.records.push({
              kind: 'budget',
              id: 'budget-' + b.category.toLowerCase(),
              data: { category: b.category, planned: b.planned, favs: [] },
              updatedAt: now,
              deviceId,
              deleted: false,
              dirty: true,
            });
          }
        }
        const hasSettings = state.records.some(r => r.kind === 'setting' && r.id === 'app' && !r.deleted);
        if (!hasSettings) {
          state.records.push({
            kind: 'setting',
            id: 'app',
            data: { currency: '₹', goal: 200000, lastCategory: 'Food' },
            updatedAt: now,
            deviceId,
            deleted: false,
            dirty: true,
          });
        }
        saveState(state);
      }
      return state;
    }

    function list(kind, { includeDeleted = false } = {}) {
      const state = loadState();
      return state.records.filter(r => (!kind || r.kind === kind) && (includeDeleted || !r.deleted));
    }

    function upsert(kind, id, data) {
      const state = loadState();
      const recId = id || uuid();
      const now = Date.now();
      const idx = state.records.findIndex(r => r.kind === kind && r.id === recId);
      const rec = {
        kind,
        id: recId,
        data,
        updatedAt: now,
        deviceId,
        deleted: false,
        dirty: true,
      };
      if (idx >= 0) state.records[idx] = rec;
      else state.records.push(rec);
      saveState(state);
      return rec;
    }

    function remove(kind, id) {
      const state = loadState();
      const idx = state.records.findIndex(r => r.kind === kind && r.id === id);
      if (idx < 0) return false;
      state.records[idx] = {
        ...state.records[idx],
        updatedAt: Date.now(),
        deviceId,
        deleted: true,
        dirty: true,
      };
      saveState(state);
      return true;
    }

    function hardRemove(kind, id) {
      const state = loadState();
      const before = state.records.length;
      state.records = state.records.filter(r => !(r.kind === kind && r.id === id));
      if (state.records.length !== before) saveState(state);
    }

    function getDirty() {
      return loadState().records.filter(r => r.dirty);
    }

    function getAll() {
      return loadState().records;
    }

    function applySyncResult(remoteRecords, syncedIds = [], serverTime = Date.now()) {
      const state = loadState();
      const syncedSet = new Set(syncedIds);
      for (const r of state.records) {
        if (syncedSet.has(`${r.kind}:${r.id}`)) r.dirty = false;
      }
      const { records } = mergeRecords(state.records, remoteRecords);
      saveState({ records, lastSyncAt: serverTime });
      return records;
    }

    function importLegacyServerData(data) {
      if (!data) return;
      const state = loadState();
      if (state.records.length > 0) return;
      const now = Date.now();
      const recs = [];
      for (const b of data.budgets || []) {
        recs.push({
          kind: 'budget',
          id: 'budget-' + String(b.category).toLowerCase(),
          data: { category: b.category, planned: Math.round(Number(b.planned) || 0), favs: [] },
          updatedAt: now,
          deviceId,
          deleted: false,
          dirty: true,
        });
      }
      for (const e of data.expenses || []) {
        recs.push({
          kind: 'tx',
          id: uuid(),
          data: { type: 'expense', title: e.title, category: e.category, amount: Math.round(Number(e.amount) || 0), date: e.date },
          updatedAt: now,
          deviceId,
          deleted: false,
          dirty: true,
        });
      }
      for (const i of data.income || []) {
        recs.push({
          kind: 'tx',
          id: uuid(),
          data: { type: 'income', title: i.name, category: 'Income', amount: Math.round(Number(i.amount) || 0), date: i.date },
          updatedAt: now,
          deviceId,
          deleted: false,
          dirty: true,
        });
      }
      for (const g of data.goals || []) {
        recs.push({
          kind: 'goal',
          id: uuid(),
          data: { name: g.name, emoji: g.emoji || '🎯', target: Math.round(Number(g.target) || 0), saved: Math.round(Number(g.saved) || 0) },
          updatedAt: now,
          deviceId,
          deleted: false,
          dirty: true,
        });
      }
      const s = data.settings || {};
      recs.push({
        kind: 'setting',
        id: 'app',
        data: { currency: s.currency || '₹', goal: Math.round(Number(s.goal) || 0), lastCategory: 'Food' },
        updatedAt: now,
        deviceId,
        deleted: false,
        dirty: true,
      });
      saveState({ records: recs, lastSyncAt: 0 });
    }

    return {
      deviceId,
      loadState,
      ensureSeeded,
      list,
      upsert,
      remove,
      hardRemove,
      getDirty,
      getAll,
      applySyncResult,
      importLegacyServerData,
    };
  }

  return {
    STORE_KEY,
    DEVICE_KEY,
    DEFAULT_BUDGETS,
    uuid,
    pickWinner,
    mergeRecords,
    createLocalStore,
    idbSet,
    idbDel,
    idbGet,
    idbRestoreKeys,
  };
});
