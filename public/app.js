const $ = id => document.getElementById(id), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ld = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const today = () => ld(new Date());
const EM = { rent: '🏠', hostel: '🏠', food: '🍜', transport: '🚌', book: '📚', phone: '📱', fun: '🎉', other: '✨', health: '💊', coffee: '☕', shop: '🛍️', gym: '💪' };
const COL = ['#0a84ff', '#bf5af2', '#ff375f', '#ff9f0a', '#30d158', '#64d2ff', '#ffd60a', '#ac8e68'];
const emoji = n => { n = n.toLowerCase(); for (const k in EM) if (n.includes(k)) return EM[k]; return '🏷️'; };

const { toMinor, fromMinor, formatMoney, sumMinor, calcTotals, DEFAULT_CURRENCY } = window.PocketMoney;
const store = window.PocketStore.createLocalStore();

const AUTH_KEY = 'pocket-auth-v1';
function getAuth() {
  try {
    const raw = localStorage.getItem(AUTH_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  const bytes = new Uint8Array(24);
  (crypto.getRandomValues ? crypto.getRandomValues(bytes) : bytes.fill(7));
  const token = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  const auth = { token, role: 'owner' };
  try { localStorage.setItem(AUTH_KEY, JSON.stringify(auth)); } catch {}
  return auth;
}
function setAuth(auth) {
  try { localStorage.setItem(AUTH_KEY, JSON.stringify(auth)); } catch {}
}
const isReadOnly = () => getAuth().role === 'monitor-view';

let month = today().slice(0, 7), type = 'expense', first = true, syncing = false, activeInvite = null, peopleState = null;

function setSyncStatus(text, offline = false) {
  const el = $('syncStatus');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('off', offline);
}

function toast(m, undoFn) {
  const t = $('toast');
  t.innerHTML = `<span>${esc(m)}</span>` + (undoFn ? `<button type="button" id="toastUndo">Undo</button>` : '');
  t.classList.add('show');
  if (undoFn) {
    const btn = $('toastUndo');
    if (btn) btn.onclick = () => { clearTimeout(toast.t); t.classList.remove('show'); undoFn(); };
  }
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), undoFn ? 5000 : 2200);
}

function boom() {
  for (let i = 0; i < 30; i++) {
    const s = document.createElement('span');
    s.className = 'cf';
    s.textContent = ['🎉', '✨', '💙', '🎊'][i % 4];
    s.style.cssText = `left:${Math.random() * 100}vw;animation-delay:${Math.random() * .5}s;font-size:${16 + Math.random() * 18}px`;
    document.body.append(s);
    setTimeout(() => s.remove(), 3000);
  }
}

function count(el, v, f) {
  const a = el._v || 0, t0 = performance.now();
  el._v = v;
  (function s(t) {
    const p = Math.min(1, (t - t0) / 700), e = 1 - Math.pow(1 - p, 3);
    el.textContent = f(a + (v - a) * e);
    if (p < 1) requestAnimationFrame(s);
  })(t0);
}

function getAppSettings() {
  const rec = store.list('setting').find(r => r.id === 'app');
  return rec ? rec.data : { currency: DEFAULT_CURRENCY, goal: 200000, lastCategory: 'Food' };
}

function updateAppSettings(patch) {
  const cur = getAppSettings();
  store.upsert('setting', 'app', { ...cur, ...patch });
}

function getMonthViewData() {
  store.ensureSeeded();
  const settings = getAppSettings();
  const budgets = store.list('budget').map(r => ({ id: r.id, ...r.data }));
  const allTx = store.list('tx').map(r => ({ id: r.id, updatedAt: r.updatedAt, ...r.data }));
  const monthTx = allTx
    .filter(t => String(t.date || '').startsWith(month))
    .sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt);

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 8);
  const cutoffStr = ld(cutoff);
  const recent = allTx.filter(t => t.type !== 'income' && t.type !== 'transfer' && t.date >= cutoffStr);
  const goals = store.list('goal').map(r => ({ id: r.id, ...r.data }));

  return { settings, budgets, monthTx, allTx, recent, goals };
}

