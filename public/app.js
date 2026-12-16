// Mahjong House browser client: sign-in, lobby, live table, leaderboard.

const $app = document.getElementById('app');
const state = {
  user: null,
  rules: null,
  lobby: [],
  table: null,
  view: 'lobby',
  selected: null,
  clockSkew: 0,
  ws: null,
  retry: 0,
  dismissedFinal: null,
};

// ---------- helpers ----------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function toast(msg, kind = 'error') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = `show ${kind}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.className = ''; }, 3500);
}

// Some browsers block cookies when the game sits inside the store's page, so the
// session token is also kept here and sent with each request.
const auth = {
  get() { try { return sessionStorage.getItem('mj_tok') || this.mem; } catch { return this.mem; } },
  set(t) { this.mem = t || null; try { t ? sessionStorage.setItem('mj_tok', t) : sessionStorage.removeItem('mj_tok'); } catch {} },
  mem: null,
};

async function api(path, body) {
  const headers = {};
  const tok = auth.get();
  if (tok) headers.Authorization = `Bearer ${tok}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  if (data.token) auth.set(data.token);
  return data;
}

// ---------- tiles ----------

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
const WINDS = ['東', '南', '西', '北'];
const WIND_EN = ['East', 'South', 'West', 'North'];
const DRAGONS = ['中', '發', '白'];
const FLOWERS = ['梅', '蘭', '菊', '竹'];
const SEASONS = ['春', '夏', '秋', '冬'];

function tileLabel(k) {
  if (k < 27) return `${(k % 9) + 1} ${['Characters', 'Circles', 'Bamboo'][Math.floor(k / 9)]}`;
  if (k < 31) return `${WIND_EN[k - 27]} Wind`;
  if (k < 34) return `${['Red', 'Green', 'White'][k - 31]} Dragon`;
  return `${k < 38 ? 'Flower' : 'Season'} ${((k - 34) % 4) + 1}`;
}

function tile(k, opts = {}) {
  const cls = ['tile'];
  if (opts.size) cls.push(opts.size);
  if (opts.back || k == null) {
    return h('span', { class: [...cls, 'back'].join(' '), 'aria-label': 'hidden tile' });
  }
  let top = '';
  let bottom = '';
  let kind = '';
  if (k < 9) { top = CN_NUM[k]; bottom = '萬'; kind = 'char'; }
  else if (k < 18) { top = String(k - 8); bottom = dots(k - 8); kind = 'circ'; }
  else if (k < 27) { top = String(k - 17); bottom = '條'; kind = 'bam'; }
  else if (k < 31) { top = WINDS[k - 27]; kind = 'wind'; }
  else if (k < 34) { top = DRAGONS[k - 31]; kind = ['red', 'green', 'white'][k - 31]; }
  else if (k < 38) { top = FLOWERS[k - 34]; bottom = String(k - 33); kind = 'flower'; }
  else { top = SEASONS[k - 38]; bottom = String(k - 37); kind = 'season'; }
  if (opts.selected) cls.push('selected');
  if (opts.drawn) cls.push('drawn');
  if (opts.claimable) cls.push('claimable');
  if (opts.dim) cls.push('dim');
  if (opts.onclick) cls.push('clickable');
  return h('span', {
    class: `${cls.join(' ')} ${kind}`,
    title: tileLabel(k),
    'aria-label': tileLabel(k),
    role: opts.onclick ? 'button' : null,
    tabindex: opts.onclick ? '0' : null,
    onclick: opts.onclick,
    onkeydown: opts.onclick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); opts.onclick(); } } : null,
  }, h('span', { class: 'face' }, top), bottom ? h('span', { class: 'sub' }, bottom) : null);
}

function dots(n) {
  return '●'.repeat(Math.min(n, 3)) + (n > 3 ? '+' : '');
}

function meldEl(m) {
  const n = m.type === 'gong' ? 4 : 3;
  const tiles = m.type === 'chow' ? [m.tile, m.tile + 1, m.tile + 2] : new Array(n).fill(m.tile);
  return h('span', { class: `meld ${m.concealed ? 'concealed' : ''}`, title: `${m.concealed ? 'Concealed ' : ''}${m.type === 'chow' ? 'Sheung' : m.type === 'pong' ? 'Pong' : 'Gong'}` },
    tiles.map((t, i) => (m.concealed && (i === 0 || i === 3) ? tile(null, { size: 'sm', back: true }) : tile(t, { size: 'sm' }))));
}

// ---------- socket ----------

function connect() {
  const tok = auth.get();
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`, tok ? ['mj', `tok.${tok}`] : undefined);
  state.ws = ws;
  ws.onopen = () => { state.retry = 0; };
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.t === 'hello') { state.rules = msg.rules; }
    if (msg.t === 'lobby') { state.lobby = msg.tables; if (!state.table && state.view === 'lobby') render(); }
    if (msg.t === 'table') {
      const prevPhase = state.table?.hand?.phase;
      state.table = msg.table;
      if (msg.table) state.clockSkew = msg.table.now - Date.now();
      if (msg.table?.hand?.phase !== prevPhase) state.selected = null;
      if (state.view === 'lobby') render();
      else updateNav();
    }
    if (msg.t === 'error') toast(msg.message);
  };
  ws.onclose = () => {
    state.ws = null;
    if (!state.user) return;
    const wait = Math.min(10000, 500 * 2 ** state.retry++);
    setTimeout(() => { if (state.user) connect(); }, wait);
  };
}

