const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULT_CURRENCY,
  toMinor,
  fromMinor,
  formatMoney,
  sumMinor,
  calcTotals,
} = require('../public/money');
const { createDb } = require('../db');

test('DEFAULT_CURRENCY is INR (₹)', () => {
  assert.equal(DEFAULT_CURRENCY, '₹');
});

test('toMinor converts decimals and avoids float drift', () => {
  assert.equal(toMinor(19.99), 1999);
  assert.equal(toMinor(0.1 + 0.2), 30);
  assert.equal(toMinor('1,250.50'), 125050);
  assert.equal(toMinor('12.345'), 1235);
  assert.equal(toMinor('12.995'), 1300);
  assert.equal(toMinor(0), 0);
  assert.equal(toMinor(0, { allowZero: false }), null);
  assert.equal(toMinor(-5), null);
  assert.equal(toMinor(-5, { allowNegative: true }), -500);
  assert.equal(toMinor('abc'), null);
  assert.equal(toMinor(NaN), null);
  assert.equal(toMinor(''), null);
});

test('fromMinor and formatMoney format minor units cleanly', () => {
  assert.equal(fromMinor(1999), 19.99);
  assert.equal(fromMinor(5000), 50);
  assert.equal(formatMoney(12500), '₹125');
  assert.equal(formatMoney(12550, '₹'), '₹125.50');
  assert.equal(formatMoney(-500, '₹'), '-₹5');
  assert.equal(formatMoney(1999, '$'), '$19.99');
});

test('sumMinor sums integer amounts', () => {
  assert.equal(sumMinor([{ amount: 150 }, { amount: 250 }]), 400);
  assert.equal(sumMinor([]), 0);
});

test('calcTotals handles expenses, income, transfers, and refunds', () => {
  const txs = [
    { type: 'income', amount: 100000 },   // +₹1,000 income
    { type: 'expense', amount: 35000 },   // +₹350 spent
    { type: 'expense', amount: 15000 },   // +₹150 spent
    { type: 'refund', amount: 5000 },     // -₹50 spent (not income)
    { type: 'transfer', amount: 20000 },  // neutral (neither income nor spent)
    { type: 'expense', amount: 99999, deleted: true }, // ignored
  ];

  const totals = calcTotals(txs);
  assert.equal(totals.income, 100000);
  assert.equal(totals.expenses, 50000);
  assert.equal(totals.refunds, 5000);
  assert.equal(totals.transfers, 20000);
  assert.equal(totals.spent, 45000);
  assert.equal(totals.netSaved, 55000);
});

test('db.js seeds fresh DB in INR minor units', () => {
  const db = createDb(':memory:');
  const data = db.getMonthData('2026-12');
  assert.equal(data.settings.currency, '₹');
  assert.equal(data.settings.money_unit, 'minor');
  assert.equal(data.settings.goal, '200000');
  assert.ok(data.budgets.length >= 7);
  assert.equal(data.budgets.find(b => b.category === 'Food').planned, 300000);
  db.close();
});

test('db.js safely migrates legacy float DB to minor units once', () => {
  const tmpFile = path.join(os.tmpdir(), `pocket-migrate-${Date.now()}.db`);
  try {
    const legacy = new Database(tmpFile);
    legacy.exec(`
      CREATE TABLE income(id INTEGER PRIMARY KEY, name TEXT NOT NULL, amount REAL NOT NULL, date TEXT NOT NULL);
      CREATE TABLE expenses(id INTEGER PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, amount REAL NOT NULL, date TEXT NOT NULL);
      CREATE TABLE budgets(category TEXT PRIMARY KEY, planned REAL NOT NULL DEFAULT 0);
      CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE goals(id INTEGER PRIMARY KEY, name TEXT NOT NULL, emoji TEXT NOT NULL DEFAULT '🎯', target REAL NOT NULL, saved REAL NOT NULL DEFAULT 0);
    `);
    legacy.prepare('INSERT INTO budgets VALUES (?, ?)').run('Food', 120.5);
    legacy.prepare('INSERT INTO income VALUES (1, ?, ?, ?)').run('Allowance', 500, '2026-12-01');
    legacy.prepare('INSERT INTO expenses VALUES (1, ?, ?, ?, ?)').run('Lunch', 'Food', 19.99, '2026-12-02');
    legacy.prepare('INSERT INTO goals VALUES (1, ?, ?, ?, ?)').run('Laptop', '💻', 1000, 250.25);
    legacy.prepare('INSERT INTO settings VALUES (?, ?)').run('currency', '$');
    legacy.prepare('INSERT INTO settings VALUES (?, ?)').run('goal', '100');
    legacy.close();

    // First open migrates
    const db1 = createDb(tmpFile);
    const d1 = db1.getMonthData('2026-12');
    assert.equal(d1.settings.currency, '$');
    assert.equal(d1.settings.money_unit, 'minor');
    assert.equal(d1.settings.goal, '10000');
    assert.equal(d1.budgets[0].planned, 12050);
    assert.equal(d1.income[0].amount, 50000);
    assert.equal(d1.expenses[0].amount, 1999);
    assert.equal(d1.goals[0].target, 100000);
    assert.equal(d1.goals[0].saved, 25025);
    db1.close();

    // Second open is idempotent (does not multiply by 100 again)
    const db2 = createDb(tmpFile);
    const d2 = db2.getMonthData('2026-12');
    assert.equal(d2.expenses[0].amount, 1999);
    assert.equal(d2.settings.goal, '10000');
    db2.close();
  } finally {
    for (const ext of ['', '-shm', '-wal']) {
      if (fs.existsSync(tmpFile + ext)) fs.unlinkSync(tmpFile + ext);
    }
  }
});