function getCategoryChips(budget, allTx, currency) {
  const defaults = [1000, 5000, 10000]; // +10, +50, +100 in minor units
  const favs = Array.isArray(budget.favs) ? budget.favs : [];
  // Learn most frequent recent amounts for this category
  const freq = new Map();
  for (const t of allTx) {
    if (t.type === 'expense' && t.category === budget.category && t.amount > 0) {
      freq.set(t.amount, (freq.get(t.amount) || 0) + 1);
    }
  }
  const learned = [...freq.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]).slice(0, 2);
  const combined = [...new Set([...defaults, ...favs, ...learned])].slice(0, 4);
  return combined.map(amt => ({ amt, label: '+' + formatMoney(amt, currency) }));
}

function timeAgo(ts) {
  if (!ts) return 'Never';
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 30) return 'Just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(ts).toLocaleDateString();
}

function renderPeople() {
  const auth = getAuth();
  const card = $('peopleCard');
  const badge = $('roleBadge');
  const auditCard = $('auditCard');
  if (!card) return;

  if (auth.role !== 'owner') {
    badge.textContent = auth.role === 'monitor-view' ? 'Partner · View only' : 'Partner · Can edit';
    auditCard.hidden = true;
    card.innerHTML = `<div class="people-box">
      <p style="margin:0">Connected privately as <b>${auth.role === 'monitor-view' ? 'Monitor (View only)' : 'Monitor (Can edit)'}</b>.</p>
      <p class="muted" style="margin:0;font-size:.85rem">Updates arrive automatically every ~20 seconds when online.</p>
      <button type="button" class="btn-danger" id="leavePartner">Disconnect from partner</button>
    </div>`;
    return;
  }

  badge.textContent = 'Owner';
  const p = peopleState?.partner;
  const inv = activeInvite;
  const inviteUrl = inv ? `${location.origin}/?invite=${inv.code}` : '';
  const qrSvg = inv && window.PocketQR ? window.PocketQR.toSvg(inviteUrl, 168) : '';

  card.innerHTML = `<div class="people-box">
    ${p ? `<div class="row" style="padding:4px 0">
        <div><b>Partner connected</b><br><small class="muted">Last seen: ${esc(timeAgo(p.last_seen))}</small></div>
        <select id="partnerRole" style="width:auto">
          <option value="monitor-view" ${p.role === 'monitor-view' ? 'selected' : ''}>View only</option>
          <option value="monitor-edit" ${p.role === 'monitor-edit' ? 'selected' : ''}>Can edit</option>
        </select>
      </div>
      <button type="button" class="btn-danger" id="revokePartner">Revoke partner access</button>`
      : `<p class="muted" style="margin:0;font-size:.9rem">No partner connected yet. Invite your partner with a private single-use code or QR.</p>`}
    <div class="row" style="padding:6px 0 0;border-top:1px solid var(--line)">
      <span>Invite permission</span>
      <select id="invRole" style="width:auto"><option value="monitor-view">View only</option><option value="monitor-edit">Can edit</option></select>
    </div>
    <button type="button" class="primary" id="mkInvite">${inv ? 'Regenerate invite' : 'Create invite code & QR'}</button>
    ${inv ? `<div class="code-pill">${esc(inv.code)}</div>
      ${qrSvg}
      <p class="muted" style="margin:0;font-size:.8rem;text-align:center">Single-use · expires in 24 hours (${inv.role === 'monitor-edit' ? 'Can edit' : 'View only'})</p>
      <div class="btn-row">
        <button type="button" class="btn-sec" id="copyCode" data-v="${esc(inv.code)}">Copy code</button>
        <button type="button" class="btn-sec" id="copyLink" data-v="${esc(inviteUrl)}">Copy link</button>
      </div>` : ''}
    <button type="button" class="plain" id="openJoin" style="font-size:.85rem">Are you the partner? Join with a code</button>
  </div>`;

  if (peopleState?.audit?.length) {
    auditCard.hidden = false;
    $('auditList').innerHTML = peopleState.audit.slice(0, 8).map(a =>
      `<div class="audit-item"><span><b>${esc(a.actor_role)}</b> · ${esc(a.detail || a.action)}</span><span class="muted">${esc(timeAgo(a.created_at))}</span></div>`
    ).join('');
  } else {
    auditCard.hidden = true;
  }
}