const send = (msg) => {
  if (state.ws?.readyState === 1) state.ws.send(JSON.stringify(msg));
  else toast('Reconnecting…');
};
const act = (action) => send({ t: 'act', action });

// ---------- views ----------

function updateNav() {
  const lobbyBtn = document.querySelector('#nav [data-view="lobby"]');
  lobbyBtn.textContent = state.table ? (state.table.status === 'playing' ? 'Back to game' : 'My table') : 'Lobby';
}

function render() {
  // Keep what the player is typing in chat across re-renders.
  const chatIn = document.querySelector('.chat-form input');
  const kept = chatIn ? { value: chatIn.value, focused: document.activeElement === chatIn } : null;
  const revealOpen = document.querySelector('details.reveal')?.open;
  renderView();
  updateNav();
  const newIn = document.querySelector('.chat-form input');
  if (kept && newIn) { newIn.value = kept.value; if (kept.focused) newIn.focus(); }
  const det = document.querySelector('details.reveal');
  if (det && revealOpen) det.open = true;
}

function renderView() {
  document.getElementById('nav').hidden = !state.user;
  document.getElementById('nav-user').textContent = state.user ? state.user.username : '';
  for (const b of document.querySelectorAll('#nav [data-view]')) b.classList.toggle('active', b.dataset.view === state.view && !(state.table && state.view === 'lobby'));
  $app.replaceChildren();
  if (!state.user) return $app.append(authView());
  if (state.view === 'leaderboard') return $app.append(leaderboardView());
  if (state.view === 'rules') return $app.append(rulesView());
  if (state.view === 'profile') return $app.append(profileView());
  if (state.table) return $app.append(state.table.status === 'playing' ? tableView(state.table) : waitingRoom(state.table));
  $app.append(lobbyView());
}

function authView() {
  let mode = 'login';
  const err = h('p', { class: 'form-error', role: 'alert' });
  const user = h('input', { name: 'username', autocomplete: 'username', required: true, maxlength: '16', placeholder: 'e.g. jade_dragon' });
  const pass = h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true, minlength: '6' });
  const submit = h('button', { type: 'submit', class: 'primary' }, 'Sign in');
  const switcher = h('button', { type: 'button', class: 'link' }, 'New here? Create an account');
  switcher.onclick = () => {
    mode = mode === 'login' ? 'register' : 'login';
    submit.textContent = mode === 'login' ? 'Sign in' : 'Create account';
    switcher.textContent = mode === 'login' ? 'New here? Create an account' : 'Have an account? Sign in';
    pass.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    err.textContent = '';
  };
  const form = h('form', { class: 'card auth' },
    h('h1', {}, 'Play Taiwanese mahjong live'),
    h('p', { class: 'muted' }, '16-tile hands, the house scoring card, and a leaderboard for your group.'),
    h('label', {}, 'Username', user),
    h('label', {}, 'Password', pass),
    err, submit, switcher);
  form.onsubmit = async (e) => {
    e.preventDefault();
    err.textContent = '';
    try {
      const { user: u } = await api(mode === 'login' ? '/api/login' : '/api/register', { username: user.value, password: pass.value });
      state.user = u;
      connect();
      render();
    } catch (ex) {
      err.textContent = ex.message;
    }
  };
  return h('section', { class: 'center' }, form);
}

