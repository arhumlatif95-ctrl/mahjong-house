// HTTP + WebSocket server. Start with: npm start
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { openDb } from './db.js';
import {
  hashPassword, verifyPassword, newToken, parseCookies, sessionCookie, rateLimiter, USERNAME_RE, SESSION_TTL,
} from './auth.js';
import { TableManager } from './tables.js';
import { GameError } from '../engine/game.js';
import { DEFAULT_RULES } from '../engine/rules.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUBLIC = join(ROOT, 'public');

export function createServer(opts = {}) {
  const config = {
    port: Number(process.env.PORT || 3000),
    dbFile: process.env.DB_FILE || join(ROOT, 'data', 'mahjong.db'),
    cookieSecure: process.env.COOKIE_SECURE === '1',
    turnSeconds: Number(process.env.TURN_SECONDS || 30),
    claimSeconds: Number(process.env.CLAIM_SECONDS || 10),
    botDelayMs: Number(process.env.BOT_DELAY_MS || 1000),
    // The next hand waits for every player to press Ready; this is only a fallback
    // so one idle player can't hold the table forever.
    nextHandSeconds: Number(process.env.NEXT_HAND_SECONDS || 300),
    awaySeconds: Number(process.env.AWAY_SECONDS || 15),
    rankedWithBots: process.env.RANKED_WITH_BOTS === '1',
    // Sites allowed to show the game inside a page (for example a Shopify store page).
    frameAncestors: process.env.FRAME_ANCESTORS || "'self'",
    // Page friends are sent to when the host shares a table (the store page with the game).
    inviteUrl: process.env.INVITE_URL || '',
    // Paid access: without it, members can only practise against bots.
    membership: process.env.MEMBERSHIP !== 'off',
    // Usernames (comma-separated) allowed to open the admin page.
    adminUsers: (process.env.ADMIN_USERS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
    rules: DEFAULT_RULES,
    ...opts,
  };
  const db = openDb(config.dbFile);
  db.purgeSessions();

  const sockets = new Map(); // userId -> Set<ws>
  const sendTo = (userId, msg) => {
    const data = JSON.stringify(msg);
    for (const ws of sockets.get(userId) || []) if (ws.readyState === 1) ws.send(data);
  };
  const broadcastLobby = (msg) => {
    const data = JSON.stringify(msg);
    for (const set of sockets.values()) for (const ws of set) if (ws.readyState === 1) ws.send(data);
  };
  const tables = new TableManager({ sendTo, broadcastLobby, db, config });

  const authLimit = rateLimiter(20, 60_000);
  const redeemLimit = rateLimiter(10, 60_000);
  const isAdmin = (u) => config.adminUsers.includes(String(u.username).toLowerCase());
  const accessOf = (u) => {
    const until = db.accessUntil(u.id);
    return { required: config.membership, active: !config.membership || until > Date.now(), until };
  };
  // Access codes: easy to read out and type, no look-alike characters.
  const CODE_ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const newAccessCode = () => {
    const part = () => Array.from(randomBytes(4), (b) => CODE_ABC[b % CODE_ABC.length]).join('');
    return `${part()}-${part()}`;
  };
  // Temporary passwords: easy to read out or send on WhatsApp, e.g. "jade-4827".
  const TEMP_WORDS = ['jade', 'lotus', 'pearl', 'plum', 'peony', 'tiger', 'crane', 'river', 'cloud', 'maple', 'amber', 'cedar'];
  const tempPassword = () => {
    const b = randomBytes(4);
    return `${TEMP_WORDS[b[0] % TEMP_WORDS.length]}-${String(b.readUInt16BE(1) % 9000 + 1000)}`;
  };
  const normCode = (c) => {
    const x = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return x.length === 8 ? `${x.slice(0, 4)}-${x.slice(4)}` : null;
  };

  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };
  const readBody = (req) => new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 10_000) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Bad JSON')); } });
    req.on('error', reject);
  });
  // Session token: the cookie, or (for browsers that block cookies inside an
  // embedded page) a Bearer header, or the WebSocket subprotocol "tok.<token>".
  const TOKEN_RE = /^[0-9a-f]{64}$/;
  const sidOf = (req) => {
    const c = parseCookies(req.headers.cookie).sid;
    if (c) return c;
    const a = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization || '');
    if (a) return a[1];
    for (const pr of String(req.headers['sec-websocket-protocol'] || '').split(',')) {
      const t = pr.trim();
      if (t.startsWith('tok.') && TOKEN_RE.test(t.slice(4))) return t.slice(4);
    }
    return undefined;
  };
  const currentUser = (req) => db.sessionUser(sidOf(req));
  const ipOf = (req) => req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;

  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;

    if (p === '/api/register' || p === '/api/login') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
      if (!authLimit(ipOf(req))) return json(res, 429, { error: 'Too many attempts. Wait a minute and try again.' });
      const body = await readBody(req);
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      if (p === '/api/register') {
        if (!USERNAME_RE.test(username)) return json(res, 400, { error: 'Username must be 3-16 letters, numbers or underscores.' });
        if (password.length < 6) return json(res, 400, { error: 'Password must be at least 6 characters.' });
        if (db.userByName(username)) return json(res, 409, { error: 'That username is taken.' });
        const fullName = String(body.fullName || '').trim().replace(/\s+/g, ' ').slice(0, 80);
        const phone = String(body.phone || '').trim().slice(0, 30);
        const email = String(body.email || '').trim().toLowerCase().slice(0, 120);
        if (config.membership) {
          if (fullName.length < 2) return json(res, 400, { error: 'Please enter your full name.' });
          if (phone.replace(/\D/g, '').length < 7) return json(res, 400, { error: 'Please enter a phone or WhatsApp number.' });
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 400, { error: 'Please enter a valid email address.' });
        }
        const id = db.createUser(username, await hashPassword(password), { fullName, phone, email });
        const token = newToken();
        db.createSession(token, id, SESSION_TTL);
        return json(res, 200, { user: { id, username }, token }, { 'Set-Cookie': sessionCookie(token, config.cookieSecure) });
      }
      const u = db.userByName(username);
      if (!u || !(await verifyPassword(password, u.pass_hash))) return json(res, 401, { error: 'Wrong username or password.' });
      const token = newToken();
      db.createSession(token, u.id, SESSION_TTL);
      return json(res, 200, { user: { id: u.id, username: u.username }, token }, { 'Set-Cookie': sessionCookie(token, config.cookieSecure) });
    }
    if (p === '/api/logout') {
      const sid = sidOf(req);
      if (sid) db.deleteSession(sid);
      return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', config.cookieSecure, 0) });
    }
    if (p === '/api/me') {
      const u = currentUser(req);
      if (!u) return json(res, 401, { error: 'Not signed in' });
      db.touch(u.id);
      return json(res, 200, { user: { ...u, isAdmin: isAdmin(u), mustChangePassword: !!db.passInfo(u.id)?.must_change_password }, access: accessOf(u), ...db.profile(u.id) });
    }
    if (p === '/api/password') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
      const u = currentUser(req);
      if (!u) return json(res, 401, { error: 'Not signed in' });
      if (!authLimit(ipOf(req))) return json(res, 429, { error: 'Too many attempts. Wait a minute and try again.' });
      const body = await readBody(req);
      const current = String(body.current || '');
      const next = String(body.next || '');
      const info = db.passInfo(u.id);
      if (!(await verifyPassword(current, info.pass_hash))) return json(res, 400, { error: 'Your current password isn\'t right.' });
      if (next.length < 6) return json(res, 400, { error: 'New password must be at least 6 characters.' });
      if (next === current) return json(res, 400, { error: 'Choose a password different from the current one.' });
      db.setPassword(u.id, await hashPassword(next), false);
      db.deleteUserSessions(u.id, sidOf(req)); // sign out other devices
      return json(res, 200, { ok: true });
    }
    if (p === '/api/redeem') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
      const u = currentUser(req);
      if (!u) return json(res, 401, { error: 'Not signed in' });
      if (!redeemLimit(`${u.id}`)) return json(res, 429, { error: 'Too many tries. Wait a minute and try again.' });
      const code = normCode((await readBody(req)).code);
      const c = code && db.getCode(code);
      if (!c) return json(res, 400, { error: 'That access code isn\'t right. Check it with the studio.' });
      if (c.used_by != null) return json(res, 400, { error: 'That access code has already been used.' });
      const until = db.redeemCode(code, u.id);
      if (!until) return json(res, 400, { error: 'That access code has already been used.' });
      return json(res, 200, { access: accessOf(u), added: c.days });
    }
    if (p.startsWith('/api/admin/')) {
      const u = currentUser(req);
      if (!u || !isAdmin(u)) return json(res, 403, { error: 'Admins only' });
      if (p === '/api/admin/members') return json(res, 200, { members: db.members(), now: Date.now() });
      if (p === '/api/admin/codes' && req.method === 'GET') return json(res, 200, { codes: db.codes() });
      if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
      const body = await readBody(req);
      if (p === '/api/admin/codes') {
        const count = Math.min(50, Math.max(1, Number(body.count) || 1));
        const days = Math.min(366, Math.max(1, Number(body.days) || 30));
        const note = String(body.note || '').slice(0, 80) || null;
        const made = [];
        for (let i = 0; i < count; i++) {
          let code;
          do code = newAccessCode(); while (db.getCode(code));
          db.createCode(code, days, note, u.id);
          made.push(code);
        }
        return json(res, 200, { codes: made, days });
      }
      if (p === '/api/admin/extend') {
        const id = Number(body.userId);
        const days = Math.max(-366, Math.min(366, Math.trunc(Number(body.days) || 0)));
        if (!db.userById(id) || !days) return json(res, 400, { error: 'Bad request' });
        db.extendAccess(id, days, days > 0 ? 'added by admin' : 'removed by admin', u.id);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/admin/reset-password') {
        const id = Number(body.userId);
        const target = db.userById(id);
        if (!target) return json(res, 400, { error: 'Bad request' });
        const temp = tempPassword();
        db.setPassword(id, await hashPassword(temp), true);
        db.deleteUserSessions(id); // sign them out everywhere
        return json(res, 200, { username: target.username, tempPassword: temp });
      }
      if (p === '/api/admin/end') {
        const id = Number(body.userId);
        if (!db.userById(id)) return json(res, 400, { error: 'Bad request' });
        db.endAccess(id, u.id);
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: 'Not found' });
    }
    if (p === '/api/leaderboard') {
      return json(res, 200, { rows: db.leaderboard(url.searchParams.get('sort') || 'points') });
    }
    if (p === '/api/rules') {
      return json(res, 200, { rules: config.rules });
    }

    // Static files
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed' });
    const file = normalize(join(PUBLIC, p === '/' ? 'index.html' : p));
    if (!file.startsWith(PUBLIC)) return json(res, 403, { error: 'Forbidden' });
    try {
      const data = await readFile(file);
      const headers = { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' };
      if (extname(file) === '.html') headers['Content-Security-Policy'] = `frame-ancestors ${config.frameAncestors}`;
      res.writeHead(200, headers);
      res.end(data);
    } catch {
      json(res, 404, { error: 'Not found' });
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error(e);
      if (!res.headersSent) json(res, 500, { error: 'Server error' });
    });
  });

  // Echo the plain "mj" subprotocol so a token sent as a subprotocol is accepted.
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (set) => (set.has('mj') ? 'mj' : false) });
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url, 'http://x').pathname !== '/ws') return socket.destroy();
    const user = currentUser(req);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, user));
  });

  wss.on('connection', (ws, user) => {
    if (!sockets.has(user.id)) sockets.set(user.id, new Set());
    sockets.get(user.id).add(ws);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.send(JSON.stringify({ t: 'hello', user, access: accessOf(user), rules: { minimumByRound: config.rules.minimumByRound }, inviteUrl: config.inviteUrl }));
    ws.send(JSON.stringify({ t: 'lobby', tables: tables.lobbyList() }));
    tables.connected(user);

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      try {
        switch (msg.t) {
          case 'createTable': tables.createTable(user, msg); break;
          case 'join': tables.join(user, msg.tableId); break;
          case 'joinCode': tables.joinCode(user, msg.code); break;
          case 'leave': tables.leave(user); ws.send(JSON.stringify({ t: 'table', table: null })); break;
          case 'addBot': tables.addBot(user, msg.tableId); break;
          case 'setTurnSeconds': tables.setTurnSeconds(user, msg.seconds); break;
          case 'removeSeat': tables.removeSeat(user, msg.tableId, Number(msg.seat)); break;
          case 'start': tables.start(user); break;
          case 'act': tables.act(user, msg.action); break;
          case 'chat': tables.chat(user, msg.text); {
            const t = tables.tables.get(tables.userTable.get(user.id));
            if (t) tables.pushTable(t);
          } break;
          default: break;
        }
      } catch (e) {
        if (!(e instanceof GameError)) console.error(e);
        ws.send(JSON.stringify({ t: 'error', message: e instanceof GameError ? e.message : 'Something went wrong' }));
      }
    });

    ws.on('close', () => {
      const set = sockets.get(user.id);
      set?.delete(ws);
      if (!set || set.size === 0) {
        sockets.delete(user.id);
        tables.disconnected(user);
      }
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30_000);
  server.on('close', () => clearInterval(heartbeat));

  return { server, db, tables, config };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const { server, config } = createServer();
  server.listen(config.port, () => console.log(`Mahjong server on http://localhost:${config.port}`));
}