function render() {
  const ro = isReadOnly();
  $('add').style.display = ro ? 'none' : '';
  $('cur').disabled = ro;
  $('goal').disabled = ro;
  $('newCat').disabled = ro;
  $('newGoal').hidden = ro;
  let roBanner = $('roBanner');
  if (ro && !roBanner) {
    roBanner = document.createElement('div');
    roBanner.id = 'roBanner';
    roBanner.className = 'ro-banner';
    roBanner.textContent = '👀 View-only mode · synced with your partner';
    $('v-home').prepend(roBanner);
  } else if (!ro && roBanner) {
    roBanner.remove();
  }
  const D = getMonthViewData();
  const c = D.settings.currency || DEFAULT_CURRENCY;
  const goal = Math.round(Number(D.settings.goal || 0));
  const m = n => formatMoney(n, c);
  const [y, mo] = month.split('-').map(Number), dim = new Date(y, mo, 0).getDate(), now = new Date();
  const cur = month === today().slice(0, 7), past = month < today().slice(0, 7);
  const el = cur ? now.getDate() : past ? dim : 0, dl = cur ? dim - el + 1 : 0;

  const totals = calcTotals(D.monthTx);
  const inc = totals.income, spent = totals.spent, left = totals.netSaved;
  const planned = D.budgets.reduce((s, b) => s + Math.round(b.planned || 0), 0);

  const byCat = D.budgets.map(b => {
    const catSpent = D.monthTx
      .filter(t => t.category === b.category && (t.type === 'expense' || t.type === 'refund'))
      .reduce((s, t) => s + (t.type === 'refund' ? -t.amount : t.amount), 0);
    return { id: b.id, n: b.category, p: Math.round(b.planned || 0), s: catSpent, raw: b };
  });

  $('month').textContent = new Date(y, mo - 1).toLocaleString(undefined, { month: 'long', year: 'numeric' });
  const h = now.getHours();
  $('hi').textContent = h < 5 ? 'Late night 🌙' : h < 12 ? 'Good morning ☀️' : h < 18 ? 'Good afternoon 👋' : 'Good evening 🌆';
  count($('left'), left, m);
  $('left').className = left < 0 ? 'neg' : '';
  const pct = inc ? spent / inc : spent ? 1 : 0, ring = $('ring');
  ring.style.strokeDashoffset = 527.8 * (1 - Math.min(1, Math.max(0, pct)));
  ring.classList.toggle('over', spent > inc);
  $('inc').textContent = m(inc);
  $('spent').textContent = m(spent);
  $('saved').textContent = m(Math.max(0, left));
  $('perday').textContent = dl && left > 0 ? `${m(Math.floor(left / dl))} / day for ${dl} days` : cur ? 'Add income to see your daily limit' : '';

  const over = byCat.filter(x => x.p && x.s > x.p).map(x => x.n);
  $('insight').textContent = !inc && !spent ? '✨ Tap + to add your first entry' : over.length ? `⚠️ Over budget: ${over.join(', ')}` : left < goal ? `🎯 ${m(goal - Math.max(0, left))} to reach your savings goal` : '🎉 You\'re on track this month';

  // weekly bars
  const days = [...Array(7)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - 6 + i); return { k: ld(d), w: d.toLocaleString(undefined, { weekday: 'narrow' }) }; });
  const wv = days.map(d => D.recent.filter(e => e.date === d.k).reduce((s, e) => s + (e.type === 'refund' ? -e.amount : e.amount), 0));
  const wm = Math.max(1, ...wv);
  $('week').innerHTML = days.map((d, i) => `<div class="${i === 6 ? 't' : ''}"><i style="height:${Math.max(6, Math.max(0, wv[i]) / wm * 88)}px" title="${m(wv[i])}"></i>${d.w}</div>`).join('');

  // categories with one-tap chips + custom
  $('cats').innerHTML = byCat.map((x, i) => {
    const p = x.p ? x.s / x.p * 100 : x.s ? 100 : 0, col = COL[i % COL.length], rem = x.p - x.s;
    const hint = !x.p ? 'Set a budget' : rem >= 0 ? m(rem) + ' left' + (dl ? ' · ' + m(Math.floor(rem / dl)) + '/day' : '') : m(-rem) + ' over';
    const chips = getCategoryChips(x.raw, D.allTx, c);
    return `<div class="card cat"><div class="ic" style="background:${col}22">${emoji(x.n)}</div><p>${esc(x.n)}</p><b>${m(x.s)}</b>
    <div class="track"><i style="width:${Math.min(100, Math.max(0, p))}%;background:${p > 100 ? 'var(--red)' : col}"></i></div>
    <small class="muted ${rem < 0 && x.p ? 'neg' : ''}">${hint}</small>
    ${ro ? '' : `<div class="qa-chips">${chips.map(ch => `<button type="button" class="qa-chip" data-qa-cat="${esc(x.n)}" data-qa-amt="${ch.amt}">${esc(ch.label)}</button>`).join('')}<button type="button" class="qa-chip custom" data-q="${esc(x.n)}">Custom</button></div>
    <div class="qrow"><input type="number" min="0" step="0.01" inputmode="decimal" value="${fromMinor(x.p)}" data-c="${esc(x.n)}" aria-label="Budget for ${esc(x.n)}"></div>`}</div>`;
  }).join('');

  // activity
  const row = x => `<div class="item"><div class="l"><div class="ic">${x.type === 'income' ? '💰' : emoji(x.category || 'Other')}</div><div style="min-width:0"><p>${esc(x.title || x.category)}</p><small>${esc(x.category || 'Income')}</small></div></div>
    <div class="r ${x.type === 'income' || x.type === 'refund' ? 'pos' : ''}">${x.type === 'income' || x.type === 'refund' ? '+' : '-'}${m(x.amount)}${ro ? '' : `<button class="del" data-k="tx" data-id="${esc(x.id)}" aria-label="Delete">✕</button>`}</div></div>`;
  const label = d => d === today() ? 'Today' : d === ld(new Date(Date.now() - 864e5)) ? 'Yesterday' : new Date(d + 'T00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  $('recent').innerHTML = D.monthTx.length ? D.monthTx.slice(0, 4).map(row).join('') : '<p class="empty">Nothing yet. Tap + to add.</p>';

  const q = $('q').value.toLowerCase(), fl = D.monthTx.filter(x => ((x.title || '') + (x.category || '')).toLowerCase().includes(q));
  let last = '', html = '';
  fl.forEach(x => { if (x.date !== last) { html += `<div class="dh">${label(x.date)}</div>`; last = x.date; } html += row(x); });
  $('all').innerHTML = html || '<p class="empty">No matching entries.</p>';

  // goals
  $('goals').innerHTML = D.goals.length ? D.goals.map(g => {
    const p = Math.min(100, g.saved / g.target * 100);
    return `<div class="card goal"><div class="top"><span class="big">${esc(g.emoji)}</span>${ro ? '' : `<button class="del" data-k="goal" data-id="${esc(g.id)}" aria-label="Delete goal">✕</button>`}</div>
    <div><b>${esc(g.name)}</b><p class="muted" style="margin:2px 0 0">${m(g.saved)} of ${m(g.target)} · ${Math.round(p)}%</p></div>
    <div class="track"><i style="width:${p}%"></i></div>
    ${ro ? '' : `<div class="btns">${[10, 50, 100].map(a => `<button data-g="${esc(g.id)}" data-a="${a * 100}" data-s="${g.saved}" data-t="${g.target}">+${c}${a}</button>`).join('')}</div>`}</div>`;
  }).join('') : '<div class="card"><p class="empty">Dream big 🚀<br>Create a goal like a laptop, trip or emergency fund.</p></div>';

  // insights
  const expTx = D.monthTx.filter(t => t.type === 'expense');
  const avg = Math.max(0, spent) / Math.max(1, el), proj = cur ? avg * dim : Math.max(0, spent);
  const top = [...byCat].sort((a, b) => b.s - a.s)[0];
  const sd = new Set(expTx.map(e => e.date)).size, wd = [0, 0, 0, 0, 0, 0, 0];
  expTx.forEach(e => wd[new Date(e.date + 'T00:00').getDay()] += e.amount);
  const bs = planned ? Math.max(0, Math.min(100, 100 - Math.max(0, spent / planned - .7) * 166)) : 100;
  const ss = goal ? Math.max(0, Math.min(100, left / goal * 100)) : 100;
  const sc = inc || spent ? Math.round(.6 * bs + .4 * ss) : null;
  $('score').dataset.v = sc ?? '–';
  $('score').style.setProperty('--p', (sc || 0) + '%');
  $('score').style.setProperty('--c', sc >= 80 ? '#30d158' : sc >= 55 ? '#0a84ff' : sc >= 35 ? '#ff9f0a' : '#ff3b30');
  $('scoreT').textContent = sc === null ? 'Budget health' : sc >= 80 ? 'Excellent 🌟' : sc >= 55 ? 'Doing well 👍' : sc >= 35 ? 'Watch your spending' : 'Needs some love 💙';
  $('scoreD').textContent = 'Based on your budgets and savings goal.';
  $('facts').innerHTML = [['Daily average', m(avg), '📆'], ['Projected month', m(proj), '🔮'], ['Top category', top && top.s ? `${emoji(top.n)} ${esc(top.n)}` : '–', '🏆'], ['No-spend days', Math.max(0, el - sd) + '', '🧘']]
    .map(f => `<div class="card f"><small>${f[2]} ${f[0]}</small><b>${f[1]}</b></div>`).join('');
  const totalPos = byCat.reduce((s, x) => s + Math.max(0, x.s), 0);
  $('stack').innerHTML = totalPos ? byCat.map((x, i) => x.s > 0 ? `<i style="flex:${x.s};background:${COL[i % 8]}"></i>` : '').join('') : '<i style="flex:1;background:var(--line)"></i>';
  $('legend').innerHTML = totalPos ? byCat.filter(x => x.s > 0).map(x => `<span style="--c:${COL[byCat.indexOf(x) % 8]}">${esc(x.n)} ${Math.round(x.s / totalPos * 100)}%</span>`).join('') : 'No spending yet.';
  const wx = Math.max(1, ...wd);
  $('wk').innerHTML = [1, 2, 3, 4, 5, 6, 0].map(i => `<div><i style="height:${Math.max(6, wd[i] / wx * 88)}px"></i>${'SMTWTFS'[i]}</div>`).join('');

  $('cur').value = c;
  if (document.activeElement !== $('goal')) $('goal').value = fromMinor(goal);
  $('fCat').innerHTML = D.budgets.map(b => `<option>${esc(b.category)}</option>`).join('');
  renderPeople();
  if (first) {
    first = false;
    ring.style.strokeDashoffset = 527.8;
    requestAnimationFrame(() => requestAnimationFrame(() => ring.style.strokeDashoffset = 527.8 * (1 - Math.min(1, Math.max(0, pct)))));
  }
}

