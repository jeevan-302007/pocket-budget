const express = require('express');
const path = require('path');
const { createDb } = require('./db');
const { CURRENCIES } = require('./public/money');

const db = createDb();

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const minor = v => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && Number.isSafeInteger(n) ? n : null;
};
const txt = v => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : null);
const day = v => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const bad = (res, m) => res.status(400).json({ error: m });

app.get('/api/data', (req, res) => {
  const m = /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
  res.json(db.getMonthData(m));
});

app.post('/api/income', (req, res) => {
  const { name, amount, date } = req.body;
  const a = minor(amount);
  if (!txt(name) || a === null || !day(date)) return bad(res, 'Invalid income');
  res.json({ id: db.addIncome(txt(name), a, date) });
});

app.post('/api/expenses', (req, res) => {
  const { title, category, amount, date } = req.body;
  const a = minor(amount);
  if (!txt(title) || !txt(category) || a === null || !day(date)) return bad(res, 'Invalid expense');
  res.json({ id: db.addExpense(txt(title), txt(category), a, date) });
});

app.delete('/api/income/:id', (req, res) => {
  db.deleteIncome(req.params.id);
  res.json({ ok: true });
});

app.delete('/api/expenses/:id', (req, res) => {
  db.deleteExpense(req.params.id);
  res.json({ ok: true });
});

app.put('/api/budgets', (req, res) => {
  const { category, planned } = req.body;
  const a = minor(planned);
  if (!txt(category) || a === null) return bad(res, 'Invalid budget');
  db.upsertBudget(txt(category), a);
  res.json({ ok: true });
});

app.put('/api/settings', (req, res) => {
  if (CURRENCIES.includes(req.body.currency)) db.setSetting('currency', req.body.currency);
  const g = minor(req.body.goal);
  if (g !== null) db.setSetting('goal', g);
  res.json({ ok: true });
});

app.post('/api/goals', (req, res) => {
  const { name, emoji, target } = req.body;
  const a = minor(target);
  if (!txt(name) || !a) return bad(res, 'Invalid goal');
  res.json({ id: db.addGoal(txt(name), (emoji || '🎯').slice(0, 4), a) });
});

app.put('/api/goals/:id/add', (req, res) => {
  const a = minor(req.body.amount);
  if (a === null) return bad(res, 'Invalid amount');
  db.addToGoal(req.params.id, a);
  res.json({ ok: true });
});

app.delete('/api/goals/:id', (req, res) => {
  db.deleteGoal(req.params.id);
  res.json({ ok: true });
});

app.post('/api/sync', (req, res) => {
  const { since, records } = req.body || {};
  if (records !== undefined && !Array.isArray(records)) return bad(res, 'Invalid sync payload');
  const result = db.syncRecords(Number(since) || 0, records || []);
  res.json(result);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Budget planner running at http://localhost:${PORT}`));