function lobbyView() {
  const name = h('input', { placeholder: `${state.user.username}'s table`, maxlength: '40' });
  const rounds = h('select', {}, h('option', { value: '1' }, 'East round only (shorter)'), h('option', { value: '4' }, 'Full game (all four winds)'));
  const create = h('form', { class: 'card create' },
    h('h2', {}, 'Start a table'),
    h('label', {}, 'Table name', name),
    h('label', {}, 'Length', rounds),
    h('button', { class: 'primary', type: 'submit' }, 'Create table'));
  create.onsubmit = (e) => { e.preventDefault(); send({ t: 'createTable', name: name.value.trim(), rounds: Number(rounds.value) }); };

  const list = state.lobby.length
    ? h('ul', { class: 'table-list' }, state.lobby.map((t) => {
      const filled = t.seats.filter(Boolean).length;
      return h('li', { class: 'card' },
        h('div', {}, h('strong', {}, t.name), h('div', { class: 'muted small' }, `${t.rounds === 4 ? 'Full game' : 'East round'} · host ${t.host || '—'}`)),
        h('div', { class: 'seats-mini' }, t.seats.map((s) => h('span', { class: `seat-chip ${s ? (s.bot ? 'bot' : 'taken') : 'open'}` }, s ? s.name : 'Open'))),
        t.status === 'playing'
          ? h('span', { class: 'badge' }, 'In play')
          : h('button', { class: filled < 4 ? 'primary' : '', disabled: filled >= 4, onclick: () => send({ t: 'join', tableId: t.id }) }, filled < 4 ? 'Join' : 'Full'));
    }))
    : h('p', { class: 'muted empty' }, 'No tables yet. Start one and invite friends to join from this lobby.');

  return h('section', { class: 'lobby' },
    h('div', {}, h('h2', {}, 'Open tables'), list),
    create);
}

function waitingRoom(t) {
  const isHost = t.hostId === state.user.id;
  const seats = t.seats.map((s, i) => h('li', { class: `seat-row ${s ? '' : 'open'}` },
    h('span', { class: 'wind-badge' }, WINDS[i]),
    s ? h('span', {}, s.name, s.bot ? h('span', { class: 'badge' }, 'Bot') : null, !s.bot && !s.online ? h('span', { class: 'badge warn' }, 'offline') : null)
      : h('span', { class: 'muted' }, 'Waiting for a player…'),
    isHost && s?.bot ? h('button', { class: 'ghost small', onclick: () => send({ t: 'removeSeat', tableId: t.id, seat: i }) }, 'Remove') : null));
  const open = t.seats.filter((s) => !s).length;
  const hasBots = t.seats.some((s) => s?.bot);
  return h('section', { class: 'center' }, h('div', { class: 'card waiting' },
    t.final ? finalStandings(t.final) : null,
    h('h2', {}, t.name),
    h('p', { class: 'muted' }, `${t.rounds === 4 ? 'Full game (four winds)' : 'East round only'} · minimum to win ${state.rules?.minimumByRound?.join(' / ') || '20 / 22 / 24 / 26'} by round`),
    h('ul', { class: 'seat-list' }, seats),
    hasBots || open ? h('p', { class: 'muted small' }, 'Tables with bots are unranked. Fill every seat with people to count toward the leaderboard.') : null,
    h('div', { class: 'row' },
      isHost && open ? h('button', { onclick: () => send({ t: 'addBot', tableId: t.id }) }, 'Add bot') : null,
      isHost ? h('button', { class: 'primary', disabled: open > 0, onclick: () => send({ t: 'start' }) }, t.final ? 'Play again' : 'Start game') : h('span', { class: 'muted' }, 'Waiting for the host to start…'),
      h('button', { class: 'ghost', onclick: () => send({ t: 'leave' }) }, 'Leave table')),
    chatBox(t)));
}

function finalStandings(final) {
  return h('div', { class: 'final' },
    h('h3', {}, 'Final standings'),
    h('ol', {}, final.map((p) => h('li', {},
      h('span', { class: 'place' }, `#${p.place}`), h('span', {}, p.name), h('span', { class: `score ${p.score >= 0 ? 'pos' : 'neg'}` }, signed(p.score)),
      h('span', { class: 'muted small' }, `${p.handsWon} hand${p.handsWon === 1 ? '' : 's'} won${p.bestHand ? ` · best ${p.bestHand}` : ''}`)))));
}

const signed = (n) => (n > 0 ? `+${n}` : String(n));

