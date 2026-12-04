(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PocketMoney = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CURRENCIES = ['₹', '$', '€', '£'];
  const DEFAULT_CURRENCY = '₹';

  function parseDecimalToMinor(raw) {
    const s = raw.replace(/,/g, '').trim();
    if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
    const neg = s.startsWith('-');
    const unsigned = s.replace(/^[+-]/, '');
    const [wholeStr = '0', fracStr = ''] = unsigned.split('.');
    const padded = (fracStr + '000').slice(0, 3);
    let minor = Number(wholeStr) * 100 + Number(padded.slice(0, 2));
    if (Number(padded[2]) >= 5) minor += 1;
    if (!Number.isSafeInteger(minor)) return null;
    return neg ? -minor : minor;
  }

  /**
   * Convert a major-unit amount (e.g. 12.50 or "12.50") to integer minor units (paise/cents).
   */
  function toMinor(value, { allowNegative = false, allowZero = true } = {}) {
    if (value === null || value === undefined || value === '') return null;
    let minor = null;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return null;
      minor = parseDecimalToMinor(value.toFixed(6));
    } else if (typeof value === 'string') {
      minor = parseDecimalToMinor(value);
    }
    if (minor === null) return null;
    if (!allowNegative && minor < 0) return null;
    if (!allowZero && minor === 0) return null;
    return Object.is(minor, -0) ? 0 : minor;
  }

  /**
   * Convert integer minor units to major-unit number (for form inputs).
   */
  function fromMinor(minor) {
    const n = Math.round(Number(minor) || 0);
    return n / 100;
  }

  /**
   * Format integer minor units for display (e.g. 12500 -> "₹125", 12550 -> "₹125.50").
   */
  function formatMoney(minor, currency = DEFAULT_CURRENCY) {
    const n = Math.round(Number(minor) || 0);
    const cur = CURRENCIES.includes(currency) ? currency : DEFAULT_CURRENCY;
    const abs = Math.abs(n);
    const hasFraction = abs % 100 !== 0;
    const locale = cur === '₹' ? 'en-IN' : undefined;
    const formatted = (abs / 100).toLocaleString(locale, {
      minimumFractionDigits: hasFraction ? 2 : 0,
      maximumFractionDigits: hasFraction ? 2 : 0,
    });
    return (n < 0 ? '-' : '') + cur + formatted;
  }

  /**
   * Sum an array of integer minor amounts safely.
   */
  function sumMinor(items, key = 'amount') {
    let total = 0;
    for (const item of items || []) {
      const v = typeof item === 'number' ? item : item && item[key];
      if (Number.isFinite(Number(v))) total += Math.round(Number(v));
    }
    return total;
  }

  /**
   * Compute monthly totals in integer minor units.
   * - expense: increases spent
   * - refund: reduces spent (never counted as income)
   * - income: increases income
   * - transfer: neutral (never income or spent)
   */
  function calcTotals(transactions) {
    let income = 0;
    let expenses = 0;
    let refunds = 0;
    let transfers = 0;

    for (const tx of transactions || []) {
      if (!tx || tx.deleted) continue;
      const amt = Math.round(Number(tx.amount) || 0);
      const t = tx.type || 'expense';
      if (t === 'income') income += amt;
      else if (t === 'refund') refunds += amt;
      else if (t === 'transfer') transfers += amt;
      else expenses += amt;
    }

    const spent = expenses - refunds;
    const netSaved = income - spent;
    return { income, expenses, refunds, transfers, spent, netSaved };
  }

  return {
    CURRENCIES,
    DEFAULT_CURRENCY,
    toMinor,
    fromMinor,
    formatMoney,
    sumMinor,
    calcTotals,
  };
});
