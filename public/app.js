const $ = id => document.getElementById(id), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ld = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const today = () => ld(new Date());
const EM = { rent: '🏠', hostel: '🏠', food: '🍜', transport: '🚌', book: '📚', phone: '📱', fun: '🎉', other: '✨', health: '💊', coffee: '☕', shop: '🛍️', gym: '💪' };
const CAT_EMOJIS = ['🍔', '🛒', '☕', '🚌', '🏠', '📚', '📱', '🎉', '💊', '🛍️', '💪', '✈️', '🎁', '🐾', '💡', '🏷️'];
const COL = ['#0a84ff', '#bf5af2', '#ff375f', '#ff9f0a', '#30d158', '#64d2ff', '#ffd60a', '#ac8e68'];
const emoji = n => { n = String(n || '').toLowerCase(); for (const k in EM) if (n.includes(k)) return EM[k]; return '🏷️'; };
const isIosBrowserTab = () => /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.navigator.standalone && !(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);

const { toMinor, fromMinor, formatMoney, sumMinor, calcTotals, DEFAULT_CURRENCY } = window.PocketMoney;
const store = window.PocketStore.createLocalStore();

const AUTH_KEY = 'pocket-auth-v1';
const SETUP_KEY = 'pocket-setup-v1';
function getSetupSecret() {
  try { return localStorage.getItem(SETUP_KEY) || ''; } catch { return ''; }
}
function setSetupSecret(v) {
  try {
    if (v) {
      localStorage.setItem(SETUP_KEY, v);
      window.PocketStore.idbSet(SETUP_KEY, v);
    } else {
      localStorage.removeItem(SETUP_KEY);
      window.PocketStore.idbDel(SETUP_KEY);
    }
  } catch {}
}
function getAuth() {
  try {
    const raw = localStorage.getItem(AUTH_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  const bytes = new Uint8Array(24);
  (crypto.getRandomValues ? crypto.getRandomValues(bytes) : bytes.fill(7));
  const token = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  const auth = { token, role: 'owner' };
  try {
    const raw = JSON.stringify(auth);
    localStorage.setItem(AUTH_KEY, raw);
    window.PocketStore.idbSet(AUTH_KEY, raw);
  } catch {}
  return auth;
}
function setAuth(auth) {
  try {
    const raw = JSON.stringify(auth);
    localStorage.setItem(AUTH_KEY, raw);
    window.PocketStore.idbSet(AUTH_KEY, raw);
  } catch {}
}
const isReadOnly = () => getAuth().role === 'monitor-view';

let month = today().slice(0, 7), type = 'expense', first = true, syncing = false, activeInvite = null, peopleState = null, lastSyncedAtClient = 0, editingCatId = null, selectedCatEmoji = '🏷️', connectionState = 'ok', partnerFixOpen = false;

function setSyncStatus(text, mode = '') {
  const el = $('syncStatus');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('off', mode === 'off' || mode === true);
  el.classList.toggle('warn', mode === 'warn');
}

function updateLastSyncedLabel() {
  const el = $('lastSyncedTxt');
  if (!el) return;
  if (!lastSyncedAtClient) {
    el.textContent = 'Not synced yet';
    return;
  }
  const mins = Math.floor((Date.now() - lastSyncedAtClient) / 60000);
  el.textContent = mins < 1 ? 'Last synced just now' : `Last synced ${mins} min ago`;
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
  const allBudgets = store.list('budget').map(r => ({ id: r.id, ...r.data }));
  const budgets = allBudgets.filter(b => !b.archived);
  const archivedBudgets = allBudgets.filter(b => b.archived);
  const catEmojiMap = new Map(allBudgets.map(b => [b.category, b.emoji || emoji(b.category)]));
  const allTx = store.list('tx').map(r => ({ id: r.id, updatedAt: r.updatedAt, ...r.data }));
  const monthTx = allTx
    .filter(t => String(t.date || '').startsWith(month))
    .sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt);

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 8);
  const cutoffStr = ld(cutoff);
  const recent = allTx.filter(t => t.type !== 'income' && t.type !== 'transfer' && t.date >= cutoffStr);
  const goals = store.list('goal').map(r => ({ id: r.id, ...r.data }));

  return { settings, budgets, archivedBudgets, catEmojiMap, monthTx, allTx, recent, goals };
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

function getConnectionSummary(auth, p) {
  if (connectionState === 'waking') return { title: 'Server waking up', sub: 'Retrying quietly in the background…' };
  if (!navigator.onLine) return { title: 'Offline, saved on phone', sub: 'Changes will sync when online.' };
  if (auth.role !== 'owner') {
    if (connectionState === 'waiting_owner') return { title: "Waiting for the owner's phone to reconnect", sub: 'Your local data is safe. Retrying…' };
    if (connectionState === 'revoked') return { title: 'The owner removed your access', sub: 'Ask your partner for a new invite if needed.' };
    if (connectionState === 'invalid') return { title: 'Connection lost', sub: 'Ask your partner for a new invite.' };
    return { title: `Connected ✓ · ${auth.role === 'monitor-view' ? 'Can view' : 'Can edit'}`, sub: 'Updates sync automatically when online.' };
  }
  if (connectionState === 'owner_locked') return { title: 'Owner key needed', sub: 'Tap Recover owner access below.' };
  if (p) return { title: `Connected ✓ · last seen ${timeAgo(p.last_seen)}`, sub: p.role === 'monitor-view' ? 'Partner can view' : 'Partner can edit' };
  return { title: 'Waiting for your partner', sub: 'Share a single-use invite code or QR.' };
}

function renderPeople() {
  const auth = getAuth();
  const card = $('peopleCard');
  const badge = $('roleBadge');
  if (!card) return;
  const iosHint = isIosBrowserTab()
    ? `<div class="ios-hint">Install first (Share → Add to Home Screen), then open the app and tap Join</div>`
    : '';
  const p = peopleState?.partner;
  const conn = getConnectionSummary(auth, p);
  const connHtml = `<div class="conn-card">
    <div><b>${esc(conn.title)}</b><small>${esc(conn.sub)}</small></div>
    <button type="button" class="btn-sec" id="fixConnectionBtn" style="flex:none">Fix connection</button>
  </div>`;

  if (auth.role !== 'owner') {
    badge.textContent = auth.role === 'monitor-view' ? 'Can view' : 'Can edit';
    card.innerHTML = `<div class="people-box">
      ${iosHint}
      ${connHtml}
      ${partnerFixOpen ? `<div class="btn-row">
        <button type="button" class="btn-sec" id="retryPartnerSync">Retry now</button>
        <button type="button" class="btn-danger" id="leavePartner">Disconnect</button>
      </div>` : ''}
    </div>`;
    return;
  }

  badge.textContent = 'Owner';
  const inv = activeInvite;
  const inviteUrl = inv ? `${location.origin}/?invite=${inv.code}` : '';
  const qrSvg = inv && window.PocketQR ? window.PocketQR.toSvg(inviteUrl, 168) : '';

  card.innerHTML = `<div class="people-box">
    ${iosHint}
    ${connHtml}
    ${p ? `<div class="row" style="padding:4px 0">
        <span>Partner permission</span>
        <select id="partnerRole" style="width:auto" aria-label="Partner role">
          <option value="monitor-view" ${p.role === 'monitor-view' ? 'selected' : ''}>Can view</option>
          <option value="monitor-edit" ${p.role === 'monitor-edit' ? 'selected' : ''}>Can edit</option>
        </select>
      </div>
      <div class="btn-row">
        <button type="button" class="btn-danger" id="revokePartner">Revoke</button>
        <button type="button" class="btn-sec" id="reinvitePartner">Re-invite</button>
      </div>`
      : `<div class="row" style="padding:6px 0 0;border-top:1px solid var(--line)">
           <span>Partner can</span>
           <select id="invRole" style="width:auto" aria-label="Invite permission"><option value="monitor-view">Can view</option><option value="monitor-edit">Can edit</option></select>
         </div>
         <button type="button" class="primary" id="mkInvite">${inv ? 'New invite code' : 'Invite partner'}</button>`}
    ${inv ? `<div class="code-pill">${esc(inv.code)}</div>
      ${qrSvg}
      <p class="muted" style="margin:0;font-size:.8rem;text-align:center">Single-use · expires in 24 hours (${inv.role === 'monitor-edit' ? 'Can edit' : 'Can view'})</p>
      <div class="btn-row">
        <button type="button" class="btn-sec" id="copyCode" data-v="${esc(inv.code)}">Copy code</button>
        <button type="button" class="btn-sec" id="copyLink" data-v="${esc(inviteUrl)}">Copy link</button>
      </div>` : ''}
    <div class="btn-row">
      ${!p ? `<button type="button" class="plain" id="openJoin" style="font-size:.85rem;flex:1">Joining a partner? Enter invite code</button>` : ''}
      <button type="button" class="plain" id="openRecover" style="font-size:.85rem;flex:1">Recover owner access</button>
    </div>
  </div>`;
}

function render() {
  const ro = isReadOnly();
  $('add').style.display = ro ? 'none' : '';
  $('cur').disabled = ro;
  $('goal').disabled = ro;
  if ($('openNewCat')) $('openNewCat').hidden = ro;
  $('newGoal').hidden = ro;
  updateLastSyncedLabel();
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
    const ic = x.raw.emoji || emoji(x.n);
    return `<div class="card cat">${ro ? '' : `<button type="button" class="cat-edit" data-edit-cat="${esc(x.id)}" aria-label="Edit ${esc(x.n)}">✎</button>`}<div class="ic" style="background:${col}22">${esc(ic)}</div><p>${esc(x.n)}</p><b>${m(x.s)}</b>
    <div class="track"><i style="width:${Math.min(100, Math.max(0, p))}%;background:${p > 100 ? 'var(--red)' : col}"></i></div>
    <small class="muted ${rem < 0 && x.p ? 'neg' : ''}">${hint}</small>
    ${ro ? '' : `<div class="qa-chips">${chips.map(ch => `<button type="button" class="qa-chip" data-qa-cat="${esc(x.n)}" data-qa-amt="${ch.amt}">${esc(ch.label)}</button>`).join('')}<button type="button" class="qa-chip custom" data-q="${esc(x.n)}">Custom</button></div>
    <div class="qrow"><input type="number" min="0" step="0.01" inputmode="decimal" value="${fromMinor(x.p)}" data-c="${esc(x.n)}" aria-label="Budget for ${esc(x.n)}"></div>`}</div>`;
  }).join('');

  const archCard = $('archivedCatsCard');
  if (archCard) {
    if (D.archivedBudgets.length && !ro) {
      archCard.hidden = false;
      $('archivedCatsList').innerHTML = D.archivedBudgets.map(b =>
        `<div class="row"><span>${esc(b.emoji || emoji(b.category))} ${esc(b.category)}</span><button type="button" class="link" data-restore-cat="${esc(b.id)}">Restore</button></div>`
      ).join('');
    } else {
      archCard.hidden = true;
    }
  }

  // activity
  const row = x => `<div class="item"><div class="l"><div class="ic">${x.type === 'income' ? '💰' : esc(D.catEmojiMap.get(x.category) || emoji(x.category || 'Other'))}</div><div style="min-width:0"><p>${esc(x.title || x.category)}</p><small>${esc(x.category || 'Income')}</small></div></div>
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
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + auth.token,
    'X-Pocket-Role': auth.role,
  };
  const setup = getSetupSecret();
  if (setup && auth.role === 'owner') {
    headers['X-Setup-Secret'] = setup;
  }
  return headers;
}

function promptSetupCode() {
  let dlg = $('setupSheet');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'setupSheet';
    dlg.innerHTML = `<form method="dialog" id="setupForm">
      <h3>Owner setup</h3>
      <p class="muted" style="margin:0;font-size:.88rem;text-align:center">Only the budget owner enters the setup key here. If you were invited by your partner, tap Join below.</p>
      <input id="setupCode" type="password" autocomplete="off" placeholder="Enter owner setup key" required>
      <button class="primary">Continue</button>
      <button type="button" class="plain" id="setupToJoinBtn">I'm the partner — Join with invite code</button>
    </form>`;
    document.body.append(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
    $('setupToJoinBtn').onclick = () => {
      dlg.close();
      openJoinSheet();
    };
    $('setupForm').onsubmit = e => {
      e.preventDefault();
      const code = $('setupCode').value.trim();
      if (!code) return;
      setSetupSecret(code);
      $('setupCode').value = '';
      dlg.close();
      syncNow(true);
    };
  }
  if (!dlg.open) {
    $('setupCode').value = '';
    dlg.showModal();
    setTimeout(() => $('setupCode').focus(), 80);
  }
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

async function fetchWithTimeout(url, opts = {}, timeoutMs = 60000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function syncOnce() {
  const auth = getAuth();
  const state = store.loadState();
  const dirty = auth.role === 'monitor-view' ? [] : store.getDirty();
  const wakeTimer = setTimeout(() => {
    connectionState = 'waking';
    setSyncStatus('Server is waking up, retrying…', 'warn');
  }, 2500);
  try {
    const res = await fetchWithTimeout('/api/sync', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ since: state.lastSyncAt, records: dirty }),
    }, 60000);
    clearTimeout(wakeTimer);
    if (res.status === 428) {
      setSyncStatus('Setup required', 'warn');
      promptSetupCode();
      return { stop: true };
    }
    if (res.status === 503) {
      connectionState = 'waiting_owner';
      setSyncStatus("Waiting for the owner's phone to reconnect", 'warn');
      renderPeople();
      throw new Error("Waiting for the owner's phone to reconnect");
    }
    if (res.status === 401) {
      let errData = {};
      try { errData = await res.json(); } catch {}
      if (auth.role === 'owner') {
        connectionState = 'owner_locked';
        setSyncStatus('Owner key needed', 'warn');
        renderPeople();
        if (!getSetupSecret()) {
          promptSetupCode();
        } else {
          toast('Owner access needs recovery in Settings → Partner');
        }
      } else if (errData.revoked === true) {
        connectionState = 'revoked';
        setSyncStatus('The owner removed your access', 'off');
        toast('The owner removed your access');
        renderPeople();
      } else {
        connectionState = 'invalid';
        setSyncStatus('Connection lost', 'off');
        toast(errData.error || 'Ask your partner for a new invite');
        renderPeople();
      }
      return { stop: true };
    }
    if (res.status === 403) {
      toast('View-only access: cannot save changes');
      return { stop: true };
    }
    if (res.status >= 500) throw new Error('Server error ' + res.status);
    if (!res.ok) throw new Error('Sync failed');
    const data = await res.json();
    connectionState = 'ok';
    if (data.role && data.role !== auth.role) {
      setAuth({ ...auth, role: data.role });
    }
    if (data.serverEmpty && auth.role === 'owner' && store.getAll().length > 0) {
      // Server DB was reset (e.g. Render free disk restart) -> re-upload full local copy
      const fullRes = await fetchWithTimeout('/api/sync', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ since: 0, records: store.getAll() }),
      }, 60000);
      if (fullRes.ok) {
        const fullData = await fullRes.json();
        store.applySyncResult(fullData.records, fullData.accepted, fullData.serverTime);
      } else {
        throw new Error('Full re-upload failed');
      }
    } else {
      store.applySyncResult(data.records, data.accepted, data.serverTime);
    }
    return { ok: true };
  } catch (err) {
    clearTimeout(wakeTimer);
    throw err;
  }
}

async function syncNow(manual = false) {
  if (!navigator.onLine) {
    setSyncStatus('Offline, saved on phone', 'off');
    return;
  }
  if (syncing) return;
  syncing = true;
  setSyncStatus('Syncing…');
  const backoffs = [2000, 5000, 10000];
  try {
    for (let attempt = 0; attempt <= backoffs.length; attempt++) {
      try {
        const res = await syncOnce();
        if (res.stop) return;
        connectionState = 'ok';
        lastSyncedAtClient = Date.now();
        setSyncStatus('Synced');
        updateLastSyncedLabel();
        render();
        refreshPeople();
        if (manual) toast('Synced ✓');
        return;
      } catch {
        if (attempt < backoffs.length && navigator.onLine) {
          if (connectionState !== 'waiting_owner') {
            connectionState = 'waking';
            setSyncStatus('Server is waking up, retrying…', 'warn');
          }
          await new Promise(r => setTimeout(r, backoffs[attempt]));
        } else {
          if (connectionState !== 'waiting_owner') {
            setSyncStatus('Offline, saved on phone', 'off');
          }
          renderPeople();
        }
      }
    }
  } finally {
    syncing = false;
  }
}

function showView(v) {
  $$('.view').forEach(el => el.classList.toggle('on', el.id === 'v-' + v));
  $$('.tabs [data-v]').forEach(x => x.classList.toggle('on', x.dataset.v === v));
}

function openJoinSheet(prefillCode = '') {
  $('joinForm').reset();
  $('joinError').hidden = true;
  $('joinError').textContent = '';
  const code = String(prefillCode || '').trim().toUpperCase();
  if (code) $('joinCode').value = code;
  const iosTab = isIosBrowserTab();
  $('iosInstallHint').hidden = !iosTab;
  $('copyJoinCodeBtn').hidden = !iosTab;
  $('joinSubmitBtn').hidden = iosTab;
  $('joinSheet').showModal();
  if (!code && !iosTab) setTimeout(() => $('joinCode').focus(), 80);
}

async function acceptInviteCode(code) {
  const raw = String(code || '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error("This is the owner key. Don't share it. Ask your partner for a short invite code.");
  }
  const r = await fetchWithTimeout('/api/invites/accept', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: raw, label: 'Partner' }),
  }, 60000);
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || 'Could not join');
  setSetupSecret('');
  setAuth({ token: data.token, role: data.role });
  connectionState = 'ok';
  // Clear default local seed so partner pulls owner's exact data cleanly
  localStorage.removeItem(window.PocketStore.STORE_KEY);
  await window.PocketStore.idbDel(window.PocketStore.STORE_KEY);
  await syncNow();
  showView('home');
  render();
  toast("Connected to partner's budget! 💚");
}

async function bootstrap() {
  await window.PocketStore.idbRestoreKeys(localStorage, [
    AUTH_KEY,
    SETUP_KEY,
    window.PocketStore.STORE_KEY,
    window.PocketStore.DEVICE_KEY,
  ]);
  const params = new URLSearchParams(location.search);
  const invCode = params.get('invite');
  if (invCode) {
    history.replaceState({}, '', location.pathname);
    store.ensureSeeded();
    render();
    openJoinSheet(invCode);
    return;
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
  showView(b.dataset.v);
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

  // Edit category button
  const editCat = e.target.closest('[data-edit-cat]');
  if (editCat) {
    openCategorySheet(editCat.dataset.editCat);
    return;
  }

  // Restore archived category
  const restoreCat = e.target.closest('[data-restore-cat]');
  if (restoreCat) {
    const rec = store.list('budget').find(r => r.id === restoreCat.dataset.restoreCat);
    if (rec) {
      store.upsert('budget', rec.id, { ...rec.data, archived: false });
      render();
      syncNow();
      toast('Category restored');
    }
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

function renderEmojiGrid() {
  $('catEmojiGrid').innerHTML = CAT_EMOJIS.map(em =>
    `<button type="button" class="emoji-btn ${em === selectedCatEmoji ? 'on' : ''}" data-pick-em="${em}" aria-label="${em}">${em}</button>`
  ).join('');
}

function openCategorySheet(budgetId = null) {
  editingCatId = budgetId;
  $('catForm').reset();
  if (budgetId) {
    const rec = store.list('budget').find(r => r.id === budgetId);
    if (!rec) return;
    $('catSheetTitle').textContent = 'Edit category';
    $('catSaveBtn').textContent = 'Save';
    $('catName').value = rec.data.category || '';
    $('catBudget').value = rec.data.planned ? fromMinor(rec.data.planned) : '';
    selectedCatEmoji = rec.data.emoji || emoji(rec.data.category);
    $('catArchiveBtn').hidden = false;
  } else {
    $('catSheetTitle').textContent = 'New category';
    $('catSaveBtn').textContent = 'Add';
    selectedCatEmoji = '🏷️';
    $('catArchiveBtn').hidden = true;
  }
  renderEmojiGrid();
  $('catSheet').showModal();
  setTimeout(() => $('catName').focus(), 80);
}

$('openNewCat').onclick = () => openCategorySheet(null);
$('catEmojiGrid').onclick = e => {
  const btn = e.target.closest('[data-pick-em]');
  if (!btn) return;
  selectedCatEmoji = btn.dataset.pickEm;
  renderEmojiGrid();
};

$('catForm').onsubmit = e => {
  e.preventDefault();
  const name = $('catName').value.trim().slice(0, 30);
  if (!name) return toast('Enter a category name');
  const rawBudget = $('catBudget').value.trim();
  const planned = rawBudget ? toMinor(rawBudget) : 0;
  if (planned === null) return toast('Enter a valid monthly budget');

  const activeBudgets = store.list('budget').filter(b => !b.data.archived);
  const dup = activeBudgets.find(b => b.id !== editingCatId && String(b.data.category || '').toLowerCase() === name.toLowerCase());
  if (dup) return toast('That category already exists');

  if (editingCatId) {
    const existing = store.list('budget').find(b => b.id === editingCatId);
    if (!existing) return;
    const oldName = existing.data.category;
    store.upsert('budget', editingCatId, { ...existing.data, category: name, emoji: selectedCatEmoji, planned, archived: false });
    if (oldName && oldName !== name) {
      for (const tx of store.list('tx')) {
        if (tx.data.category === oldName) {
          store.upsert('tx', tx.id, { ...tx.data, category: name });
        }
      }
      if (getAppSettings().lastCategory === oldName) updateAppSettings({ lastCategory: name });
    }
    toast('Category updated ✓');
  } else {
    store.upsert('budget', null, { category: name, emoji: selectedCatEmoji, planned, favs: [], archived: false });
    toast('Category added ✓');
  }
  $('catSheet').close();
  render();
  syncNow();
};

$('catArchiveBtn').onclick = () => {
  if (!editingCatId) return;
  const existing = store.list('budget').find(b => b.id === editingCatId);
  if (!existing) return;
  store.upsert('budget', editingCatId, { ...existing.data, archived: true });
  $('catSheet').close();
  render();
  syncNow();
  toast('Category archived (entries kept)');
};

$('syncNowBtn').onclick = () => syncNow(true);
$('syncStatus').onclick = () => syncNow(true);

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

addEventListener('online', () => syncNow());
addEventListener('offline', () => setSyncStatus('Offline, saved on phone', 'off'));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
addEventListener('focus', () => syncNow());
setInterval(() => { updateLastSyncedLabel(); if (document.visibilityState === 'visible') syncNow(); }, 20000);

$('joinForm').onsubmit = async e => {
  e.preventDefault();
  $('joinError').hidden = true;
  try {
    await acceptInviteCode($('joinCode').value);
    $('joinSheet').close();
  } catch (err) {
    $('joinError').textContent = err.message;
    $('joinError').hidden = false;
    toast(err.message);
  }
};

$('copyJoinCodeBtn').onclick = () => {
  const v = $('joinCode').value.trim().toUpperCase();
  if (v && navigator.clipboard) navigator.clipboard.writeText(v).then(() => toast('Code copied!'));
};

$('recoverForm').onsubmit = async e => {
  e.preventDefault();
  $('recoverError').hidden = true;
  const key = $('recoverCode').value.trim();
  if (!key) return;
  try {
    const auth = getAuth();
    const r = await fetchWithTimeout('/api/owner/recover', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + auth.token,
        'X-Setup-Secret': key,
      },
      body: JSON.stringify({}),
    }, 60000);
    const data = await r.json();
    if (!r.ok) {
      $('recoverError').textContent = data.error || 'Could not recover owner access';
      $('recoverError').hidden = false;
      return;
    }
    setSetupSecret(key);
    setAuth({ ...auth, role: 'owner' });
    connectionState = 'ok';
    $('recoverCode').value = '';
    $('recoverSheet').close();
    await syncNow(true);
    toast('Owner access restored ✓');
  } catch {
    $('recoverError').textContent = 'Server unreachable, please try again';
    $('recoverError').hidden = false;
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
  } else if (id === 'fixConnectionBtn') {
    const auth = getAuth();
    if (auth.role === 'owner') {
      const role = $('partnerRole')?.value || $('invRole')?.value || 'monitor-view';
      if (peopleState?.partner) {
        await fetchWithTimeout('/api/people/partner', { method: 'DELETE', headers: authHeaders() }, 60000);
      }
      const r = await fetchWithTimeout('/api/invites', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ role }) }, 60000);
      const data = await r.json();
      if (!r.ok) return toast(data.error || 'Could not create invite');
      activeInvite = data;
      renderPeople();
      refreshPeople();
      toast('Fresh invite code ready');
    } else {
      partnerFixOpen = !partnerFixOpen;
      renderPeople();
    }
  } else if (id === 'retryPartnerSync') {
    partnerFixOpen = false;
    await syncNow(true);
  } else if (id === 'copyCode' || id === 'copyLink') {
    const v = e.target.dataset.v;
    if (navigator.clipboard) navigator.clipboard.writeText(v).then(() => toast('Copied!'));
  } else if (id === 'revokePartner') {
    await fetch('/api/people/partner', { method: 'DELETE', headers: authHeaders() });
    activeInvite = null;
    toast('Partner access removed');
    await syncNow();
    refreshPeople();
  } else if (id === 'reinvitePartner') {
    const role = $('partnerRole')?.value || 'monitor-view';
    await fetchWithTimeout('/api/people/partner', { method: 'DELETE', headers: authHeaders() }, 60000);
    const r = await fetchWithTimeout('/api/invites', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ role }) }, 60000);
    const data = await r.json();
    if (!r.ok) return toast(data.error || 'Could not create invite');
    activeInvite = data;
    renderPeople();
    refreshPeople();
  } else if (id === 'openJoin') {
    openJoinSheet();
  } else if (id === 'openRecover') {
    $('recoverForm').reset();
    $('recoverError').hidden = true;
    $('recoverSheet').showModal();
    setTimeout(() => $('recoverCode').focus(), 80);
  } else if (id === 'leavePartner') {
    localStorage.removeItem(AUTH_KEY);
    localStorage.removeItem(SETUP_KEY);
    localStorage.removeItem(window.PocketStore.STORE_KEY);
    await window.PocketStore.idbDel(AUTH_KEY);
    await window.PocketStore.idbDel(SETUP_KEY);
    await window.PocketStore.idbDel(window.PocketStore.STORE_KEY);
    location.reload();
  }
});

$('peopleCard').addEventListener('change', async e => {
  if (e.target.id === 'partnerRole') {
    const r = await fetch('/api/people/role', { method: 'PUT', headers: authHeaders(), body: JSON.stringify({ role: e.target.value }) });
    if (r.ok) { toast('Partner role updated'); await syncNow(); refreshPeople(); }
  }
});

bootstrap();

if ('serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