function chatBox(t) {
  const log = h('div', { class: 'chat-log' }, t.chat.map((m) => h('div', { class: m.from ? 'msg' : 'msg sys' }, m.from ? h('b', {}, `${m.from}: `) : null, m.text)));
  const input = h('input', { placeholder: 'Say something…', maxlength: '200', 'aria-label': 'Chat message' });
  const form = h('form', { class: 'chat-form' }, input, h('button', { type: 'submit' }, 'Send'));
  form.onsubmit = (e) => { e.preventDefault(); if (input.value.trim()) send({ t: 'chat', text: input.value }); input.value = ''; };
  requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
  return h('div', { class: 'chat' }, log, form);
}

// ---------- live table ----------

function tableView(t) {
  const hv = t.hand;
  const me = t.mySeat;
  const rel = (k) => (me + k) % 4; // 0 me, 1 right, 2 across, 3 left
  const opts = hv.options;

  const playerPanel = (seat, pos) => {
    const p = hv.players[seat];
    const s = t.seats[seat];
    const active = (hv.phase === 'turn' && hv.turn === seat) || hv.claim?.waitingOn?.includes(seat);
    const hidden = pos === 'me' ? null : h('div', { class: 'hidden-hand' },
      p.concealed ? p.concealed.map((k) => tile(k, { size: 'sm' })) : Array.from({ length: p.concealedCount }, () => tile(null, { size: 'xs', back: true })));
    return h('div', { class: `player ${pos} ${active ? 'active' : ''}` },
      h('div', { class: 'nameplate' },
        h('span', { class: 'wind-badge', title: `${WIND_EN[p.seatWind]} seat` }, WINDS[p.seatWind]),
        h('span', { class: 'pname' }, s.name),
        hv.dealer === seat ? h('span', { class: 'badge dealer', title: 'Dealer' }, 'Dealer') : null,
        s.bot ? h('span', { class: 'badge' }, 'Bot') : null,
        s.away ? h('span', { class: 'badge warn' }, 'Away · bot covering') : null,
        h('span', { class: `score ${t.scores[seat] >= 0 ? 'pos' : 'neg'}` }, signed(t.scores[seat])),
        timerFor(t, seat)),
      p.flowers.length ? h('div', { class: 'flowers' }, p.flowers.map((f) => tile(f, { size: 'xs' }))) : null,
      h('div', { class: 'melds' }, p.melds.map(meldEl)),
      hidden);
  };

  const discardsOf = (seat) => {
    const p = hv.players[seat];
    return h('div', { class: 'discards' }, p.discards.map((d, i) => {
      const isLast = hv.claim && hv.claim.from === seat && i === p.discards.length - 1 && hv.claim.source === 'discard';
      return tile(d.tile, { size: 'xs', dim: d.claimed, claimable: isLast });
    }));
  };

  const center = h('div', { class: 'center-info' },
    h('div', { class: 'round' }, `${hv.roundWindName} round · Hand ${hv.handNumber}`),
    h('div', { class: 'wall' }, `${hv.wallRemaining} tiles left`),
    h('div', { class: 'minimum' }, `Minimum ${hv.minimum} to win`),
    t.ranked ? h('span', { class: 'badge ok' }, 'Ranked') : h('span', { class: 'badge' }, 'Unranked'));

  const board = h('div', { class: 'board' },
    playerPanel(rel(2), 'across'),
    playerPanel(rel(3), 'left'),
    h('div', { class: 'pond' },
      h('div', { class: 'pond-across' }, discardsOf(rel(2))),
      h('div', { class: 'pond-left' }, discardsOf(rel(3))),
      center,
      h('div', { class: 'pond-right' }, discardsOf(rel(1))),
      h('div', { class: 'pond-me' }, discardsOf(me))),
    playerPanel(rel(1), 'right'));

  return h('section', { class: 'table-wrap' },
    h('div', { class: 'table-main' },
      h('div', { class: 'table-head' },
        h('strong', {}, t.name),
        h('span', { class: 'muted small' }, `${t.rounds === 4 ? 'Full game' : 'East round'} · ${t.handsPlayed} hand${t.handsPlayed === 1 ? '' : 's'} played`),
        h('button', { class: 'ghost small', onclick: () => { if (confirm('Leave the game? A bot will play your seat until you come back.')) send({ t: 'leave' }); } }, 'Leave')),
      board,
      myArea(t, hv, me, opts),
      hv.phase === 'ended' ? handResult(t, hv) : null),
    h('aside', { class: 'side' }, chatBox(t)));
}

