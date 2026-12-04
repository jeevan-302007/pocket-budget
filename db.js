const Database = require('better-sqlite3');
const path = require('path');
const { DEFAULT_CURRENCY, toMinor } = require('./public/money');
const { pickWinner } = require('./public/store');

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
    syncRecords(since = 0, incoming = []) {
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
          }
          accepted.push(`${candidate.kind}:${candidate.id}`);
        }
      });

      applyTx();

      const serverEmpty = totalBefore === 0 && incoming.length === 0;
      const rows = db
        .prepare('SELECT kind, id, data, updated_at, device_id, deleted FROM sync_records WHERE server_updated_at > ?')
        .all(Number(since) || 0);

      const records = rows.map(row => ({
        kind: row.kind,
        id: row.id,
        data: JSON.parse(row.data),
        updatedAt: row.updated_at,
        deviceId: row.device_id,
        deleted: Boolean(row.deleted),
      }));

      return { serverTime: now, serverEmpty, accepted, records };
    },
    close() {
      db.close();
    },
  };
}

module.exports = { createDb };
