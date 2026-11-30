const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(process.env.DB_PATH || path.join(__dirname, 'budget.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS income(id INTEGER PRIMARY KEY, name TEXT NOT NULL, amount REAL NOT NULL, date TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, amount REAL NOT NULL, date TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS budgets(category TEXT PRIMARY KEY, planned REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS goals(id INTEGER PRIMARY KEY, name TEXT NOT NULL, emoji TEXT NOT NULL DEFAULT '🎯', target REAL NOT NULL, saved REAL NOT NULL DEFAULT 0);`);

if (!db.prepare('SELECT COUNT(*) c FROM budgets').get().c) {
  const ins = db.prepare('INSERT INTO budgets VALUES (?,?)');
  [['Rent',300],['Food',120],['Transport',40],['Books',30],['Phone',20],['Fun',40],['Other',20]].forEach(r => ins.run(...r));
  db.prepare('INSERT OR IGNORE INTO settings VALUES (?,?)').run('currency', '$');
  db.prepare('INSERT OR IGNORE INTO settings VALUES (?,?)').run('goal', '100');
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const amt = v => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : null; };
const txt = v => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : null);
const day = v => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const bad = (res, m) => res.status(400).json({ error: m });

app.get('/api/data', (req, res) => {
  const m = /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
  const settings = Object.fromEntries(db.prepare('SELECT * FROM settings').all().map(r => [r.key, r.value]));
  res.json({
    month: m,
    settings,
    goals: db.prepare('SELECT * FROM goals ORDER BY id').all(),
    recent: db.prepare("SELECT * FROM expenses WHERE date >= date('now','-8 days')").all(),
    budgets: db.prepare('SELECT * FROM budgets ORDER BY rowid').all(),
    income: db.prepare('SELECT * FROM income WHERE substr(date,1,7)=? ORDER BY date DESC, id DESC').all(m),
    expenses: db.prepare('SELECT * FROM expenses WHERE substr(date,1,7)=? ORDER BY date DESC, id DESC').all(m),
  });
});

app.post('/api/income', (req, res) => {
  const { name, amount, date } = req.body, a = amt(amount);
  if (!txt(name) || a === null || !day(date)) return bad(res, 'Invalid income');
  res.json({ id: db.prepare('INSERT INTO income(name,amount,date) VALUES (?,?,?)').run(txt(name), a, date).lastInsertRowid });
});
app.post('/api/expenses', (req, res) => {
  const { title, category, amount, date } = req.body, a = amt(amount);
  if (!txt(title) || !txt(category) || a === null || !day(date)) return bad(res, 'Invalid expense');
  res.json({ id: db.prepare('INSERT INTO expenses(title,category,amount,date) VALUES (?,?,?,?)').run(txt(title), txt(category), a, date).lastInsertRowid });
});
app.delete('/api/income/:id', (req, res) => { db.prepare('DELETE FROM income WHERE id=?').run(req.params.id); res.json({ ok: true }); });
app.delete('/api/expenses/:id', (req, res) => { db.prepare('DELETE FROM expenses WHERE id=?').run(req.params.id); res.json({ ok: true }); });

app.put('/api/budgets', (req, res) => {
  const { category, planned } = req.body, a = amt(planned);
  if (!txt(category) || a === null) return bad(res, 'Invalid budget');
  db.prepare('INSERT INTO budgets VALUES (?,?) ON CONFLICT(category) DO UPDATE SET planned=excluded.planned').run(txt(category), a);
  res.json({ ok: true });
});
app.put('/api/settings', (req, res) => {
  const set = db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  if (['$', '₹', '€', '£'].includes(req.body.currency)) set.run('currency', req.body.currency);
  if (amt(req.body.goal) !== null) set.run('goal', String(amt(req.body.goal)));
  res.json({ ok: true });
});

app.post('/api/goals', (req, res) => {
  const { name, emoji, target } = req.body, a = amt(target);
  if (!txt(name) || !a) return bad(res, 'Invalid goal');
  res.json({ id: db.prepare('INSERT INTO goals(name,emoji,target) VALUES (?,?,?)').run(txt(name), (emoji || '🎯').slice(0, 4), a).lastInsertRowid });
});
app.put('/api/goals/:id/add', (req, res) => {
  const a = amt(req.body.amount);
  if (a === null) return bad(res, 'Invalid amount');
  db.prepare('UPDATE goals SET saved=saved+? WHERE id=?').run(a, req.params.id);
  res.json({ ok: true });
});
app.delete('/api/goals/:id', (req, res) => { db.prepare('DELETE FROM goals WHERE id=?').run(req.params.id); res.json({ ok: true }); });

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Budget planner running at http://localhost:${PORT}`));