function timerFor(t, seat) {
  const dl = t.deadlines?.[seat];
  if (!dl) return null;
  const el = h('span', { class: 'timer' });
  const tick = () => {
    const left = Math.max(0, Math.ceil((dl - (Date.now() + state.clockSkew)) / 1000));
    el.textContent = `${left}s`;
    el.classList.toggle('low', left <= 5);
    if (left > 0 && el.isConnected) setTimeout(tick, 250);
  };
  tick();
  return el;
}

function myArea(t, hv, me, opts) {
  const p = hv.players[me];
  const myTurn = opts?.kind === 'turn';
  const drawn = hv.lastDrawTile;
  let hand = p.concealed.slice();
  let drawnTile = null;
  if (myTurn && drawn != null) {
    hand.splice(hand.indexOf(drawn), 1);
    drawnTile = drawn;
  }
  const onTile = (k) => (myTurn ? () => {
    if (state.selected === k) { act({ type: 'discard', tile: k }); state.selected = null; return; }
    state.selected = k;
    render();
  } : null);

  const tiles = h('div', { class: 'my-tiles' },
    hand.map((k) => tile(k, { onclick: onTile(k), selected: myTurn && state.selected === k })),
    drawnTile != null ? h('span', { class: 'gap' }) : null,
    drawnTile != null ? tile(drawnTile, { onclick: onTile(drawnTile), selected: state.selected === drawnTile, drawn: true }) : null);

  const actions = h('div', { class: 'actions' });
  if (myTurn) {
    if (opts.win) actions.append(h('button', { class: 'win', onclick: () => act({ type: 'win' }) }, `Mah Jong! (${opts.win.total} pts)`));
    for (const g of opts.gongs) actions.append(h('button', { onclick: () => act({ type: 'gong', tile: g.tile }) }, `${g.kind === 'concealed' ? 'Concealed gong' : 'Add to gong'}: `, tile(g.tile, { size: 'xs' })));
    actions.append(h('button', { class: 'primary', disabled: state.selected == null, onclick: () => { act({ type: 'discard', tile: state.selected }); state.selected = null; } },
      state.selected == null ? 'Pick a tile to discard' : h('span', {}, 'Discard ', tile(state.selected, { size: 'xs' }))));
    if (opts.shortOfMinimum) actions.append(h('span', { class: 'hint' }, `Complete hand, but worth ${opts.shortOfMinimum.total}: below the ${hv.minimum} minimum.`));
  } else if (opts?.kind === 'claim') {
    actions.append(h('span', { class: 'claim-label' }, opts.source === 'robgong' ? `${t.seats[opts.from].name} is adding to a gong:` : `${t.seats[opts.from].name} discarded`, tile(opts.tile, { size: 'sm' })));
    if (opts.win) actions.append(h('button', { class: 'win', onclick: () => act({ type: 'win' }) }, `Mah Jong! (${opts.win.total} pts)`));
    if (opts.gong) actions.append(h('button', { onclick: () => act({ type: 'gong' }) }, 'Gong'));
    if (opts.pong) actions.append(h('button', { onclick: () => act({ type: 'pong' }) }, 'Pong'));
    for (const c of opts.chows) actions.append(h('button', { onclick: () => act({ type: 'chow', tile: c }) }, 'Sheung ', [c, c + 1, c + 2].map((k) => tile(k, { size: 'xs' }))));
    actions.append(h('button', { class: 'ghost', onclick: () => act({ type: 'pass' }) }, 'Pass'));
  } else if (hv.phase !== 'ended') {
    const who = hv.phase === 'turn' ? t.seats[hv.turn].name : 'others';
    actions.append(h('span', { class: 'muted' }, hv.phase === 'turn' ? `${who} is playing…` : 'Waiting for claims…'));
  }

  return h('div', { class: `me-area ${myTurn || opts?.kind === 'claim' ? 'my-move' : ''}` },
    h('div', { class: 'me-head' },
      h('span', { class: 'wind-badge' }, WINDS[p.seatWind]),
      h('strong', {}, 'You'),
      hv.dealer === me ? h('span', { class: 'badge dealer' }, 'Dealer') : null,
      h('span', { class: `score ${t.scores[me] >= 0 ? 'pos' : 'neg'}` }, signed(t.scores[me])),
      timerFor(t, me),
      p.flowers.length ? h('span', { class: 'flowers inline' }, p.flowers.map((f) => tile(f, { size: 'xs' }))) : null,
      h('span', { class: 'melds inline' }, p.melds.map(meldEl))),
    tiles,
    actions);
}

