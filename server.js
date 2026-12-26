const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, createHash } = require('node:crypto');
const { openStore, AppError } = require('./store');
const { whatsappText, csv } = require('./exports');

const FILES = {
  '/app.js': ['app.js', 'text/javascript'],
  '/pdf.js': ['pdf.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};

function createApp({ dbPath = process.env.DB_PATH || 'signups.db', pollMs = 1000 } = {}) {
  const store = openStore(dbPath);
  const watchers = new Map(); // listId -> Set of { res, user, version }

  function push(listId, w) {
    const view = store.view(listId, w.user);
    w.version = view.version;
    w.res.write(`data: ${JSON.stringify(view)}\n\n`);
  }
  function broadcast(listId) {
    for (const w of watchers.get(listId) ?? []) push(listId, w);
  }
  // Catches changes written by another server process sharing the database.
  const poll = setInterval(() => {
    for (const [listId, set] of watchers) {
      const version = store.version(listId);
      for (const w of set) if (w.version !== version) push(listId, w);
    }
  }, pollMs);
  const heartbeat = setInterval(() => {
    for (const set of watchers.values()) for (const w of set) w.res.write(': ping\n\n');
  }, 25000);

  // Each browser gets a secret, unguessable id in an HttpOnly cookie.
  // Only its hash is stored, and that hash is what owns an entry.
  function identify(req, res) {
    let token = /(?:^|;\s*)uid=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    if (!token) {
      token = randomBytes(32).toString('base64url');
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.setHeader('Set-Cookie', `uid=${token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}`);
    }
    return createHash('sha256').update(token).digest('hex');
  }

  async function readJson(req) {
    if (!/^application\/json/.test(req.headers['content-type'] || ''))
      throw new AppError(415, 'Send JSON.');
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host)
      throw new AppError(403, 'Cross-site request blocked.');
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 4096) throw new AppError(413, 'Request too large.');
    }
    try { return JSON.parse(body || '{}') ?? {}; } catch { throw new AppError(400, 'Invalid JSON.'); }
  }

  const send = (res, status, body, type = 'application/json', extra = {}) => {
    res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', ...extra });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'");

    if (req.method === 'GET' && Object.hasOwn(FILES, p)) {
      const [file, type] = FILES[p];
      return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', file)), type);
    }
    const user = identify(req, res);
    if (req.method === 'GET' && (p === '/' || /^\/l\/[\w-]+$/.test(p)))
      return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'index.html')), 'text/html');

    if (req.method === 'POST' && p === '/api/lists')
      return send(res, 201, { id: store.create(user, await readJson(req)) });

    const m = /^\/api\/lists\/([\w-]+)(?:\/(.*))?$/.exec(p);
    if (!m) throw new AppError(404, 'Not found.');
    const [, listId, rest = ''] = m;
    const route = `${req.method} ${rest}`;
    const changed = (extra = {}) => {
      broadcast(listId);
      send(res, 200, { ...extra, list: store.view(listId, user) });
    };

    if (route === 'GET ') return send(res, 200, store.view(listId, user));

    if (route === 'GET events') {
      store.view(listId, user); // 404 before opening the stream
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
      const w = { res, user };
      if (!watchers.has(listId)) watchers.set(listId, new Set());
      watchers.get(listId).add(w);
      res.on('close', () => {
        const set = watchers.get(listId);
        set.delete(w);
        if (!set.size) watchers.delete(listId);
      });
      return push(listId, w); // full state on every (re)connect, so nothing is missed
    }

    if (route === 'GET export.txt' || route === 'GET export.csv') {
      const view = store.view(listId, user);
      if (!view.organizer) throw new AppError(403, 'Only the organizer can export this list.');
      if (rest === 'export.csv')
        return send(res, 200, csv(view), 'text/csv', { 'Content-Disposition': `attachment; filename="signup-${listId}.csv"` });
      const base = process.env.PUBLIC_URL || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
      return send(res, 200, whatsappText(view, `${base}/l/${listId}`), 'text/plain');
    }

    if (route === 'POST entries') {
      const { name } = await readJson(req);
      return changed(store.join(listId, user, name));
    }
    const entry = /^entries\/([\w-]+)$/.exec(rest);
    if (entry && req.method === 'PATCH') {
      const { name } = await readJson(req);
      store.rename(listId, entry[1], user, name);
      return changed();
    }
    if (entry && req.method === 'DELETE') {
      await readJson(req);
      store.leave(listId, entry[1], user);
      return changed();
    }
    if (route === 'PATCH limit') {
      const { limit } = await readJson(req);
      store.setLimit(listId, user, limit);
      return changed();
    }
    if (route === 'POST claim') {
      const { key } = await readJson(req);
      store.claim(listId, user, key);
      return changed();
    }
    throw new AppError(404, 'Not found.');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!(e instanceof AppError)) console.error(e);
      if (res.headersSent) return res.end();
      send(res, e.status || 500, { error: e instanceof AppError ? e.message : 'Something went wrong. Try again.' });
    });
  });
  server.on('close', () => { clearInterval(poll); clearInterval(heartbeat); store.close(); });
  return server;
}

module.exports = { createApp };

if (require.main === module) {
  const port = process.env.PORT || 3000;
  createApp().listen(port, () => console.log(`Sign-up lists running at http://localhost:${port}`));
}