function authHeaders() {
  const auth = getAuth();
  return {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + auth.token,
    'X-Pocket-Role': auth.role,
  };
}

async function refreshPeople() {
  const auth = getAuth();
  if (auth.role !== 'owner' || !navigator.onLine) return;
  try {
    const r = await fetch('/api/people', { headers: authHeaders() });
    if (r.ok) {
      peopleState = await r.json();
      if (peopleState.pendingInvite && activeInvite && activeInvite.expiresAt !== peopleState.pendingInvite.expires_at) {
        activeInvite = null;
      }
      renderPeople();
    }
  } catch {}
}

async function syncNow() {
  if (!navigator.onLine) {
    setSyncStatus('Offline · saved on phone', true);
    return;
  }
  if (syncing) return;
  syncing = true;
  setSyncStatus('Syncing…');
  try {
    const auth = getAuth();
    const state = store.loadState();
    const dirty = auth.role === 'monitor-view' ? [] : store.getDirty();
    const res = await fetch('/api/sync', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ since: state.lastSyncAt, records: dirty }),
    });
    if (res.status === 401) {
      setSyncStatus('Access revoked', true);
      toast('Partner access was revoked by the owner');
      return;
    }
    if (!res.ok) throw new Error('Sync failed');
    const data = await res.json();
    if (data.role && data.role !== auth.role) {
      setAuth({ ...auth, role: data.role });
    }
    if (data.serverEmpty && auth.role === 'owner' && store.getAll().length > 0) {
      // Server DB was reset (e.g. Render free disk restart) -> re-upload full local copy
      const fullRes = await fetch('/api/sync', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ since: 0, records: store.getAll() }),
      });
      if (fullRes.ok) {
        const fullData = await fullRes.json();
        store.applySyncResult(fullData.records, fullData.accepted, fullData.serverTime);
      }
    } else {
      store.applySyncResult(data.records, data.accepted, data.serverTime);
    }
    setSyncStatus('Synced');
    render();
    refreshPeople();
  } catch {
    setSyncStatus('Offline · saved on phone', true);
  } finally {
    syncing = false;
  }
}