function handResult(t, hv) {
  const r = hv.result;
  const nextIn = t.nextHandAt ? Math.max(0, Math.ceil((t.nextHandAt - (Date.now() + state.clockSkew)) / 1000)) : null;
  const readyBtn = h('button', { class: 'primary', disabled: t.ready.includes(t.mySeat), onclick: () => act({ type: 'ready' }) },
    t.ready.includes(t.mySeat) ? 'Waiting for others…' : 'Next hand');
  const countdown = h('span', { class: 'muted small' });
  const tick = () => {
    if (!t.nextHandAt) return;
    const left = Math.max(0, Math.ceil((t.nextHandAt - (Date.now() + state.clockSkew)) / 1000));
    countdown.textContent = `Next hand starts in ${left}s`;
    if (left > 0 && countdown.isConnected) setTimeout(tick, 500);
  };
  tick();
  void nextIn;

  let body;
  if (r.type === 'draw') {
    body = h('div', {}, h('h2', {}, 'Draw: the wall ran out'), h('p', { class: 'muted' }, 'The deal moves to the next seat.'));
  } else {
    const winner = t.seats[r.winner].name;
    const how = r.method === 'tsumo' ? 'by self-draw' : r.method === 'flowers' ? 'on flowers' : r.method === 'robgong' ? `by robbing ${t.seats[r.from].name}'s gong` : `on ${t.seats[r.from].name}'s discard`;
    const wp = hv.players[r.winner];
    body = h('div', {},
      h('h2', {}, `${winner} wins ${how}`),
      h('div', { class: 'win-hand' },
        wp.melds.map(meldEl),
        h('span', { class: 'concealed-run' }, wp.concealed.map((k) => tile(k, { size: 'sm', selected: k === r.winTile }))),
        wp.flowers.length ? h('span', { class: 'flowers inline' }, wp.flowers.map((f) => tile(f, { size: 'xs' }))) : null),
      h('table', { class: 'breakdown' },
        h('tbody', {}, r.score.items.map((i) => h('tr', {}, h('td', {}, i.label), h('td', { class: 'num' }, i.points)))),
        h('tfoot', {}, h('tr', {}, h('td', {}, 'Total'), h('td', { class: 'num' }, r.score.total)))));
  }
  const pays = hv.payments.length ? h('ul', { class: 'payments' }, hv.payments.map((p) => h('li', {}, `${t.seats[p.from].name} → ${t.seats[p.to].name}: ${p.amount} (${p.reason})`))) : null;
  const net = h('div', { class: 'net' }, t.seats.map((s, i) => h('span', {}, `${s.name} `, h('b', { class: hv.net[i] >= 0 ? 'pos' : 'neg' }, signed(hv.net[i])))));
  const reveal = h('details', { class: 'reveal' }, h('summary', {}, 'Show everyone\'s hands'),
    hv.players.map((p, i) => h('div', { class: 'reveal-row' }, h('b', {}, t.seats[i].name), p.melds.map(meldEl), (p.concealed || []).map((k) => tile(k, { size: 'xs' })))));
  return h('div', { class: 'overlay' }, h('div', { class: 'card result' }, body, net, pays, reveal, h('div', { class: 'row' }, readyBtn, countdown)));
}

// ---------- leaderboard, profile, rules ----------

