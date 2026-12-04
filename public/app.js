const $ = id => document.getElementById(id), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ld = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const today = () => ld(new Date());
const EM = { rent: '🏠', hostel: '🏠', food: '🍜', transport: '🚌', book: '📚', phone: '📱', fun: '🎉', other: '✨', health: '💊', coffee: '☕', shop: '🛍️', gym: '💪' };
const COL = ['#0a84ff', '#bf5af2', '#ff375f', '#ff9f0a', '#30d158', '#64d2ff', '#ffd60a', '#ac8e68'];
const emoji = n => { n = n.toLowerCase(); for (const k in EM) if (n.includes(k)) return EM[k]; return '🏷️'; };
const { toMinor, fromMinor, formatMoney, sumMinor, DEFAULT_CURRENCY } = window.PocketMoney;
let month = today().slice(0, 7), D, type = 'expense', first = true;

async function api(url, method = 'GET', body) {
  try {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    if (!r.ok) throw new Error((await r.json()).error || 'Error');
    return r.json();
  } catch (e) { toast(e.message === 'Failed to fetch' ? 'Server not reachable' : e.message); throw e; }
}
function toast(m) { const t = $('toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2200); }
function boom() { for (let i = 0; i < 30; i++) { const s = document.createElement('span'); s.className = 'cf'; s.textContent = ['🎉', '✨', '💙', '🎊'][i % 4]; s.style.cssText = `left:${Math.random() * 100}vw;animation-delay:${Math.random() * .5}s;font-size:${16 + Math.random() * 18}px`; document.body.append(s); setTimeout(() => s.remove(), 3000); } }
function count(el, v, f) { const a = el._v || 0, t0 = performance.now(); el._v = v; (function s(t) { const p = Math.min(1, (t - t0) / 700), e = 1 - Math.pow(1 - p, 3); el.textContent = f(a + (v - a) * e); if (p < 1) requestAnimationFrame(s); })(t0); }
async function load() { D = await api('/api/data?month=' + month); render(); }
const sum = a => sumMinor(a);

function render() {
  const c = D.settings.currency || DEFAULT_CURRENCY, goal = Math.round(Number(D.settings.goal || 0));
  const m = n => formatMoney(n, c);
  const [y, mo] = month.split('-').map(Number), dim = new Date(y, mo, 0).getDate(), now = new Date();
  const cur = month === today().slice(0, 7), past = month < today().slice(0, 7);
  const el = cur ? now.getDate() : past ? dim : 0, dl = cur ? dim - el + 1 : 0;
  const inc = sum(D.income), spent = sum(D.expenses), left = inc - spent, planned = D.budgets.reduce((s, b) => s + Math.round(b.planned || 0), 0);
  const byCat = D.budgets.map(b => ({ n: b.category, p: Math.round(b.planned || 0), s: sum(D.expenses.filter(e => e.category === b.category)) }));

  $('month').textContent = new Date(y, mo - 1).toLocaleString(undefined, { month: 'long', year: 'numeric' });
  const h = now.getHours(); $('hi').textContent = (h < 5 ? 'Late night 🌙' : h < 12 ? 'Good morning ☀️' : h < 18 ? 'Good afternoon 👋' : 'Good evening 🌆');
  count($('left'), left, m); $('left').className = left < 0 ? 'neg' : '';
  const pct = inc ? spent / inc : spent ? 1 : 0, ring = $('ring');
  ring.style.strokeDashoffset = 527.8 * (1 - Math.min(1, pct)); ring.classList.toggle('over', spent > inc);
  $('inc').textContent = m(inc); $('spent').textContent = m(spent); $('saved').textContent = m(Math.max(0, left));
  $('perday').textContent = dl && left > 0 ? `${m(Math.floor(left / dl))} / day for ${dl} days` : cur ? 'Add income to see your daily limit' : '';
  const over = byCat.filter(x => x.p && x.s > x.p).map(x => x.n);
  $('insight').textContent = !inc && !spent ? '✨ Tap + to add your first entry' : over.length ? `⚠️ Over budget: ${over.join(', ')}` : left < goal ? `🎯 ${m(goal - Math.max(0, left))} to reach your savings goal` : '🎉 You\'re on track this month';

  // weekly bars
  const days = [...Array(7)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - 6 + i); return { k: ld(d), w: d.toLocaleString(undefined, { weekday: 'narrow' }) }; });
  const wv = days.map(d => sum((D.recent || []).filter(e => e.date === d.k))), wm = Math.max(1, ...wv);
  $('week').innerHTML = days.map((d, i) => `<div class="${i === 6 ? 't' : ''}"><i style="height:${Math.max(6, wv[i] / wm * 88)}px" title="${m(wv[i])}"></i>${d.w}</div>`).join('');

  // categories
  $('cats').innerHTML = byCat.map((x, i) => { const p = x.p ? x.s / x.p * 100 : x.s ? 100 : 0, col = COL[i % COL.length], rem = x.p - x.s;
    const hint = !x.p ? 'Set a budget' : rem >= 0 ? m(rem) + ' left' + (dl ? ' · ' + m(Math.floor(rem / dl)) + '/day' : '') : m(-rem) + ' over';
    return `<div class="card cat"><div class="ic" style="background:${col}22">${emoji(x.n)}</div><p>${esc(x.n)}</p><b>${m(x.s)}</b>
    <div class="track"><i style="width:${Math.min(100, p)}%;background:${p > 100 ? 'var(--red)' : col}"></i></div>
    <small class="muted ${rem < 0 && x.p ? 'neg' : ''}">${hint}</small>
    <div class="qrow"><input type="number" min="0" step="0.01" inputmode="decimal" value="${fromMinor(x.p)}" data-c="${esc(x.n)}" aria-label="Budget for ${esc(x.n)}"><button class="qa" data-q="${esc(x.n)}">+ Today</button></div></div>`; }).join('');

  // activity
  const items = [...D.expenses.map(x => ({ ...x, k: 'expenses', t: x.title })), ...D.income.map(x => ({ ...x, k: 'income', t: x.name, category: 'Income' }))].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  const row = x => `<div class="item"><div class="l"><div class="ic">${x.k === 'income' ? '💰' : emoji(x.category)}</div><div style="min-width:0"><p>${esc(x.t)}</p><small>${esc(x.category)}</small></div></div>
    <div class="r ${x.k === 'income' ? 'pos' : ''}">${x.k === 'income' ? '+' : '-'}${m(x.amount)}<button class="del" data-k="${x.k}" data-id="${x.id}" aria-label="Delete">✕</button></div></div>`;
  const label = d => d === today() ? 'Today' : d === ld(new Date(Date.now() - 864e5)) ? 'Yesterday' : new Date(d + 'T00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  $('recent').innerHTML = items.length ? items.slice(0, 4).map(row).join('') : '<p class="empty">Nothing yet. Tap + to add.</p>';
  const q = $('q').value.toLowerCase(), fl = items.filter(x => (x.t + x.category).toLowerCase().includes(q));
  let last = '', html = ''; fl.forEach(x => { if (x.date !== last) { html += `<div class="dh">${label(x.date)}</div>`; last = x.date; } html += row(x); });
  $('all').innerHTML = html || '<p class="empty">No matching entries.</p>';

  // goals
  $('goals').innerHTML = D.goals.length ? D.goals.map(g => { const p = Math.min(100, g.saved / g.target * 100);
    return `<div class="card goal"><div class="top"><span class="big">${esc(g.emoji)}</span><button class="del" data-k="goals" data-id="${g.id}" aria-label="Delete goal">✕</button></div>
    <div><b>${esc(g.name)}</b><p class="muted" style="margin:2px 0 0">${m(g.saved)} of ${m(g.target)} · ${Math.round(p)}%</p></div>
    <div class="track"><i style="width:${p}%"></i></div>
    <div class="btns">${[10, 50, 100].map(a => `<button data-g="${g.id}" data-a="${a * 100}" data-s="${g.saved}" data-t="${g.target}">+${c}${a}</button>`).join('')}</div></div>`; }).join('')
    : '<div class="card"><p class="empty">Dream big 🚀<br>Create a goal like a laptop, trip or emergency fund.</p></div>';

  // insights
  const avg = spent / Math.max(1, el), proj = cur ? avg * dim : spent, top = [...byCat].sort((a, b) => b.s - a.s)[0];
  const sd = new Set(D.expenses.map(e => e.date)).size, wd = [0, 0, 0, 0, 0, 0, 0];
  D.expenses.forEach(e => wd[new Date(e.date + 'T00:00').getDay()] += e.amount);
  const bs = planned ? Math.max(0, Math.min(100, 100 - Math.max(0, spent / planned - .7) * 166)) : 100, ss = goal ? Math.max(0, Math.min(100, left / goal * 100)) : 100;
  const sc = inc || spent ? Math.round(.6 * bs + .4 * ss) : null;
  $('score').dataset.v = sc ?? '–'; $('score').style.setProperty('--p', (sc || 0) + '%'); $('score').style.setProperty('--c', sc >= 80 ? '#30d158' : sc >= 55 ? '#0a84ff' : sc >= 35 ? '#ff9f0a' : '#ff3b30');
  $('scoreT').textContent = sc === null ? 'Budget health' : sc >= 80 ? 'Excellent 🌟' : sc >= 55 ? 'Doing well 👍' : sc >= 35 ? 'Watch your spending' : 'Needs some love 💙';
  $('scoreD').textContent = 'Based on your budgets and savings goal.';
  $('facts').innerHTML = [['Daily average', m(avg), '📆'], ['Projected month', m(proj), '🔮'], ['Top category', top && top.s ? `${emoji(top.n)} ${esc(top.n)}` : '–', '🏆'], ['No-spend days', Math.max(0, el - sd) + '', '🧘']]
    .map(f => `<div class="card f"><small>${f[2]} ${f[0]}</small><b>${f[1]}</b></div>`).join('');
  $('stack').innerHTML = spent ? byCat.map((x, i) => x.s ? `<i style="flex:${x.s};background:${COL[i % 8]}"></i>` : '').join('') : '<i style="flex:1;background:var(--line)"></i>';
  $('legend').innerHTML = byCat.filter(x => x.s).map(x => `<span style="--c:${COL[byCat.indexOf(x) % 8]}">${esc(x.n)} ${Math.round(x.s / spent * 100)}%</span>`).join('') || 'No spending yet.';
  const wx = Math.max(1, ...wd); $('wk').innerHTML = [1, 2, 3, 4, 5, 6, 0].map(i => `<div><i style="height:${Math.max(6, wd[i] / wx * 88)}px"></i>${'SMTWTFS'[i]}</div>`).join('');
  $('cur').value = c; if (document.activeElement !== $('goal')) $('goal').value = fromMinor(goal);
  $('fCat').innerHTML = D.budgets.map(b => `<option>${esc(b.category)}</option>`).join('');
  if (first) { first = false; ring.style.strokeDashoffset = 527.8; requestAnimationFrame(() => requestAnimationFrame(() => ring.style.strokeDashoffset = 527.8 * (1 - Math.min(1, pct)))); }
}

function shift(n) { const [y, m] = month.split('-').map(Number), d = new Date(y, m - 1 + n); month = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); load(); }
$('prev').onclick = () => shift(-1); $('next').onclick = () => shift(1);
$$('.tabs [data-v]').forEach(b => b.onclick = () => { $$('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + b.dataset.v)); $$('.tabs [data-v]').forEach(x => x.classList.toggle('on', x === b)); scrollTo({ top: 0, behavior: 'smooth' }); render(); });
$('q').oninput = render;

function setType(t) { type = t; $$('.seg button').forEach(b => b.classList.toggle('on', b.dataset.t === t)); $('fCat').hidden = t === 'income'; $('fName').placeholder = t === 'income' ? 'Source (e.g. Allowance)' : 'Description'; }
$$('.seg button').forEach(b => b.onclick = () => setType(b.dataset.t));
function openSheet(cat) { $('form').reset(); $('fDate').value = today(); setType('expense'); if (cat) { $('fCat').value = cat; $('fName').value = cat; } $('sheet').showModal(); setTimeout(() => $('fAmt').focus(), 120); }
$('add').onclick = () => openSheet();
document.addEventListener('click', e => { const q = e.target.closest('[data-q]'); if (q) openSheet(q.dataset.q); });
$('newGoal').onclick = () => { $('gForm').reset(); $('gSheet').showModal(); };
$$('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
$$('dialog').forEach(d => d.onclick = e => { if (e.target === d) d.close(); });
$('form').onsubmit = async e => {
  e.preventDefault();
  const amount = toMinor($('fAmt').value);
  if (amount === null) return toast('Enter a valid amount');
  const base = { amount, date: $('fDate').value };
  if (type === 'expense') await api('/api/expenses', 'POST', { ...base, title: $('fName').value, category: $('fCat').value });
  else await api('/api/income', 'POST', { ...base, name: $('fName').value });
  $('sheet').close(); month = base.date.slice(0, 7); await load(); toast(type === 'income' ? 'Income added 💰' : 'Expense added ✓');
};
$('gForm').onsubmit = async e => {
  e.preventDefault();
  const target = toMinor($('gTarget').value, { allowZero: false });
  if (target === null) return toast('Enter a valid target');
  await api('/api/goals', 'POST', { name: $('gName').value, emoji: $('gEmoji').value, target });
  $('gSheet').close(); await load(); toast('Goal created 🎯');
};
document.addEventListener('click', async e => {
  const d = e.target.closest('.del'); if (d) { await api(`/api/${d.dataset.k}/${d.dataset.id}`, 'DELETE'); return load(); }
  const g = e.target.closest('[data-g]'); if (g) { const a = +g.dataset.a; await api(`/api/goals/${g.dataset.g}/add`, 'PUT', { amount: a }); if (+g.dataset.s < +g.dataset.t && +g.dataset.s + a >= +g.dataset.t) { boom(); toast('Goal reached! 🎉'); } await load(); }
});
$('cats').addEventListener('change', async e => {
  if (e.target.dataset.c) {
    const planned = toMinor(e.target.value || '0');
    if (planned === null) return toast('Enter a valid budget');
    await api('/api/budgets', 'PUT', { category: e.target.dataset.c, planned });
    load();
  }
});
$('cur').onchange = async () => { await api('/api/settings', 'PUT', { currency: $('cur').value }); load(); };
$('goal').onchange = async () => {
  const goal = toMinor($('goal').value || '0');
  if (goal === null) return toast('Enter a valid goal');
  await api('/api/settings', 'PUT', { goal });
  load();
};
$('newCat').onkeydown = async e => { if (e.key === 'Enter' && $('newCat').value.trim()) { await api('/api/budgets', 'PUT', { category: $('newCat').value, planned: 0 }); $('newCat').value = ''; load(); toast('Category added'); } };
let theme = 'auto'; try { theme = localStorage.getItem('pocket-theme') || 'auto'; } catch (e) {}
const mq = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() { const d = theme === 'dark' || (theme === 'auto' && mq.matches); document.documentElement.dataset.theme = d ? 'dark' : 'light'; document.querySelector('meta[name=theme-color]').content = d ? '#000000' : '#f5f5f7'; $('theme').value = theme; }
mq.addEventListener('change', applyTheme);
$('theme').onchange = e => { theme = e.target.value; try { localStorage.setItem('pocket-theme', theme); } catch (x) {} applyTheme(); };
applyTheme();

load();

if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
