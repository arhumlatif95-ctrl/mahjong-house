// End-to-end: four real accounts connect over WebSockets, play a full ranked
// match, and the result lands on the leaderboard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createServer } from '../src/server/index.js';

async function start(extra = {}) {
  const app = createServer({
    port: 0, dbFile: ':memory:', botDelayMs: 1, nextHandSeconds: 0.05, turnSeconds: 5, claimSeconds: 5, awaySeconds: 1, membership: false, ...extra,
  });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://localhost:${app.server.address().port}`;
  return { app, base };
}

async function register(base, username) {
  const res = await fetch(`${base}/api/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: 'pass1234' }) });
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie').split(';')[0];
}

function client(base, cookie) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { cookie } });
  const c = { ws, table: null, lobby: [], errors: [], waiters: [] };
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.t === 'table') c.table = m.table;
    if (m.t === 'lobby') c.lobby = m.tables;
    if (m.t === 'error') c.errors.push(m.message);
    for (const w of c.waiters.splice(0)) w();
    c.onUpdate?.();
  });
  c.send = (msg) => ws.send(JSON.stringify(msg));
  c.ready = new Promise((r) => ws.on('open', r));
  c.until = async (pred, ms = 20000) => {
    const end = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > end) throw new Error('timeout waiting');
      await new Promise((r) => { c.waiters.push(r); setTimeout(r, 50); });
    }
  };
  return c;
}

/** A naive player: wins when it can, otherwise discards its newest tile and passes on claims. */
function autoplay(c) {
  c.onUpdate = () => {
    const t = c.table;
    const hv = t?.hand;
    if (!hv || t.status !== 'playing') return;
    if (hv.phase === 'ended') {
      if (!t.ready.includes(t.mySeat)) c.send({ t: 'act', action: { type: 'ready' } });
      return;
    }
    const o = hv.options;
    if (!o) return;
    const key = JSON.stringify([hv.handNumber, hv.phase, hv.turn, hv.wallRemaining, hv.claim?.tile, o.kind]);
    if (c.lastKey === key) return;
    c.lastKey = key;
    if (o.win) return c.send({ t: 'act', action: { type: 'win' } });
    if (o.kind === 'claim') return c.send({ t: 'act', action: { type: 'pass' } });
    const tile = hv.lastDrawTile ?? o.discard[0];
    c.send({ t: 'act', action: { type: 'discard', tile } });
  };
}

test('rejects websocket without a session', async () => {
  const { app, base } = await start();
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
  const code = await new Promise((r) => { ws.on('error', () => r('err')); ws.on('open', () => r('open')); });
  assert.equal(code, 'err');
  app.server.close();
});

test('register validation and login', async () => {
  const { app, base } = await start();
  const bad = await fetch(`${base}/api/register`, { method: 'POST', body: JSON.stringify({ username: 'a', password: 'x' }) });
  assert.equal(bad.status, 400);
  await register(base, 'mei');
  const dup = await fetch(`${base}/api/register`, { method: 'POST', body: JSON.stringify({ username: 'MEI', password: 'pass1234' }) });
  assert.equal(dup.status, 409);
  const wrong = await fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ username: 'mei', password: 'nope123' }) });
  assert.equal(wrong.status, 401);
  const ok = await fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ username: 'mei', password: 'pass1234' }) });
  assert.equal(ok.status, 200);
  app.server.close();
});

test('four players finish a ranked match and appear on the leaderboard', { timeout: 120000 }, async () => {
  const { app, base } = await start();
  const names = ['anum', 'bilal', 'sana', 'omar'];
  const clients = [];
  for (const n of names) {
    const c = client(base, await register(base, n));
    await c.ready;
    clients.push(c);
  }
  clients[0].send({ t: 'createTable', name: 'Friday game', rounds: 1 });
  await clients[0].until(() => clients[0].table);
  const id = clients[0].table.id;
  for (const c of clients.slice(1)) c.send({ t: 'join', tableId: id });
  await clients[0].until(() => clients[0].table.seats.every(Boolean));
  clients.forEach(autoplay);
  clients[0].send({ t: 'start' });
  await clients[0].until(() => clients[0].table.status === 'playing');
  assert.equal(clients[0].table.ranked, true);
  // Opponents' concealed tiles must not be visible during play.
  const hv = clients[0].table.hand;
  assert.ok(hv.players[0].concealed);
  assert.equal(hv.players[1].concealed, null);

  await clients[0].until(() => clients[0].table.final, 110000);
  const final = clients[0].table.final;
  assert.equal(final.reduce((a, p) => a + p.score, 0), 0);
  const lb = await (await fetch(`${base}/api/leaderboard`)).json();
  assert.equal(lb.rows.length, 4);
  assert.deepEqual(lb.rows.map((r) => r.points).sort((a, b) => a - b), final.map((p) => p.score).sort((a, b) => a - b));
  assert.deepEqual(clients.flatMap((c) => c.errors), []);
  for (const c of clients) c.ws.close();
  app.server.close();
});

test('bots make a table unranked, and a player who leaves is covered by a bot', { timeout: 60000 }, async () => {
  const { app, base } = await start();
  const a = client(base, await register(base, 'hostess'));
  const b = client(base, await register(base, 'guest'));
  await a.ready; await b.ready;
  a.send({ t: 'createTable', name: 'Practice', rounds: 1 });
  await a.until(() => a.table);
  b.send({ t: 'join', tableId: a.table.id });
  a.send({ t: 'addBot', tableId: a.table.id });
  a.send({ t: 'addBot', tableId: a.table.id });
  await a.until(() => a.table.seats.every(Boolean));
  autoplay(a);
  a.send({ t: 'start' });
  await a.until(() => a.table.status === 'playing');
  assert.equal(a.table.ranked, false);
  b.send({ t: 'leave' });
  await a.until(() => a.table.seats.some((s) => s.away));
  await a.until(() => a.table.final, 50000);
  const lb = await (await fetch(`${base}/api/leaderboard`)).json();
  assert.equal(lb.rows.length, 0);
  // The player who left gives up the seat once the game is over.
  assert.ok(a.table.seats.some((s) => s === null));
  a.ws.close(); b.ws.close();
  app.server.close();
});

test('private tables: hidden from the lobby, joined by code, and a friend can take a bot seat mid-game', { timeout: 60000 }, async () => {
  const { app, base } = await start();
  const a = client(base, await register(base, 'arhum'));
  const b = client(base, await register(base, 'wife'));
  const c = client(base, await register(base, 'stranger'));
  await a.ready; await b.ready; await c.ready;
  a.send({ t: 'createTable', name: 'Family', rounds: 1, private: true });
  await a.until(() => a.table);
  const { code, id } = a.table;
  assert.match(code, /^[A-HJ-NP-Z2-9]{5}$/);
  await b.until(() => true);
  assert.equal(b.lobby.length, 0, 'private table is not listed');
  // Joining by id without the code is refused; a wrong code is refused.
  c.send({ t: 'join', tableId: id });
  c.send({ t: 'joinCode', code: 'ZZZZZ' });
  await c.until(() => c.errors.length >= 2);
  assert.match(c.errors[0], /private/);
  assert.match(c.errors[1], /No table/);
  // Host fills with bots and starts; the friend arrives late and takes over a bot.
  a.send({ t: 'addBot' }); a.send({ t: 'addBot' }); a.send({ t: 'addBot' });
  await a.until(() => a.table.seats.every(Boolean));
  autoplay(a);
  a.send({ t: 'start' });
  await a.until(() => a.table.status === 'playing');
  b.send({ t: 'joinCode', code: ` ${code.toLowerCase()} ` });
  await b.until(() => b.table && b.table.status === 'playing' && b.table.mySeat >= 0);
  assert.equal(b.table.seats.filter((s) => s.bot).length, 2);
  assert.ok(b.table.hand.players[b.table.mySeat].concealed, 'the friend sees their own hand');
  autoplay(b);
  await a.until(() => a.table.final, 50000);
  assert.ok(a.table.final.some((p) => p.name === 'wife'));
  a.ws.close(); b.ws.close(); c.ws.close();
  app.server.close();
});

test('a closed player\'s drawn tile is thrown for them when it does not win', { timeout: 90000 }, async () => {
  const { app, base } = await start();
  const a = client(base, await register(base, 'closer'));
  await a.ready;
  a.send({ t: 'createTable', name: 'Close test', rounds: 4 });
  await a.until(() => a.table);
  for (let i = 0; i < 3; i++) a.send({ t: 'addBot' });
  await a.until(() => a.table.seats.every(Boolean));
  a.send({ t: 'start' });
  let sawLocked = false;
  const end = Date.now() + 80000;
  while (!sawLocked && Date.now() < end) {
    await a.until(() => {
      const hv = a.table?.hand;
      return hv && (hv.phase === 'ended' || (hv.options?.kind === 'turn') || hv.options?.kind === 'claim');
    }, 30000);
    const hv = a.table.hand;
    if (hv.phase === 'ended') { a.send({ t: 'act', action: { type: 'ready' } }); await a.until(() => a.table.hand?.phase !== 'ended' || a.table.final, 30000); continue; }
    const o = hv.options;
    if (o.kind === 'claim') { a.send({ t: 'act', action: { type: 'pass' } }); await a.until(() => a.table.hand.options?.kind !== 'claim' || a.table.hand.phase === 'ended'); continue; }
    if (o.win) { a.send({ t: 'act', action: { type: 'win' } }); await a.until(() => a.table.hand.phase === 'ended'); continue; }
    const me = hv.players[a.table.mySeat];
    if (o.locked) {
      // Do nothing: the server must throw the drawn tile within a couple of seconds.
      const wall = hv.wallRemaining;
      const t0 = Date.now();
      await a.until(() => a.table.hand.wallRemaining !== wall || a.table.hand.phase === 'ended', 5000);
      assert.ok(Date.now() - t0 < 4000);
      sawLocked = true;
      break;
    }
    if (!me.closed) a.send({ t: 'act', action: { type: 'close' } });
    a.send({ t: 'act', action: { type: 'discard', tile: hv.lastDrawTile ?? me.concealed.at(-1) } });
    await a.until(() => a.table.hand.options?.kind !== 'turn' || a.table.hand.phase === 'ended');
  }
  assert.ok(sawLocked, 'reached a locked turn');
  a.ws.close();
  app.server.close();
});


const post = async (base, path, body, token) => {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

test('memberships: sign-up details, codes from the admin, and bots-only practice without access', { timeout: 30000 }, async () => {
  const { app, base } = await start({ membership: true, adminUsers: ['boss'] });
  // Sign-up needs name, phone and email.
  const bad = await post(base, '/api/register', { username: 'nodetails', password: 'pass1234' });
  assert.equal(bad.status, 400);
  const reg = async (username) => (await post(base, '/api/register', { username, password: 'pass1234', fullName: `${username} Khan`, phone: '+92 300 1234567', email: `${username}@example.com` })).body.token;
  const boss = await reg('boss');
  const amna = await reg('amna');
  const bilal = await reg('bilal');
  const me = async (tok) => (await (await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${tok}` } })).json());
  assert.equal((await me(amna)).access.active, false);
  assert.equal((await me(boss)).user.isAdmin, true);
  assert.equal((await me(amna)).user.isAdmin, false);
  // Only admins can make codes or see members.
  assert.equal((await post(base, '/api/admin/codes', { count: 1 }, amna)).status, 403);
  const made = await post(base, '/api/admin/codes', { count: 2, days: 30, note: 'December' }, boss);
  assert.equal(made.body.codes.length, 2);
  assert.match(made.body.codes[0], /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  // Redeem (case and dash don't matter); a code works once.
  const r1 = await post(base, '/api/redeem', { code: made.body.codes[0].toLowerCase().replace('-', '') }, amna);
  assert.equal(r1.status, 200);
  assert.equal(r1.body.access.active, true);
  assert.ok(r1.body.access.until > Date.now() + 29 * 86400000);
  assert.equal((await post(base, '/api/redeem', { code: made.body.codes[0] }, bilal)).status, 400);
  assert.equal((await post(base, '/api/redeem', { code: 'ZZZZ-ZZZZ' }, bilal)).status, 400);
  // Members list shows details and status.
  const list = await (await fetch(`${base}/api/admin/members`, { headers: { Authorization: `Bearer ${boss}` } })).json();
  const row = list.members.find((m) => m.username === 'amna');
  assert.equal(row.full_name, 'amna Khan');
  assert.equal(row.phone, '+92 300 1234567');
  assert.ok(row.access_until > Date.now());

  // Bilal (unpaid) can practise with bots, but can't join a friend or start a game with people.
  const cookie = (tok) => ({ headers: { authorization: `Bearer ${tok}` } });
  const wsc = (tok) => {
    const ws = new WebSocket(base.replace('http', 'ws') + '/ws', ['mj', `tok.${tok}`]);
    const c = { ws, table: null, errors: [] };
    ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'table') c.table = m.table; if (m.t === 'error') c.errors.push(m.message); });
    c.send = (m) => ws.send(JSON.stringify(m));
    c.ready = new Promise((r) => ws.on('open', r));
    return c;
  };
  void cookie;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const A = wsc(amna); const B = wsc(bilal);
  await A.ready; await B.ready;
  A.send({ t: 'createTable', name: 'Paid', rounds: 1, private: true });
  await wait(150);
  B.send({ t: 'joinCode', code: A.table.code });
  await wait(150);
  assert.match(B.errors.at(-1), /membership/);
  B.send({ t: 'createTable', name: 'Practice', rounds: 1 });
  await wait(100);
  for (let i = 0; i < 3; i++) B.send({ t: 'addBot' });
  await wait(100);
  B.send({ t: 'start' });
  await wait(200);
  assert.equal(B.table.status, 'playing');
  // Admin removes Amna's month: her table can't start with people any more.
  await post(base, '/api/admin/end', { userId: row.id }, boss);
  assert.equal((await me(amna)).access.active, false);
  A.ws.close(); B.ws.close();
  app.server.close();
});