function leaderboardView() {
  const wrap = h('section', { class: 'card wide' }, h('h2', {}, 'Leaderboard'));
  const sorts = [['points', 'Total points'], ['wins', 'Games won'], ['average', 'Average per game'], ['best', 'Best hand']];
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  const body = h('div', {}, h('p', { class: 'muted' }, 'Loading…'));
  const load = async (sort) => {
    for (const b of tabs.children) b.classList.toggle('active', b.dataset.sort === sort);
    try {
      const { rows } = await api(`/api/leaderboard?sort=${sort}`);
      body.replaceChildren(rows.length ? h('table', { class: 'board-table' },
        h('thead', {}, h('tr', {}, ['#', 'Player', 'Games', 'Wins', 'Points', 'Avg', 'Hands won', 'Best hand'].map((c, i) => h('th', { class: i >= 2 && i <= 6 ? 'num' : null }, c)))),
        h('tbody', {}, rows.map((r, i) => h('tr', { class: r.username === state.user.username ? 'me' : '' },
          h('td', {}, i + 1), h('td', {}, r.username), h('td', { class: 'num' }, r.matches), h('td', { class: 'num' }, r.firsts),
          h('td', { class: `num ${r.points >= 0 ? 'pos' : 'neg'}` }, signed(r.points)), h('td', { class: 'num' }, r.average),
          h('td', { class: 'num' }, r.hands_won), h('td', {}, r.best_hand ? `${r.best_hand}${r.best_hand_desc ? ` · ${r.best_hand_desc}` : ''}` : '—'))))) : h('p', { class: 'muted' }, 'No ranked games yet. Finish a game with four people to appear here.'));
    } catch (e) { body.replaceChildren(h('p', { class: 'form-error' }, e.message)); }
  };
  for (const [k, label] of sorts) tabs.append(h('button', { 'data-sort': k, role: 'tab', onclick: () => load(k) }, label));
  wrap.append(tabs, body);
  load('points');
  return wrap;
}

function profileView() {
  const wrap = h('section', { class: 'card wide' }, h('h2', {}, state.user.username), h('p', { class: 'muted' }, 'Loading…'));
  api('/api/me').then(({ stats, recent }) => {
    wrap.replaceChildren(h('h2', {}, state.user.username),
      stats ? h('div', { class: 'stat-grid' },
        stat('Ranked games', stats.matches), stat('Games won', stats.firsts), stat('Total points', signed(stats.points)),
        stat('Hands won', stats.hands_won), stat('Best hand', stats.best_hand || '—')) : h('p', { class: 'muted' }, 'No ranked games yet.'),
      h('h3', {}, 'Recent games'),
      recent.length ? h('table', { class: 'board-table' }, h('tbody', {}, recent.map((r) => h('tr', {},
        h('td', {}, new Date(r.ended_at).toLocaleString()), h('td', {}, r.table_name), h('td', {}, `#${r.place}`),
        h('td', { class: `num ${r.score >= 0 ? 'pos' : 'neg'}` }, signed(r.score)), h('td', {}, r.ranked ? 'Ranked' : 'Unranked'))))) : h('p', { class: 'muted' }, 'Nothing yet.'));
  }).catch((e) => toast(e.message));
  return wrap;
}

const stat = (label, value) => h('div', { class: 'stat' }, h('div', { class: 'stat-value' }, value), h('div', { class: 'muted small' }, label));