async function acceptInviteCode(code) {
  const r = await fetch('/api/invites/accept', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: String(code || '').trim().toUpperCase(), label: 'Partner' }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || 'Could not join');
  setAuth({ token: data.token, role: data.role });
  // Clear default local seed so partner pulls owner's exact data cleanly
  localStorage.removeItem(window.PocketStore.STORE_KEY);
  await syncNow();
  toast('Connected to partner\'s budget! 💚');
}

async function bootstrap() {
  const params = new URLSearchParams(location.search);
  const invCode = params.get('invite');
  if (invCode) {
    history.replaceState({}, '', location.pathname);
    try {
      await acceptInviteCode(invCode);
    } catch (err) {
      toast(err.message);
    }
  }
  if (store.getAll().length === 0 && navigator.onLine && getAuth().role === 'owner') {
    try {
      const r = await fetch('/api/data?month=' + month, { headers: authHeaders() });
      if (r.ok) {
        const legacy = await r.json();
        if ((legacy.expenses && legacy.expenses.length) || (legacy.income && legacy.income.length) || (legacy.goals && legacy.goals.length)) {
          store.importLegacyServerData(legacy);
        }
      }
    } catch {}
  }
  store.ensureSeeded();
  render();
  syncNow();
}

function shift(n) {
  const [y, m] = month.split('-').map(Number), d = new Date(y, m - 1 + n);
  month = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  render();
}
$('prev').onclick = () => shift(-1);
$('next').onclick = () => shift(1);