test('password: admin reset gives a one-time temporary password, member must change it', { timeout: 30000 }, async () => {
  const { app, base } = await start({ membership: true, adminUsers: ['boss'] });
  const reg = async (username) => (await post(base, '/api/register', { username, password: 'pass1234', fullName: `${username} Khan`, phone: '+92 300 1234567', email: `${username}@example.com` })).body.token;
  const boss = await reg('boss');
  const sana = await reg('sana');
  const me = async (tok) => fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${tok}` } });
  const list = await (await fetch(`${base}/api/admin/members`, { headers: { Authorization: `Bearer ${boss}` } })).json();
  const id = list.members.find((m) => m.username === 'sana').id;
  // Only admins can reset.
  assert.equal((await post(base, '/api/admin/reset-password', { userId: id }, sana)).status, 403);
  const r = await post(base, '/api/admin/reset-password', { userId: id }, boss);
  assert.equal(r.status, 200);
  assert.match(r.body.tempPassword, /^[a-z]+-\d{4}$/);
  // Her old session is signed out, and the old password no longer works.
  assert.equal((await me(sana)).status, 401);
  assert.equal((await post(base, '/api/login', { username: 'sana', password: 'pass1234' })).status, 401);
  // The temporary password works and asks for a change.
  const login = await post(base, '/api/login', { username: 'Sana', password: r.body.tempPassword });
  assert.equal(login.status, 200);
  const tok = login.body.token;
  assert.equal((await (await me(tok)).json()).user.mustChangePassword, true);
  assert.equal((await post(base, '/api/password', { current: 'wrong', next: 'newpass99' }, tok)).status, 400);
  assert.equal((await post(base, '/api/password', { current: r.body.tempPassword, next: 'abc' }, tok)).status, 400);
  assert.equal((await post(base, '/api/password', { current: r.body.tempPassword, next: 'newpass99' }, tok)).status, 200);
  assert.equal((await (await me(tok)).json()).user.mustChangePassword, false);
  assert.equal((await post(base, '/api/login', { username: 'sana', password: r.body.tempPassword })).status, 401);
  assert.equal((await post(base, '/api/login', { username: 'sana', password: 'newpass99' })).status, 200);
  app.server.close();
});

test('each table sets its own turn time, from 10 seconds up to a minute', { timeout: 20000 }, async () => {
  const { app, base } = await start();
  const a = client(base, await register(base, 'timer'));
  await a.ready;
  a.send({ t: 'createTable', name: 'Slow', rounds: 1, turnSeconds: 60 });
  await a.until(() => a.table);
  assert.equal(a.table.turnSeconds, 60);
  a.send({ t: 'setTurnSeconds', seconds: 500 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(a.table.turnSeconds, 60, 'capped at a minute');
  a.send({ t: 'setTurnSeconds', seconds: 15 });
  await a.until(() => a.table.turnSeconds === 15);
  for (let i = 0; i < 3; i++) a.send({ t: 'addBot' });
  await a.until(() => a.table.seats.every(Boolean));
  a.send({ t: 'start' });
  await a.until(() => a.table.hand?.phase === 'turn' && a.table.hand.turn === a.table.mySeat && a.table.deadlines?.[a.table.mySeat], 10000);
  const left = (a.table.deadlines[a.table.mySeat] - Date.now()) / 1000;
  assert.ok(left > 12 && left <= 15.5, `turn timer ${left}s`);
  a.ws.close();
  app.server.close();
});