const RULE_SECTIONS = [
  ['Base scoring', [['mahjong', 'Mah Jong'], ['closing', 'Closing'], ['goodEye', 'Good eye pair (2/5/8)'], ['noFlower', 'No flowers'], ['noHonor', 'No honors'], ['noFlowerNoHonor', 'No flowers and no honors'], ['flowerEach', 'Each flower'], ['seatFlower', 'Flower of your seat (extra)'], ['bouquet', 'Bouquet (all four of a set)'], ['mixedBouquet', 'Mixed bouquet'], ['eightFlowers', 'Eight flowers']]],
  ['Bonus wins', [['selfPick', 'Self pick'], ['singleWait', 'Single wait / calling by pairs'], ['flowerWallDraw', 'Self draw from flower wall'], ['concealedRon', 'Fully concealed'], ['concealedTsumo', 'Fully concealed, self draw'], ['exposedRon', 'Fully exposed, from the sea'], ['exposedTsumo', 'Fully exposed, self draw'], ['lastTile', 'Last tile from the wall'], ['heavenlyDealer', 'Dealer wins first tile'], ['heavenlyNonDealer', 'S/W/N wins first tile'], ['earthly', "Win on dealer's first discard"], ['humanWithin4', 'Human hand within 4 tiles'], ['within7', 'Win within 7 tiles in the sea'], ['robGong', 'Robbing a gong']]],
  ['Suit hands', [['twoSuit', 'Two suits'], ['twoSuitClean', 'Two suits, no honors, no flowers'], ['semiPure', 'Semi-pure (one suit + honors)'], ['pure', 'Pure suit, no honors'], ['fiveTypes', '5 suits (3 suits, dragons, winds)'], ['pureHonor', 'Pure honors']]],
  ['Sheung hands', [['allSheung', 'All sheung'], ['allSheungClean', 'All sheung, no honors, no flowers'], ['mixDragon', 'Mix dragon (1-9, 3 suits)'], ['mixDragonConcealed', 'Mix dragon concealed'], ['pureDragon', 'Pure dragon (1-9 one suit)'], ['pureDragonConcealed', 'Pure hidden dragon'], ['stepUp', 'Step-up (3 sheungs)'], ['allStepUp', 'All step-up (5 sheungs)'], ['brothers', 'Brothers (2 / 3 identical)'], ['sisters', 'Sisters (2 / 3 / 4 / 5 sets)']]],
  ['Pong hands', [['allPong', 'All pong'], ['concealedPongs', 'Concealed pongs (2 / 3 / 4 / 5)'], ['fiveConcealedTsumoNoGong', 'Five concealed, no gong, self draw'], ['sisterPongs', 'Sister pongs (2 / 3)'], ['unclePongs', 'Uncle pongs (2 / 3 / 4 / 5)'], ['unclePongsWithPair', 'Uncle pongs, 5 plus pair']]],
  ['Winds & dragons', [['windPong', 'Pong of winds'], ['seatWind', 'Seat wind'], ['roundWind', 'Round wind'], ['little3Winds', 'Little 3 winds'], ['big3Winds', 'Big 3 winds'], ['little4Winds', 'Little 4 winds'], ['big4Winds', 'Big 4 winds'], ['dragonPong', 'Dragon pong'], ['littleDragons', 'Little dragons'], ['bigDragons', 'Big dragons']]],
  ['Gongs', [['exposedGong', 'Open gong'], ['concealedGong', 'Concealed gong'], ['gongCount', 'Gong in 2 / 3 / 4 ways']]],
  ['Terminals', [['simple', 'Simple hand'], ['allTerminalsHonors', 'All terminals with honors'], ['allTerminals', 'All terminals, no honors'], ['terminalPongPure', 'Terminal pongs pure'], ['terminalPongTwoSuits', 'Terminal pongs, 2 suits'], ['terminalSheungPure', 'Terminal sheung pure'], ['terminalSheungTwoSuits', 'Terminal sheungs, 2 suits']]],
  ['Nico / orphans', [['nico', 'Nico Nico'], ['nicoGong', 'Nico Nico with gong'], ['nico2Gong', 'Nico Nico with 2 gongs'], ['orphans13', 'Thirteen orphans']]],
  ['Special hands', [['jade', 'Jade hand'], ['ruby', 'Ruby hand'], ['diamond', 'Diamond hand'], ['chicken', 'Chicken hand']]],
];

function rulesView() {
  const wrap = h('section', { class: 'card wide' }, h('h2', {}, 'Scoring card'), h('p', { class: 'muted' }, 'Loading…'));
  api('/api/rules').then(({ rules }) => {
    const fmt = (v) => (typeof v === 'object' ? Object.values(v).join(' / ') : v);
    wrap.replaceChildren(
      h('h2', {}, 'Scoring card'),
      h('p', {}, `Minimum to declare Mah Jong: ${rules.minimumByRound.join(' / ')} (East / South / West / North round). Seven flowers is an instant win worth the round minimum. Win on a discard: the discarder pays. Self draw: all three pay. A concealed gong collects ${rules.concealedGongCollect} from each player at once.`),
      h('div', { class: 'rule-grid' }, RULE_SECTIONS.map(([title, rows]) => h('div', { class: 'rule-box' },
        h('h3', {}, title),
        h('table', {}, h('tbody', {}, rows.map(([k, label]) => h('tr', {}, h('td', {}, label), h('td', { class: 'num' }, fmt(rules.points[k]))))))))));
  }).catch((e) => toast(e.message));
  return wrap;
}

// ---------- boot ----------

document.getElementById('nav').addEventListener('click', (e) => {
  const v = e.target.closest('[data-view]')?.dataset.view;
  if (v) { state.view = v; render(); }
});
document.getElementById('logout').onclick = async () => {
  await api('/api/logout', {}).catch(() => {});
  auth.set(null);
  state.user = null;
  state.table = null;
  state.ws?.close();
  render();
};

// Inside a store page the store already shows its own header, so use a compact one.
try { if (window.self !== window.top) document.body.classList.add('embedded'); } catch { document.body.classList.add('embedded'); }

(async () => {
  try {
    const { user } = await api('/api/me');
    state.user = user;
    connect();
  } catch { /* not signed in */ }
  render();
})();