$$('.tabs [data-v]').forEach(b => b.onclick = () => {
  $$('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + b.dataset.v));
  $$('.tabs [data-v]').forEach(x => x.classList.toggle('on', x === b));
  scrollTo({ top: 0, behavior: 'smooth' });
  render();
});
$('q').oninput = render;

function setType(t) {
  type = t;
  $$('.seg button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  $('fCat').hidden = t === 'income';
  $('fName').placeholder = t === 'income' ? 'Source (optional)' : 'Note (optional)';
}
$$('.seg button').forEach(b => b.onclick = () => setType(b.dataset.t));

function openSheet(cat) {
  $('form').reset();
  $('fDate').value = today();
  setType('expense');
  const preferredCat = cat || getAppSettings().lastCategory;
  if (preferredCat && [...$('fCat').options].some(o => o.value === preferredCat)) {
    $('fCat').value = preferredCat;
  }
  $('sheet').showModal();
  setTimeout(() => $('fAmt').focus(), 80);
}
$('add').onclick = () => openSheet();
$('newGoal').onclick = () => { $('gForm').reset(); $('gSheet').showModal(); };
$$('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
$$('dialog').forEach(d => d.onclick = e => { if (e.target === d) d.close(); });

$('form').onsubmit = e => {
  e.preventDefault();
  const amount = toMinor($('fAmt').value, { allowZero: false });
  if (amount === null) return toast('Enter a valid amount');
  const date = $('fDate').value || today();
  const category = type === 'income' ? 'Income' : $('fCat').value;
  const title = $('fName').value.trim() || (type === 'income' ? 'Income' : category);
  store.upsert('tx', null, { type, title, category, amount, date });
  if (type === 'expense') updateAppSettings({ lastCategory: category });
  $('sheet').close();
  month = date.slice(0, 7);
  render();
  syncNow();
  toast(type === 'income' ? 'Income added 💰' : 'Expense added ✓');
};

$('gForm').onsubmit = e => {
  e.preventDefault();
  const target = toMinor($('gTarget').value, { allowZero: false });
  if (target === null) return toast('Enter a valid target');
  store.upsert('goal', null, {
    name: $('gName').value.trim(),
    emoji: ($('gEmoji').value || '🎯').slice(0, 4),
    target,
    saved: 0,
  });
  $('gSheet').close();
  render();
  syncNow();
  toast('Goal created 🎯');
};

document.addEventListener('click', e => {
  // One-tap quick-add chip on category card
  const qa = e.target.closest('[data-qa-cat]');
  if (qa) {
    const category = qa.dataset.qaCat;
    const amount = Number(qa.dataset.qaAmt);
    const date = today();
    const rec = store.upsert('tx', null, { type: 'expense', title: category, category, amount, date });
    updateAppSettings({ lastCategory: category });
    month = date.slice(0, 7);
    render();
    syncNow();
    const c = getAppSettings().currency || DEFAULT_CURRENCY;
    toast(`Added ${formatMoney(amount, c)} to ${category}`, () => {
      store.remove('tx', rec.id);
      render();
      syncNow();
      toast('Undone');
    });
    return;
  }

  // Custom chip opens keypad for that category
  const q = e.target.closest('[data-q]');
  if (q) {
    openSheet(q.dataset.q);
    return;
  }

  // Delete entry or goal (tombstone)
  const d = e.target.closest('.del');
  if (d) {
    store.remove(d.dataset.k, d.dataset.id);
    render();
    syncNow();
    return;
  }

  // Quick deposit to goal
  const g = e.target.closest('[data-g]');
  if (g) {
    const a = Number(g.dataset.a);
    const goalRec = store.list('goal').find(r => r.id === g.dataset.g);
    if (goalRec) {
      const nextSaved = goalRec.data.saved + a;
      store.upsert('goal', goalRec.id, { ...goalRec.data, saved: nextSaved });
      if (goalRec.data.saved < goalRec.data.target && nextSaved >= goalRec.data.target) {
        boom();
        toast('Goal reached! 🎉');
      }
      render();
      syncNow();
    }
  }
});

$('cats').addEventListener('change', e => {
  if (e.target.dataset.c) {
    const planned = toMinor(e.target.value || '0');
    if (planned === null) return toast('Enter a valid budget');
    const existing = store.list('budget').find(b => b.data.category === e.target.dataset.c);
    const id = existing ? existing.id : 'budget-' + e.target.dataset.c.toLowerCase();
    store.upsert('budget', id, { ...(existing ? existing.data : {}), category: e.target.dataset.c, planned });
    render();
    syncNow();
  }
});

$('cur').onchange = () => { updateAppSettings({ currency: $('cur').value }); render(); syncNow(); };
$('goal').onchange = () => {
  const goal = toMinor($('goal').value || '0');
  if (goal === null) return toast('Enter a valid goal');
  updateAppSettings({ goal });
  render();
  syncNow();
};

$('newCat').onkeydown = e => {
  if (e.key === 'Enter' && $('newCat').value.trim()) {
    const name = $('newCat').value.trim().slice(0, 30);
    store.upsert('budget', 'budget-' + name.toLowerCase().replace(/\s+/g, '-'), { category: name, planned: 0, favs: [] });
    $('newCat').value = '';
    render();
    syncNow();
    toast('Category added');
  }
};

let theme = 'auto';
try { theme = localStorage.getItem('pocket-theme') || 'auto'; } catch {}
const mq = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const d = theme === 'dark' || (theme === 'auto' && mq.matches);
  document.documentElement.dataset.theme = d ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]').content = d ? '#000000' : '#f5f5f7';
  $('theme').value = theme;
}
mq.addEventListener('change', applyTheme);
$('theme').onchange = e => {
  theme = e.target.value;
  try { localStorage.setItem('pocket-theme', theme); } catch {}
  applyTheme();
};
applyTheme();

addEventListener('online', syncNow);
addEventListener('offline', () => setSyncStatus('Offline · saved on phone', true));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
addEventListener('focus', syncNow);
setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 20000);

