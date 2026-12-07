const express = require('express');
const path = require('path');
const crypto = require('node:crypto');
const { createDb } = require('./db');
const { CURRENCIES } = require('./public/money');

function isValidSetupSecret(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isLooksLikeOwnerKey(code, setupSecret) {
  if (typeof code !== 'string') return false;
  const trimmed = code.trim();
  if (!trimmed) return false;
  if (isValidSetupSecret(trimmed, setupSecret)) return true;
  return /^[0-9a-fA-F]{64}$/.test(trimmed);
}

function makeRateLimiter(maxHits, windowMs) {
  const hits = new Map();
  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'local';
    const now = Date.now();
    const list = (hits.get(ip) || []).filter(t => now - t < windowMs);
    if (list.length >= maxHits) {
      return res.status(429).json({ error: 'Too many requests, please wait a moment' });
    }
    list.push(now);
    hits.set(ip, list);
    next();
  };
}

function createApp(db, options = {}) {
  const setupSecret = typeof options.setupSecret === 'string' ? options.setupSecret : (process.env.SETUP_SECRET || '');
  if (!setupSecret) {
    console.warn('WARNING: SETUP_SECRET is not set. Server will refuse to auto-register a new owner.');
  }
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // Basic security headers + strict CSP (no third-party scripts)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    );
    next();
  });

  app.use(express.static(path.join(__dirname, 'public')));

  const minor = v => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && Number.isSafeInteger(n) ? n : null;
  };
  const txt = v => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : null);
  const day = v => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const bad = (res, m) => res.status(400).json({ error: m });

  const syncLimiter = makeRateLimiter(60, 60 * 1000);
  const inviteLimiter = makeRateLimiter(10, 15 * 60 * 1000);

  function extractBearer(req) {
    const h = req.headers.authorization || '';
    return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  }

  function requireAuth(req, res, next) {
    const token = extractBearer(req);
    if (!token) return res.status(401).json({ error: 'Missing auth token' });

    // If server disk was reset or brand new, allow owner device with valid setup secret to register its token
    if (!db.hasOwner()) {
      if (req.headers['x-pocket-role'] === 'owner') {
        const provided = typeof req.headers['x-setup-secret'] === 'string' ? req.headers['x-setup-secret'] : '';
        if (!isValidSetupSecret(provided, setupSecret)) {
          return res.status(428).json({ error: 'setup_required' });
        }
        db.registerOwner(token);
      } else {
        return res.status(503).json({ error: "Waiting for the owner's phone to reconnect", serverWiped: true });
      }
    }

    const tokenStatus = db.getTokenStatus(token);
    if (tokenStatus.status === 'revoked') {
      return res.status(401).json({ error: 'The owner removed your access', revoked: true });
    }
    if (tokenStatus.status !== 'ok') {
      return res.status(401).json({ error: 'Connection no longer valid. Ask your partner for a new invite.', revoked: false });
    }
    req.session = tokenStatus.session;
    next();
  }

  function requireOwner(req, res, next) {
    if (req.session.role !== 'owner') {
      return res.status(403).json({ error: 'Owner access required' });
    }
    next();
  }

  function requireLegacyWriteAuth(req, res, next) {
    if (!db.hasOwner()) return next();
    const s = db.verifyToken(extractBearer(req));
    if (!s) return res.status(401).json({ error: 'Unauthorized' });
    if (s.role === 'monitor-view') return res.status(403).json({ error: 'Read-only access: cannot modify data' });
    req.session = s;
    next();
  }

  app.get('/healthz', (req, res) => {
    res.json({ ok: true, time: Date.now() });
  });

  // Legacy REST endpoints (kept for compatibility, also protected once owner exists)
  app.get('/api/data', (req, res) => {
    if (db.hasOwner()) {
      const s = db.verifyToken(extractBearer(req));
      if (!s) return res.status(401).json({ error: 'Unauthorized' });
    }
    const m = /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
    res.json(db.getMonthData(m));
  });

  app.post('/api/income', requireLegacyWriteAuth, (req, res) => {
    const { name, amount, date } = req.body;
    const a = minor(amount);
    if (!txt(name) || a === null || !day(date)) return bad(res, 'Invalid income');
    res.json({ id: db.addIncome(txt(name), a, date) });
  });

  app.post('/api/expenses', requireLegacyWriteAuth, (req, res) => {
    const { title, category, amount, date } = req.body;
    const a = minor(amount);
    if (!txt(title) || !txt(category) || a === null || !day(date)) return bad(res, 'Invalid expense');
    res.json({ id: db.addExpense(txt(title), txt(category), a, date) });
  });

  app.delete('/api/income/:id', requireLegacyWriteAuth, (req, res) => {
    db.deleteIncome(req.params.id);
    res.json({ ok: true });
  });

  app.delete('/api/expenses/:id', requireLegacyWriteAuth, (req, res) => {
    db.deleteExpense(req.params.id);
    res.json({ ok: true });
  });

  app.put('/api/budgets', requireLegacyWriteAuth, (req, res) => {
    const { category, planned } = req.body;
    const a = minor(planned);
    if (!txt(category) || a === null) return bad(res, 'Invalid budget');
    db.upsertBudget(txt(category), a);
    res.json({ ok: true });
  });

  app.put('/api/settings', requireLegacyWriteAuth, (req, res) => {
    if (CURRENCIES.includes(req.body.currency)) db.setSetting('currency', req.body.currency);
    const g = minor(req.body.goal);
    if (g !== null) db.setSetting('goal', g);
    res.json({ ok: true });
  });

  app.post('/api/goals', requireLegacyWriteAuth, (req, res) => {
    const { name, emoji, target } = req.body;
    const a = minor(target);
    if (!txt(name) || !a) return bad(res, 'Invalid goal');
    res.json({ id: db.addGoal(txt(name), (emoji || '🎯').slice(0, 4), a) });
  });

  app.put('/api/goals/:id/add', requireLegacyWriteAuth, (req, res) => {
    const a = minor(req.body.amount);
    if (a === null) return bad(res, 'Invalid amount');
    db.addToGoal(req.params.id, a);
    res.json({ ok: true });
  });

  app.delete('/api/goals/:id', requireLegacyWriteAuth, (req, res) => {
    db.deleteGoal(req.params.id);
    res.json({ ok: true });
  });

  // Sync endpoint with server-side role enforcement
  app.post('/api/sync', syncLimiter, requireAuth, (req, res) => {
    const { since, records } = req.body || {};
    if (records !== undefined && !Array.isArray(records)) return bad(res, 'Invalid sync payload');

    const incoming = Array.isArray(records) ? records : [];
    if (req.session.role === 'monitor-view' && incoming.length > 0) {
      return res.status(403).json({ error: 'Read-only access: cannot modify data' });
    }

    const result = db.syncRecords(Number(since) || 0, incoming, { isOwner: req.session.role === 'owner' });
    res.json({ ...result, role: req.session.role });
  });

  // Owner recovery: entering the setup key in Settings always lets the key holder reclaim ownership without deleting data
  app.post('/api/owner/recover', inviteLimiter, (req, res) => {
    const token = extractBearer(req);
    if (!token || token.length < 16) return bad(res, 'Invalid device token');
    if (!setupSecret) return res.status(428).json({ error: 'setup_required' });
    const provided = typeof req.headers['x-setup-secret'] === 'string'
      ? req.headers['x-setup-secret']
      : (typeof req.body?.setupSecret === 'string' ? req.body.setupSecret : '');
    if (!isValidSetupSecret(provided.trim(), setupSecret)) {
      return res.status(403).json({ error: 'Invalid owner setup key', wrongSecret: true });
    }
    db.reclaimOwner(token);
    res.json({ ok: true, role: 'owner' });
  });

  // Sharing & People management
  app.post('/api/invites', requireAuth, requireOwner, (req, res) => {
    const role = req.body?.role === 'monitor-edit' ? 'monitor-edit' : 'monitor-view';
    const inv = db.createInvite(role);
    if (!inv) return bad(res, 'Invalid role');
    res.json(inv);
  });

  app.post('/api/invites/accept', inviteLimiter, (req, res) => {
    const { code, label } = req.body || {};
    if (isLooksLikeOwnerKey(code, setupSecret)) {
      return res.status(400).json({
        error: "This is the owner key. Don't share it. Ask your partner for a short invite code.",
        code: 'OWNER_KEY_ON_JOIN',
      });
    }
    const result = db.acceptInvite(code, label);
    if (result.error) return bad(res, result.error);
    res.json(result);
  });

  app.get('/api/people', requireAuth, requireOwner, (req, res) => {
    res.json(db.getPeopleStatus());
  });

  app.put('/api/people/role', requireAuth, requireOwner, (req, res) => {
    const role = req.body?.role;
    if (!['monitor-view', 'monitor-edit'].includes(role)) return bad(res, 'Invalid role');
    const ok = db.setPartnerRole(role);
    res.json({ ok });
  });

  app.delete('/api/people/partner', requireAuth, requireOwner, (req, res) => {
    db.revokePartner();
    res.json({ ok: true });
  });

  return app;
}

if (require.main === module) {
  const db = createDb();
  const app = createApp(db);
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`Budget planner running at http://localhost:${PORT}`));
}

module.exports = { createApp };
