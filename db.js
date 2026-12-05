const Database = require('better-sqlite3');
const path = require('path');
const crypto = require('node:crypto');
const { DEFAULT_CURRENCY, toMinor } = require('./public/money');
const { pickWinner } = require('./public/store');

function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

function randomToken() {
  return crypto.randomBytes(32).toString('hex');
}

function randomInviteCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const bytes = crypto.randomBytes(8);
  for (let i = 0; i < 8; i++) out += chars[bytes[i] % chars.length];
  return out.slice(0, 4) + '-' + out.slice(4);
}

function createDb(dbPath = process.env.DB_PATH || path.join(__dirname, 'budget.db')) {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS income(id INTEGER PRIMARY KEY, name TEXT NOT NULL, amount INTEGER NOT NULL, date TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, amount INTEGER NOT NULL, date TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS budgets(category TEXT PRIMARY KEY, planned INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS goals(id INTEGER PRIMARY KEY, name TEXT NOT NULL, emoji TEXT NOT NULL DEFAULT '🎯', target INTEGER NOT NULL, saved INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS sync_records(
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      device_id TEXT NOT NULL DEFAULT '',
      deleted INTEGER NOT NULL DEFAULT 0,
      server_updated_at INTEGER NOT NULL,
      PRIMARY KEY (kind, id)
    );
    CREATE TABLE IF NOT EXISTS auth_tokens(
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      last_seen INTEGER NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS invites(
      code_hash TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS audit_log(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
  `);

  const migrate = db.transaction(() => {
    const unitRow = db.prepare("SELECT value FROM settings WHERE key = 'money_unit'").get();
    if (unitRow && unitRow.value === 'minor') return;

    const hasAnyData =
      db.prepare('SELECT COUNT(*) c FROM budgets').get().c > 0 ||
      db.prepare('SELECT COUNT(*) c FROM income').get().c > 0 ||
      db.prepare('SELECT COUNT(*) c FROM expenses').get().c > 0 ||
      db.prepare('SELECT COUNT(*) c FROM goals').get().c > 0;

    if (!hasAnyData) {
      const ins = db.prepare('INSERT INTO budgets(category, planned) VALUES (?, ?)');
      [
        ['Rent', 500000],
        ['Food', 300000],
        ['Transport', 80000],
        ['Books', 50000],
        ['Phone', 30000],
        ['Fun', 100000],
        ['Other', 50000],
      ].forEach(r => ins.run(...r));
      db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)').run('currency', DEFAULT_CURRENCY);
      db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)').run('goal', '200000');
    } else {
      db.exec(`
        UPDATE income SET amount = CAST(ROUND(amount * 100) AS INTEGER);
        UPDATE expenses SET amount = CAST(ROUND(amount * 100) AS INTEGER);
        UPDATE budgets SET planned = CAST(ROUND(planned * 100) AS INTEGER);
        UPDATE goals SET target = CAST(ROUND(target * 100) AS INTEGER), saved = CAST(ROUND(saved * 100) AS INTEGER);
      `);
      const goalRow = db.prepare("SELECT value FROM settings WHERE key = 'goal'").get();
      if (goalRow) {
        const minorGoal = toMinor(goalRow.value);
        db.prepare("UPDATE settings SET value = ? WHERE key = 'goal'").run(String(minorGoal !== null ? minorGoal : 0));
      }
      db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)').run('currency', DEFAULT_CURRENCY);
    }

    db.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run('money_unit', 'minor');
  });

  migrate();

  return {
    raw: db,
    getMonthData(month) {
      const settings = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map(r => [r.key, r.value]));
      return {
        month,
        settings,
        goals: db.prepare('SELECT * FROM goals ORDER BY id').all(),
        recent: db.prepare("SELECT * FROM expenses WHERE date >= date('now','-8 days')").all(),
        budgets: db.prepare('SELECT * FROM budgets ORDER BY rowid').all(),
        income: db.prepare('SELECT * FROM income WHERE substr(date,1,7)=? ORDER BY date DESC, id DESC').all(month),
        expenses: db.prepare('SELECT * FROM expenses WHERE substr(date,1,7)=? ORDER BY date DESC, id DESC').all(month),
      };
    },
    addIncome(name, amountMinor, date) {
      return db.prepare('INSERT INTO income(name, amount, date) VALUES (?, ?, ?)').run(name, amountMinor, date).lastInsertRowid;
    },
    addExpense(title, category, amountMinor, date) {
      return db.prepare('INSERT INTO expenses(title, category, amount, date) VALUES (?, ?, ?, ?)').run(title, category, amountMinor, date).lastInsertRowid;
    },
    deleteIncome(id) {
      db.prepare('DELETE FROM income WHERE id = ?').run(id);
    },
    deleteExpense(id) {
      db.prepare('DELETE FROM expenses WHERE id = ?').run(id);
    },
    upsertBudget(category, plannedMinor) {
      db.prepare('INSERT INTO budgets(category, planned) VALUES (?, ?) ON CONFLICT(category) DO UPDATE SET planned = excluded.planned').run(category, plannedMinor);
    },
    setSetting(key, value) {
      db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
    },
    addGoal(name, emoji, targetMinor) {
      return db.prepare('INSERT INTO goals(name, emoji, target) VALUES (?, ?, ?)').run(name, emoji, targetMinor).lastInsertRowid;
    },
    addToGoal(id, amountMinor) {
      db.prepare('UPDATE goals SET saved = saved + ? WHERE id = ?').run(amountMinor, id);
    },
    deleteGoal(id) {
      db.prepare('DELETE FROM goals WHERE id = ?').run(id);
    },
    syncRecords(since = 0, incoming = [], { isOwner = true } = {}) {
      const now = Date.now();
      const totalBefore = db.prepare('SELECT COUNT(*) c FROM sync_records').get().c;
      const selectOne = db.prepare('SELECT kind, id, data, updated_at, device_id, deleted FROM sync_records WHERE kind = ? AND id = ?');
      const upsertSync = db.prepare(`
        INSERT INTO sync_records(kind, id, data, updated_at, device_id, deleted, server_updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(kind, id) DO UPDATE SET
          data = excluded.data,
          updated_at = excluded.updated_at,
          device_id = excluded.device_id,
          deleted = excluded.deleted,
          server_updated_at = excluded.server_updated_at
      `);

      const accepted = [];
      const applyTx = db.transaction(() => {
        for (const r of incoming) {
          if (!r || typeof r.kind !== 'string' || typeof r.id !== 'string') continue;
          if (r.kind === 'auth_partner' && !isOwner) continue;
          const row = selectOne.get(r.kind, r.id);
          const existing = row
            ? {
                kind: row.kind,
                id: row.id,
                data: JSON.parse(row.data),
                updatedAt: row.updated_at,
                deviceId: row.device_id,
                deleted: Boolean(row.deleted),
              }
            : null;
          const candidate = {
            kind: r.kind.slice(0, 24),
            id: r.id.slice(0, 80),
            data: r.data && typeof r.data === 'object' ? r.data : {},
            updatedAt: Number(r.updatedAt) || now,
            deviceId: String(r.deviceId || '').slice(0, 80),
            deleted: Boolean(r.deleted),
          };
          const winner = pickWinner(existing, candidate);
          if (!existing || winner === candidate) {
            upsertSync.run(
              candidate.kind,
              candidate.id,
              JSON.stringify(candidate.data),
              candidate.updatedAt,
              candidate.deviceId,
              candidate.deleted ? 1 : 0,
              now
            );
            if (isOwner && candidate.kind === 'auth_partner' && candidate.id === 'current' && candidate.data.tokenHash) {
              const d = candidate.data;
              const role = d.role === 'monitor-edit' ? 'monitor-edit' : 'monitor-view';
              const revoked = d.revoked ? 1 : 0;
              db.prepare(`
                INSERT INTO auth_tokens(id, token_hash, role, label, created_at, last_seen, revoked)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(token_hash) DO UPDATE SET role = excluded.role, revoked = excluded.revoked
              `).run('partner-' + (d.createdAt || now), String(d.tokenHash), role, String(d.label || 'Partner').slice(0, 40), Number(d.createdAt) || now, now, revoked);
            }
          }
          accepted.push(`${candidate.kind}:${candidate.id}`);
        }
      });

      applyTx();

      const sinceTs = Number(since) || 0;
      const serverEmpty = totalBefore === 0 && (sinceTs > 0 || incoming.length === 0);
      const rows = db
        .prepare('SELECT kind, id, data, updated_at, device_id, deleted FROM sync_records WHERE server_updated_at > ?')
        .all(sinceTs > 0 ? sinceTs - 1 : 0);

      const records = rows
        .filter(row => isOwner || row.kind !== 'auth_partner')
        .map(row => ({
          kind: row.kind,
          id: row.id,
          data: JSON.parse(row.data),
          updatedAt: row.updated_at,
          deviceId: row.device_id,
          deleted: Boolean(row.deleted),
        }));

      return { serverTime: now, serverEmpty, accepted, records };
    },
    hasOwner() {
      return db.prepare("SELECT COUNT(*) c FROM auth_tokens WHERE role = 'owner' AND revoked = 0").get().c > 0;
    },
    registerOwner(rawToken) {
      if (!rawToken || typeof rawToken !== 'string' || rawToken.length < 16) return false;
      if (this.hasOwner()) return false;
      const now = Date.now();
      db.prepare('INSERT INTO auth_tokens(id, token_hash, role, label, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)')
        .run('owner', hashToken(rawToken), 'owner', 'Owner', now, now);
      db.prepare('INSERT INTO audit_log(actor_role, action, detail, created_at) VALUES (?, ?, ?, ?)')
        .run('owner', 'owner_registered', 'Owner device connected', now);
      return true;
    },
    verifyToken(rawToken) {
      if (!rawToken) return null;
      const row = db.prepare('SELECT id, role, label, created_at, last_seen, revoked FROM auth_tokens WHERE token_hash = ?').get(hashToken(rawToken));
      if (!row || row.revoked) return null;
      db.prepare('UPDATE auth_tokens SET last_seen = ? WHERE id = ?').run(Date.now(), row.id);
      return { id: row.id, role: row.role, label: row.label, lastSeen: row.last_seen };
    },
    createInvite(role) {
      if (!['monitor-view', 'monitor-edit'].includes(role)) return null;
      const now = Date.now();
      const expiresAt = now + 24 * 60 * 60 * 1000;
      const code = randomInviteCode();
      // Invalidate previous unused invites so there is only one active invite at a time
      db.prepare('DELETE FROM invites WHERE used_at IS NULL').run();
      db.prepare('INSERT INTO invites(code_hash, role, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(hashToken(code), role, now, expiresAt);
      db.prepare('INSERT INTO audit_log(actor_role, action, detail, created_at) VALUES (?, ?, ?, ?)')
        .run('owner', 'invite_created', `Role: ${role}`, now);
      return { code, role, expiresAt };
    },
    acceptInvite(rawCode, label = 'Partner') {
      const normalized = String(rawCode || '').trim().toUpperCase();
      if (!normalized) return { error: 'Invalid code' };
      const now = Date.now();
      const inv = db.prepare('SELECT code_hash, role, expires_at, used_at FROM invites WHERE code_hash = ?').get(hashToken(normalized));
      if (!inv) return { error: 'Invalid invite code' };
      if (inv.used_at) return { error: 'Invite code already used' };
      if (inv.expires_at < now) return { error: 'Invite code expired' };

      const partnerToken = randomToken();
      const tokenHash = hashToken(partnerToken);
      const cleanLabel = String(label || 'Partner').slice(0, 40);
      const tx = db.transaction(() => {
        db.prepare('UPDATE invites SET used_at = ? WHERE code_hash = ?').run(now, inv.code_hash);
        // Revoke any previous partner token so there is at most one active monitor
        db.prepare("UPDATE auth_tokens SET revoked = 1 WHERE role != 'owner'").run();
        db.prepare('INSERT INTO auth_tokens(id, token_hash, role, label, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)')
          .run('partner-' + now, tokenHash, inv.role, cleanLabel, now, now);
        db.prepare(`
          INSERT INTO sync_records(kind, id, data, updated_at, device_id, deleted, server_updated_at)
          VALUES ('auth_partner', 'current', ?, ?, 'server', 0, ?)
          ON CONFLICT(kind, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, device_id = excluded.device_id, deleted = 0, server_updated_at = excluded.server_updated_at
        `).run(JSON.stringify({ tokenHash, role: inv.role, label: cleanLabel, createdAt: now, revoked: false }), now, now);
        db.prepare('INSERT INTO audit_log(actor_role, action, detail, created_at) VALUES (?, ?, ?, ?)')
          .run(inv.role, 'invite_accepted', `Partner joined as ${inv.role}`, now);
      });
      tx();
      return { token: partnerToken, role: inv.role };
    },
    getPeopleStatus() {
      const partner = db.prepare("SELECT id, role, label, created_at, last_seen FROM auth_tokens WHERE role != 'owner' AND revoked = 0 ORDER BY created_at DESC LIMIT 1").get();
      const pending = db.prepare('SELECT role, created_at, expires_at FROM invites WHERE used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1').get(Date.now());
      const audit = db.prepare('SELECT actor_role, action, detail, created_at FROM audit_log ORDER BY id DESC LIMIT 20').all();
      return { partner: partner || null, pendingInvite: pending || null, audit };
    },
    setPartnerRole(role) {
      if (!['monitor-view', 'monitor-edit'].includes(role)) return false;
      const now = Date.now();
      const active = db.prepare("SELECT token_hash, label, created_at FROM auth_tokens WHERE role != 'owner' AND revoked = 0 ORDER BY created_at DESC LIMIT 1").get();
      const res = db.prepare("UPDATE auth_tokens SET role = ? WHERE role != 'owner' AND revoked = 0").run(role);
      if (res.changes > 0) {
        if (active) {
          db.prepare(`
            INSERT INTO sync_records(kind, id, data, updated_at, device_id, deleted, server_updated_at)
            VALUES ('auth_partner', 'current', ?, ?, 'server', 0, ?)
            ON CONFLICT(kind, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, device_id = excluded.device_id, deleted = 0, server_updated_at = excluded.server_updated_at
          `).run(JSON.stringify({ tokenHash: active.token_hash, role, label: active.label, createdAt: active.created_at, revoked: false }), now, now);
        }
        db.prepare('INSERT INTO audit_log(actor_role, action, detail, created_at) VALUES (?, ?, ?, ?)')
          .run('owner', 'role_changed', `Partner role set to ${role}`, now);
      }
      return res.changes > 0;
    },
    revokePartner() {
      const now = Date.now();
      const active = db.prepare("SELECT token_hash, role, label, created_at FROM auth_tokens WHERE role != 'owner' AND revoked = 0 ORDER BY created_at DESC LIMIT 1").get();
      const res = db.prepare("UPDATE auth_tokens SET revoked = 1 WHERE role != 'owner' AND revoked = 0").run();
      db.prepare('DELETE FROM invites WHERE used_at IS NULL').run();
      if (res.changes > 0) {
        if (active) {
          db.prepare(`
            INSERT INTO sync_records(kind, id, data, updated_at, device_id, deleted, server_updated_at)
            VALUES ('auth_partner', 'current', ?, ?, 'server', 0, ?)
            ON CONFLICT(kind, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, device_id = excluded.device_id, deleted = 0, server_updated_at = excluded.server_updated_at
          `).run(JSON.stringify({ tokenHash: active.token_hash, role: active.role, label: active.label, createdAt: active.created_at, revoked: true }), now, now);
        }
        db.prepare('INSERT INTO audit_log(actor_role, action, detail, created_at) VALUES (?, ?, ?, ?)')
          .run('owner', 'partner_revoked', 'Partner access revoked', now);
      }
      return true;
    },
    logAudit(actorRole, action, detail = '') {
      db.prepare('INSERT INTO audit_log(actor_role, action, detail, created_at) VALUES (?, ?, ?, ?)')
        .run(actorRole, action, String(detail).slice(0, 120), Date.now());
    },
    close() {
      db.close();
    },
  };
}

module.exports = { createDb };