$('joinForm').onsubmit = async e => {
  e.preventDefault();
  try {
    await acceptInviteCode($('joinCode').value);
    $('joinSheet').close();
  } catch (err) {
    toast(err.message);
  }
};

$('peopleCard').addEventListener('click', async e => {
  const id = e.target.id;
  if (id === 'mkInvite') {
    const role = $('invRole')?.value || 'monitor-view';
    const r = await fetch('/api/invites', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ role }) });
    const data = await r.json();
    if (!r.ok) return toast(data.error || 'Could not create invite');
    activeInvite = data;
    renderPeople();
    refreshPeople();
  } else if (id === 'copyCode' || id === 'copyLink') {
    const v = e.target.dataset.v;
    if (navigator.clipboard) navigator.clipboard.writeText(v).then(() => toast('Copied!'));
  } else if (id === 'revokePartner') {
    await fetch('/api/people/partner', { method: 'DELETE', headers: authHeaders() });
    activeInvite = null;
    toast('Partner access revoked');
    refreshPeople();
  } else if (id === 'openJoin') {
    $('joinForm').reset();
    $('joinSheet').showModal();
  } else if (id === 'leavePartner') {
    localStorage.removeItem(AUTH_KEY);
    localStorage.removeItem(window.PocketStore.STORE_KEY);
    location.reload();
  }
});

$('peopleCard').addEventListener('change', async e => {
  if (e.target.id === 'partnerRole') {
    const r = await fetch('/api/people/role', { method: 'PUT', headers: authHeaders(), body: JSON.stringify({ role: e.target.value }) });
    if (r.ok) { toast('Partner role updated'); refreshPeople(); }
  }
});

bootstrap();

if ('serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
