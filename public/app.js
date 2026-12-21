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
  inviteUrl: '',
  access: null,       // { required, active, until }
  order: [],          // the player's own arrangement of their hand (tile kinds)
  orderHand: null,    // which hand that arrangement belongs to
  drawnMerged: null,  // set when the player drags the drawn tile into their hand
  dragging: false,
  pendingRender: false,
};

// A table code from an invite link (?table=CODE), joined once the player is signed in.
let pendingCode = (() => {
  const fromUrl = new URLSearchParams(location.search).get('table');
  try {
    if (fromUrl) sessionStorage.setItem('mj_join', fromUrl);
    return sessionStorage.getItem('mj_join');
  } catch { return fromUrl; }
})();
function clearPendingCode() {
  pendingCode = null;
  try { sessionStorage.removeItem('mj_join'); } catch {}
}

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

// Tile faces drawn like a classic set: red corner index (number or wind letter),
// characters with 萬, drawn bamboo sticks and circle dots. viewBox is 100 x 136.
const SVGNS = 'http://www.w3.org/2000/svg';
const C_RED = '#c62828';
const C_GRN = '#1f7a3a';
const C_BLU = '#1f3f9c';
const CORNER_FONT = 'font-family="Georgia, \'Times New Roman\', serif" font-weight="700"';
const HAN_FONT = 'font-family="\'Noto Serif TC\', \'Songti TC\', \'PMingLiU\', \'SimSun\', serif" font-weight="700"';

const corner = (txt, color = C_RED) => `<text x="6" y="29" font-size="29" ${CORNER_FONT} fill="${color}">${txt}</text>`;

function dot(x, y, r, color) {
  return `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" stroke="${color}" stroke-width="${r * 0.28}"/>`
    + `<circle cx="${x}" cy="${y}" r="${r * 0.55}" fill="none" stroke="${color}" stroke-width="${r * 0.18}"/>`
    + `<circle cx="${x}" cy="${y}" r="${r * 0.2}" fill="${color}"/>`;
}

const DOTS = {
  1: [[50, 80, 30, C_GRN]],
  2: [[50, 55, 17, C_GRN], [50, 105, 17, C_BLU]],
  3: [[28, 46, 15, C_BLU], [50, 78, 15, C_RED], [72, 110, 15, C_GRN]],
  4: [[32, 58, 15, C_BLU], [68, 58, 15, C_GRN], [32, 102, 15, C_GRN], [68, 102, 15, C_BLU]],
  5: [[30, 52, 13, C_BLU], [70, 52, 13, C_GRN], [50, 80, 13, C_RED], [30, 108, 13, C_GRN], [70, 108, 13, C_BLU]],
  6: [[32, 48, 13, C_GRN], [68, 48, 13, C_GRN], [32, 82, 13, C_RED], [68, 82, 13, C_RED], [32, 114, 13, C_RED], [68, 114, 13, C_RED]],
  7: [[24, 40, 10, C_GRN], [50, 52, 10, C_GRN], [76, 64, 10, C_GRN], [34, 92, 11, C_RED], [66, 92, 11, C_RED], [34, 118, 11, C_RED], [66, 118, 11, C_RED]],
  8: [[34, 42, 10.5, C_BLU], [66, 42, 10.5, C_BLU], [34, 67, 10.5, C_BLU], [66, 67, 10.5, C_BLU], [34, 92, 10.5, C_BLU], [66, 92, 10.5, C_BLU], [34, 117, 10.5, C_BLU], [66, 117, 10.5, C_BLU]],
  9: [[24, 46, 11, C_GRN], [50, 46, 11, C_GRN], [76, 46, 11, C_GRN], [24, 80, 11, C_RED], [50, 80, 11, C_RED], [76, 80, 11, C_RED], [24, 114, 11, C_BLU], [50, 114, 11, C_BLU], [76, 114, 11, C_BLU]],
};

function stick(x, y, color, h = 30) {
  const w = 7;
  return `<g fill="${color}"><rect x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" rx="3.5"/>`
    + `<rect x="${x - w / 2 - 1.5}" y="${y - 2}" width="${w + 3}" height="4" rx="2" fill="#fff" stroke="${color}" stroke-width="1.5"/></g>`;
}

const STICKS = {
  2: [[50, 56], [50, 106]],
  3: [[50, 56], [32, 106], [68, 106]],
  4: [[34, 56], [66, 56], [34, 106], [66, 106]],
  5: [[28, 52, C_GRN], [72, 52, C_GRN], [50, 81, C_RED], [28, 110, C_GRN], [72, 110, C_GRN]],
  6: [[25, 58], [50, 58], [75, 58], [25, 106], [50, 106], [75, 106]],
  7: [[50, 46, C_RED], [25, 82], [50, 82], [75, 82], [25, 116], [50, 116], [75, 116]],
  8: [[22, 58], [41, 58], [59, 58], [78, 58], [22, 106], [41, 106], [59, 106], [78, 106]],
  9: [[25, 48], [50, 48, C_RED], [75, 48], [25, 82], [50, 82, C_RED], [75, 82], [25, 116], [50, 116, C_RED], [75, 116]],
};

// One bamboo: a little green bird, as on most sets.
const BIRD = `<g transform="translate(50 82)">
  <path d="M-30 18 C-18 2 -4 -8 12 -10 C24 -12 30 -22 28 -32 C36 -26 36 -14 28 -6 C40 -4 44 6 38 14 C26 26 0 28 -30 18Z" fill="${C_GRN}"/>
  <path d="M-30 18 C-38 26 -40 36 -36 44 M-26 20 C-28 32 -24 40 -18 44 M-22 22 C-18 32 -12 38 -4 40" stroke="${C_RED}" stroke-width="4" fill="none" stroke-linecap="round"/>
  <circle cx="26" cy="-24" r="3" fill="#fff"/><path d="M33 -28 L42 -27 L34 -22Z" fill="${C_RED}"/>
  <path d="M-4 -4 C2 6 12 8 22 2" stroke="${C_BLU}" stroke-width="4" fill="none" stroke-linecap="round"/></g>`;

const FLOWER_SVG = (petal) => `<g transform="translate(50 84)">
  <path d="M0 44 C-2 26 2 14 0 6" stroke="${C_GRN}" stroke-width="4" fill="none"/>
  <path d="M0 30 C-14 24 -20 30 -22 36 C-12 38 -4 36 0 30Z M0 24 C12 16 20 20 22 26 C12 30 4 30 0 24Z" fill="${C_GRN}"/>
  ${[0, 72, 144, 216, 288].map((a) => `<ellipse cx="0" cy="-14" rx="8" ry="14" fill="${petal}" transform="rotate(${a})"/>`).join('')}
  <circle r="7" fill="#f2c230"/></g>`;

function tileSvg(k) {
  let body = '';
  if (k < 9) {
    body = corner(k + 1)
      + `<text x="54" y="70" font-size="40" text-anchor="middle" ${HAN_FONT} fill="${C_BLU}">${CN_NUM[k]}</text>`
      + `<text x="54" y="120" font-size="44" text-anchor="middle" ${HAN_FONT} fill="${C_RED}">萬</text>`;
  } else if (k < 18) {
    const n = k - 8;
    body = corner(n) + DOTS[n].map(([x, y, r, c]) => dot(x, y, r, c)).join('');
  } else if (k < 27) {
    const n = k - 17;
    body = corner(n) + (n === 1 ? BIRD : STICKS[n].map(([x, y, c]) => stick(x, y, c || C_GRN, n >= 6 ? 26 : 32)).join(''));
  } else if (k < 31) {
    body = corner('ESWN'[k - 27])
      + `<text x="52" y="104" font-size="62" text-anchor="middle" ${HAN_FONT} fill="${C_BLU}">${WINDS[k - 27]}</text>`;
  } else if (k === 31) {
    body = corner('R') + `<text x="52" y="106" font-size="66" text-anchor="middle" ${HAN_FONT} fill="${C_RED}">中</text>`;
  } else if (k === 32) {
    body = corner('G', C_GRN) + `<text x="52" y="106" font-size="62" text-anchor="middle" ${HAN_FONT} fill="${C_GRN}">發</text>`;
  } else if (k === 33) {
    body = `<rect x="24" y="30" width="52" height="80" rx="5" fill="none" stroke="${C_BLU}" stroke-width="6"/>`
      + `<rect x="33" y="40" width="34" height="60" rx="3" fill="none" stroke="${C_BLU}" stroke-width="3"/>`;
  } else {
    const n = ((k - 34) % 4) + 1;
    const flower = k < 38;
    body = corner(n) + `<text x="93" y="26" font-size="20" text-anchor="end" ${HAN_FONT} fill="${flower ? '#a8326b' : '#b35c00'}">${flower ? FLOWERS[n - 1] : SEASONS[n - 1]}</text>`
      + FLOWER_SVG(flower ? '#d23f7c' : '#e0782a');
  }
  return `<svg xmlns="${SVGNS}" viewBox="0 0 100 136" aria-hidden="true" focusable="false">${body}</svg>`;
}

function tile(k, opts = {}) {
  const cls = ['tile'];
  if (opts.size) cls.push(opts.size);
  if (opts.back || k == null) {
    return h('span', { class: [...cls, 'back'].join(' '), 'aria-label': 'hidden tile' });
  }
  if (opts.selected) cls.push('selected');
  if (opts.drawn) cls.push('drawn');
  if (opts.claimable) cls.push('claimable');
  if (opts.dim) cls.push('dim');
  if (opts.onclick) cls.push('clickable');
  const el = h('span', {
    class: cls.join(' '),
    title: tileLabel(k),
    'aria-label': tileLabel(k),
    role: opts.onclick ? 'button' : 'img',
    tabindex: opts.onclick ? '0' : null,
    onclick: opts.onclick,
    onkeydown: opts.onclick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); opts.onclick(); } } : null,
  });
  el.innerHTML = tileSvg(k);
  return el;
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
    if (msg.t === 'hello') {
      state.rules = msg.rules;
      if (msg.access) state.access = msg.access;
      state.inviteUrl = msg.inviteUrl || '';
      if (pendingCode) { send({ t: 'joinCode', code: pendingCode }); clearPendingCode(); }
    }
    if (msg.t === 'lobby') { state.lobby = msg.tables; if (!state.table && state.view === 'lobby') render(); }
    if (msg.t === 'table') {
      const prevPhase = state.table?.hand?.phase;
      const prevKey = moveKey(state.table);
      state.table = msg.table;
      const key = moveKey(msg.table);
      if (key && key !== prevKey) alertMyMove();
      document.title = key ? '● Your move · Mahjong House' : 'Mahjong House';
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

// Identifies "it is my move now" (my turn or a claim I can make), so we alert once per move.
function moveKey(t) {
  const o = t?.hand?.options;
  if (!o || t.hand.phase === 'ended') return null;
  if (o.kind === 'turn' && t.hand.players[t.mySeat]?.locked && !o.win) return null; // thrown for you
  return `${t.hand.handNumber}:${t.hand.wallRemaining}:${o.kind}:${o.tile ?? ''}`;
}

let audioCtx = null;
// Browsers only allow sound after the player has touched the page once.
window.addEventListener('pointerdown', () => {
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume?.(); } catch {}
}, { once: false, passive: true });

function alertMyMove() {
  try {
    if (audioCtx && state.sound !== false) {
      const now = audioCtx.currentTime;
      for (const [f, at] of [[880, 0], [1320, 0.12]]) {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, now + at);
        g.gain.exponentialRampToValueAtTime(0.15, now + at + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.25);
        o.connect(g).connect(audioCtx.destination);
        o.start(now + at); o.stop(now + at + 0.3);
      }
    }
  } catch {}
  try { navigator.vibrate?.([80, 60, 80]); } catch {}
  // If your hand is off screen, bring it into view.
  requestAnimationFrame(() => {
    const area = document.querySelector('.me-area');
    if (!area) return;
    const r = area.getBoundingClientRect();
    const vis = state.viewport ? { top: state.viewport.top, bottom: state.viewport.top + state.viewport.height } : { top: 0, bottom: window.innerHeight };
    const absTop = r.top + window.scrollY;
    if (absTop + 60 > vis.bottom || absTop + r.height < vis.top + 60) area.scrollIntoView({ block: 'end', behavior: 'smooth' });
  });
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
  // Don't rebuild the screen under a tile the player is dragging; catch up on drop.
  if (state.dragging) { state.pendingRender = true; return; }
  state.pendingRender = false;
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
  document.getElementById('nav-admin').hidden = !state.user?.isAdmin;
  for (const b of document.querySelectorAll('#nav [data-view]')) b.classList.toggle('active', b.dataset.view === state.view && !(state.table && state.view === 'lobby'));
  $app.replaceChildren();
  if (!state.user) return $app.append(authView());
  // After the studio reset their password, members must choose their own first.
  if (state.user.mustChangePassword) return $app.append(passwordForm({ forced: true }));
  if (state.view === 'leaderboard') return $app.append(leaderboardView());
  if (state.view === 'rules') return $app.append(rulesView());
  if (state.view === 'profile') return $app.append(profileView());
  if (state.view === 'admin' && state.user.isAdmin) return $app.append(adminView());
  if (state.table) return $app.append(state.table.status === 'playing' ? tableView(state.table) : waitingRoom(state.table));
  $app.append(lobbyView());
}

function authView() {
  let mode = 'login';
  const err = h('p', { class: 'form-error', role: 'alert' });
  const user = h('input', { name: 'username', autocomplete: 'username', required: true, maxlength: '16', placeholder: 'e.g. jade_dragon' });
  const pass = h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true, minlength: '6' });
  const fullName = h('input', { name: 'name', autocomplete: 'name', maxlength: '80', placeholder: 'e.g. Amna Khan' });
  const phone = h('input', { name: 'tel', type: 'tel', autocomplete: 'tel', maxlength: '30', placeholder: '+92 300 1234567' });
  const email = h('input', { name: 'email', type: 'email', autocomplete: 'email', maxlength: '120', placeholder: 'you@example.com' });
  const extra = h('div', { class: 'signup-extra', hidden: true },
    h('label', {}, 'Full name', fullName),
    h('label', {}, 'Phone / WhatsApp', phone),
    h('label', {}, 'Email', email));
  const submit = h('button', { type: 'submit', class: 'primary' }, 'Sign in');
  const switcher = h('button', { type: 'button', class: 'link' }, 'New here? Create an account');
  switcher.onclick = () => {
    mode = mode === 'login' ? 'register' : 'login';
    submit.textContent = mode === 'login' ? 'Sign in' : 'Create account';
    switcher.textContent = mode === 'login' ? 'New here? Create an account' : 'Have an account? Sign in';
    pass.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    extra.hidden = mode === 'login';
    for (const i of [fullName, phone, email]) i.required = mode !== 'login';
    err.textContent = '';
  };
  const form = h('form', { class: 'card auth' },
    h('h1', {}, 'Play Taiwanese mahjong live'),
    h('p', { class: 'muted' }, '16-tile hands, the house scoring card, and a leaderboard for your group.'),
    h('label', {}, 'Username', user),
    h('label', {}, 'Password', pass),
    extra,
    err, submit, switcher);
  form.onsubmit = async (e) => {
    e.preventDefault();
    err.textContent = '';
    try {
      const { user: u } = await api(mode === 'login' ? '/api/login' : '/api/register', {
        username: user.value, password: pass.value, fullName: fullName.value, phone: phone.value, email: email.value,
      });
      const meInfo = await api('/api/me');
      state.typedPassword = pass.value; // only kept in memory, to fill in "current password" if a change is required
      state.user = meInfo.user;
      state.access = meInfo.access;
      void u;
      connect();
      render();
    } catch (ex) {
      err.textContent = ex.message;
    }
  };
  return h('section', { class: 'center' }, form);
}

function lobbyView() {
  const code = h('input', {
    class: 'code-input', placeholder: 'ABCDE', maxlength: '5', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Table code',
    oninput: (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); },
  });
  const joinForm = h('form', { class: 'card join-code' },
    h('h2', {}, 'Join a friend\'s table'),
    h('p', { class: 'muted small' }, 'Type the 5-letter code your friend shared.'),
    h('div', { class: 'join-row' }, code, h('button', { class: 'primary', type: 'submit' }, 'Join')));
  joinForm.onsubmit = (e) => {
    e.preventDefault();
    if (code.value.length < 5) return toast('Table codes have 5 letters and numbers.');
    send({ t: 'joinCode', code: code.value });
  };

  const name = h('input', { placeholder: `${state.user.username}'s table`, maxlength: '40' });
  const rounds = h('select', {}, h('option', { value: '1' }, 'East round only (shorter)'), h('option', { value: '4' }, 'Full game (all four winds)'));
  const priv = h('input', { type: 'checkbox', checked: true });
  const turn = turnSelect(30);
  const create = h('form', { class: 'card create' },
    h('h2', {}, 'Start a table'),
    h('label', {}, 'Table name', name),
    h('label', {}, 'Length', rounds),
    h('label', {}, 'Time per turn', turn),
    h('label', { class: 'check' }, priv, h('span', {}, 'Private: only friends with the code can join')),
    h('button', { class: 'primary', type: 'submit' }, 'Create table'));
  create.onsubmit = (e) => { e.preventDefault(); send({ t: 'createTable', name: name.value.trim(), rounds: Number(rounds.value), private: priv.checked, turnSeconds: Number(turn.value) }); };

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
    : h('p', { class: 'muted empty' }, 'No public tables right now. Start a table and share its code with friends.');

  return h('section', { class: 'lobby' },
    h('div', { class: 'lobby-side' }, membershipCard(), joinForm, create),
    h('div', {}, h('h2', {}, 'Public tables'), list));
}

function turnSelect(current) {
  const sel = h('select', {}, [15, 20, 30, 45, 60].map((s) => h('option', { value: String(s) }, s === 60 ? '1 minute' : `${s} seconds`)));
  sel.value = String([15, 20, 30, 45, 60].includes(current) ? current : 30);
  return sel;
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
    codeBox(t),
    isHost ? h('label', { class: 'turn-setting' }, 'Time per turn ', (() => {
      const sel = turnSelect(t.turnSeconds);
      sel.onchange = () => send({ t: 'setTurnSeconds', seconds: Number(sel.value) });
      return sel;
    })()) : null,
    h('p', { class: 'muted' }, `${t.rounds === 4 ? 'Full game (four winds)' : 'East round only'} · ${t.turnSeconds || 30}s per turn · minimum to win ${state.rules?.minimumByRound?.join(' / ') || '20 / 22 / 24 / 26'} by round`),
    h('ul', { class: 'seat-list' }, seats),
    hasBots || open ? h('p', { class: 'muted small' }, 'Tables with bots are unranked. Fill every seat with people to count toward the leaderboard.') : null,
    h('div', { class: 'row' },
      isHost && open ? h('button', { onclick: () => send({ t: 'addBot', tableId: t.id }) }, 'Add bot') : null,
      isHost ? h('button', { class: 'primary', disabled: open > 0, onclick: () => send({ t: 'start' }) }, t.final ? 'Play again' : 'Start game') : h('span', { class: 'muted' }, 'Waiting for the host to start…'),
      h('button', { class: 'ghost', onclick: () => send({ t: 'leave' }) }, 'Leave table')),
    chatBox(t)));
}

const fmtDate = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

function membershipCard() {
  const a = state.access;
  if (!a?.required) return null;
  const daysLeft = a.active ? Math.ceil((a.until - Date.now()) / 86400000) : 0;
  const input = h('input', {
    class: 'code-input access', placeholder: 'XXXX-XXXX', maxlength: '9', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Access code',
    oninput: (e) => {
      const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      e.target.value = raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
    },
  });
  const form = h('form', { class: 'join-row' }, input, h('button', { class: 'primary', type: 'submit' }, 'Unlock'));
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const { access, added } = await api('/api/redeem', { code: input.value });
      state.access = access;
      toast(`Welcome! ${added} days added. Member until ${fmtDate(access.until)}.`, 'ok');
      render();
    } catch (ex) { toast(ex.message); }
  };
  if (a.active) {
    return h('div', { class: `card member ${daysLeft <= 5 ? 'soon' : ''}` },
      h('div', {}, h('strong', {}, 'Member'), h('span', { class: 'muted small' }, ` until ${fmtDate(a.until)}${daysLeft <= 5 ? ` (${daysLeft} day${daysLeft === 1 ? '' : 's'} left)` : ''}`)),
      daysLeft <= 5 ? h('details', {}, h('summary', {}, 'Renew with a new code'), form) : null);
  }
  return h('div', { class: 'card member locked' },
    h('h2', {}, 'Unlock play with friends'),
    h('p', { class: 'small' }, 'You can practise against bots for free. To play with friends and appear on the leaderboard, get a membership at the studio and enter your access code here.'),
    form);
}

function inviteLink(code) {
  const base = state.inviteUrl || `${location.origin}/`;
  return `${base}${base.includes('?') ? '&' : '?'}table=${code}`;
}

async function shareTable(t) {
  const url = inviteLink(t.code);
  const text = `Join my mahjong table "${t.name}". Code: ${t.code}`;
  try {
    if (navigator.share) { await navigator.share({ title: 'Play mahjong with me', text, url }); return; }
  } catch (e) { if (e?.name === 'AbortError') return; }
  try {
    await navigator.clipboard.writeText(`${text}\n${url}`);
    toast('Invite copied. Paste it into WhatsApp or a message.', 'ok');
  } catch {
    prompt('Copy this invite:', `${text} ${url}`);
  }
}

function codeBox(t, compact = false) {
  if (!t.code) return null;
  return h('div', { class: `code-box ${compact ? 'compact' : ''}` },
    h('span', { class: 'code-label' }, 'Table code'),
    h('span', { class: 'code', 'aria-label': `Table code ${t.code.split('').join(' ')}` }, t.code),
    h('button', { class: compact ? 'small' : 'primary', onclick: () => shareTable(t) }, compact ? 'Invite' : 'Invite friends'),
    compact ? null : h('span', { class: 'muted small' }, t.status === 'playing' ? 'Friends can take over a bot seat with this code.' : 'Friends enter this code under "Join a friend\'s table". Bots can fill the rest; friends can still take a bot\'s seat after you start.'));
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
    const count = pos === 'me' ? null : h('span', { class: 'count' }, `${p.concealed ? p.concealed.length : p.concealedCount} tiles`);
    return h('div', { class: `player ${pos} ${active ? 'active' : ''}` },
      h('div', { class: 'nameplate' },
        h('span', { class: 'wind-badge', title: `${WIND_EN[p.seatWind]} seat` }, WINDS[p.seatWind]),
        h('span', { class: 'pname' }, s.name),
        hv.dealer === seat ? h('span', { class: 'badge dealer', title: 'Dealer' }, 'Dealer') : null,
        s.bot ? h('span', { class: 'badge hide-narrow' }, 'Bot') : null,
        s.away ? h('span', { class: 'badge warn', title: 'Away: a bot is playing for them' }, h('span', { class: 'hide-narrow' }, 'Away · bot covering'), h('span', { class: 'show-narrow' }, 'Away')) : null,
        p.closed ? h('span', { class: 'badge closed', title: 'Closed: one tile from winning, hand locked' }, 'Closed') : null,
        h('span', { class: `score ${t.scores[seat] >= 0 ? 'pos' : 'neg'}` }, signed(t.scores[seat])),
        timerFor(t, seat)),
      count,
      p.flowers.length ? h('div', { class: 'flowers' }, p.flowers.map((f) => tile(f, { size: 'xs' }))) : null,
      h('div', { class: 'melds' }, p.melds.map(meldEl)),
      hidden);
  };

  // One shared pile of discards, oldest first; the newest is highlighted.
  const all = hv.players.flatMap((p, seat) => p.discards.map((d, i) => ({ ...d, seat, n: d.n ?? i * 4 + seat })))
    .filter((d) => !d.claimed)
    .sort((a, b) => a.n - b.n);
  const newest = all[all.length - 1];
  const pondTiles = h('div', { class: 'discards shared' }, all.map((d) => {
    const isNewest = d === newest;
    const el = tile(d.tile, { size: 'xs', claimable: isNewest && hv.claim?.source === 'discard' });
    if (isNewest) el.classList.add('newest');
    el.title = `${tileLabel(d.tile)}, thrown by ${d.seat === me ? 'you' : t.seats[d.seat].name}`;
    return el;
  }));
  const lastThrow = newest ? h('div', { class: 'last-throw' },
    h('span', {}, newest.seat === me ? 'You threw' : `${t.seats[newest.seat].name} threw`), tile(newest.tile, { size: 'sm' })) : null;

  const turnName = hv.phase === 'turn' ? (hv.turn === me ? 'Your turn' : `${t.seats[hv.turn].name}'s turn`) : hv.phase === 'claim' ? 'Waiting for claims' : '';
  const center = h('div', { class: 'center-info' },
    h('div', { class: 'round' }, `${hv.roundWindName} round · Hand ${hv.handNumber}`),
    turnName ? h('div', { class: `turn-now ${hv.turn === me && hv.phase === 'turn' ? 'mine' : ''}` }, turnName) : null,
    h('div', { class: 'wall' }, `${hv.wallRemaining} tiles left`),
    h('div', { class: 'minimum' }, `Minimum ${hv.minimum} to win`),
    t.ranked ? h('span', { class: 'badge ok' }, 'Ranked') : h('span', { class: 'badge' }, 'Unranked'));

  const board = h('div', { class: 'board' },
    playerPanel(rel(2), 'across'),
    playerPanel(rel(3), 'left'),
    h('div', { class: 'pond' }, center, lastThrow, pondTiles),
    playerPanel(rel(1), 'right'));

  return h('section', { class: 'table-wrap' },
    h('div', { class: 'table-main' },
      h('div', { class: 'table-head' },
        h('strong', {}, t.name),
        h('span', { class: 'muted small hide-narrow' }, `${t.rounds === 4 ? 'Full game' : 'East round'} · ${t.handsPlayed} hand${t.handsPlayed === 1 ? '' : 's'} played`),
        t.seats.some((s) => s.bot) ? codeBox(t, true) : null,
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

/**
 * Keep the player's own tile arrangement across updates: tiles they still hold stay
 * where they put them; new tiles go next to a matching tile, or at the end.
 */
function arrange(order, held) {
  const left = new Map();
  for (const k of held) left.set(k, (left.get(k) || 0) + 1);
  const out = [];
  for (const k of order) {
    if (left.get(k) > 0) { out.push(k); left.set(k, left.get(k) - 1); }
  }
  for (const k of held) {
    if (!(left.get(k) > 0)) continue;
    left.set(k, left.get(k) - 1);
    const at = out.lastIndexOf(k);
    if (at >= 0) out.splice(at + 1, 0, k); else out.push(k);
  }
  return out;
}

function removeOne(list, k) {
  const i = list.lastIndexOf(k);
  if (i >= 0) list.splice(i, 1);
  return list;
}

function myArea(t, hv, me, opts) {
  const p = hv.players[me];
  const myTurn = opts?.kind === 'turn';
  const drawn = hv.lastDrawTile;
  const handKey = `${t.id}:${hv.handNumber}:${t.handsPlayed}`;
  if (state.orderHand !== handKey) { state.orderHand = handKey; state.order = []; state.drawnMerged = null; }
  const drawKey = `${handKey}:${hv.wallRemaining}`;
  const separate = myTurn && drawn != null && state.drawnMerged !== drawKey;
  const held = p.concealed.slice();
  if (separate) removeOne(held, drawn);
  const hand = arrange(state.order, held);
  state.order = hand.slice();
  const drawnTile = separate ? drawn : null;

  const onTile = (k) => (myTurn && (!p.locked || k === drawn) ? () => {
    if (state.selected === k) { act({ type: 'discard', tile: k }); state.selected = null; return; }
    state.selected = k;
    render();
  } : null);

  const tiles = h('div', { class: 'my-tiles' },
    hand.map((k, i) => {
      const el = tile(k, { onclick: onTile(k), selected: myTurn && state.selected === k });
      el.dataset.index = i;
      return el;
    }),
    drawnTile != null ? h('span', { class: 'gap' }) : null,
    drawnTile != null ? tile(drawnTile, { onclick: onTile(drawnTile), selected: state.selected === drawnTile, drawn: true }) : null);
  enableDrag(tiles, { drawKey, drawnTile });

  const sortBtn = h('button', { class: 'ghost small', title: 'Put your tiles back in suit order', onclick: () => { state.order = []; render(); } }, 'Sort');

  const actions = h('div', { class: 'actions' });
  if (myTurn) {
    if (opts.win) actions.append(h('button', { class: 'win', onclick: () => act({ type: 'win' }) }, `Mah Jong! (${opts.win.total} pts)`));
    if (opts.canClose) {
      actions.append(h('button', {
        class: 'close-btn',
        title: 'Announce you are one tile from winning: +5 points, but your hand is locked',
        onclick: () => {
          const ready = opts.readyDiscards?.length > 0;
          const msg = ready
            ? 'Close your hand? You get 5 extra points if you win, but after this discard your hand is locked: every tile you draw is thrown unless it wins, and you can\'t pong or sheung.'
            : 'Your hand is not one tile from winning yet. If you close now your hand is locked and you may not be able to win. Close anyway?';
          if (confirm(msg)) act({ type: 'close' });
        },
      }, 'Close (+5)'));
    }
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

  // A clear prompt when it's your move; the game can move quickly.
  let banner = null;
  if (myTurn) {
    banner = h('div', { class: 'your-turn' },
      h('strong', {}, 'Your turn'),
      h('span', {}, p.locked ? (opts.win ? 'Your tile wins! Call Mah Jong.' : 'Hand closed: your tile is thrown for you.')
        : p.closed ? 'You closed: pick your last free discard.'
          : state.selected == null ? 'Tap a tile to throw, tap again to confirm.' : 'Tap it again or press Discard.'),
      timerFor(t, me));
  } else if (opts?.kind === 'claim') {
    const what = [opts.win && 'Mah Jong', opts.gong && 'Gong', opts.pong && 'Pong', opts.chows?.length && 'Sheung'].filter(Boolean).join(' / ');
    banner = h('div', { class: 'your-turn claim' }, h('strong', {}, `${what}?`), h('span', {}, `${t.seats[opts.from].name} threw ${tileLabel(opts.tile)}`), timerFor(t, me));
  }

  return h('div', { class: `me-area ${myTurn || opts?.kind === 'claim' ? 'my-move' : ''}` },
    banner,
    h('div', { class: 'me-head' },
      h('span', { class: 'wind-badge' }, WINDS[p.seatWind]),
      h('strong', {}, 'You'),
      hv.dealer === me ? h('span', { class: 'badge dealer' }, 'Dealer') : null,
      p.closed ? h('span', { class: 'badge closed' }, p.locked ? 'Closed · locked' : 'Closed') : null,
      h('span', { class: `score ${t.scores[me] >= 0 ? 'pos' : 'neg'}` }, signed(t.scores[me])),
      banner ? null : timerFor(t, me),
      p.flowers.length ? h('span', { class: 'flowers inline' }, p.flowers.map((f) => tile(f, { size: 'xs' }))) : null,
      h('span', { class: 'melds inline' }, p.melds.map(meldEl)),
      sortBtn),
    state.hasDragged ? null : h('p', { class: 'drag-hint muted small' }, 'Tip: drag tiles to rearrange your hand.'),
    tiles,
    actions);
}

/**
 * Drag tiles within the hand to rearrange them (mouse and touch). A short press
 * without moving is still a tap, which selects or discards as before.
 */
function enableDrag(container, { drawKey, drawnTile }) {
  let drag = null;

  const tilesIn = () => [...container.querySelectorAll('.tile[data-index]')].filter((el) => el !== drag?.el);

  // Where the dragged tile would land: before the tile under the pointer's row and position.
  const dropIndex = (x, y) => {
    const els = tilesIn();
    if (!els.length) return 0;
    let best = null;
    for (const el of els) {
      const r = el.getBoundingClientRect();
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const dx = Math.abs(x - (r.left + r.width / 2));
      const score = dy * 4 + dx;
      if (!best || score < best.score) best = { el, r, score };
    }
    const i = Number(best.el.dataset.index);
    return x > best.r.left + best.r.width / 2 ? i + 1 : i;
  };

  container.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.tile');
    if (!el || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const fromDrawn = el.classList.contains('drawn');
    if (el.dataset.index === undefined && !fromDrawn) return;
    drag = { el, fromDrawn, startX: e.clientX, startY: e.clientY, moved: false, id: e.pointerId, marker: null, ghost: null, to: null };
  });

  container.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 8) return;
      drag.moved = true;
      state.dragging = true;
      try { container.setPointerCapture(e.pointerId); } catch {}
      const r = drag.el.getBoundingClientRect();
      drag.offX = drag.startX - r.left;
      drag.offY = drag.startY - r.top;
      drag.ghost = drag.el.cloneNode(true);
      drag.ghost.classList.add('drag-ghost');
      drag.ghost.style.width = `${r.width}px`;
      drag.ghost.style.height = `${r.height}px`;
      document.body.append(drag.ghost);
      drag.el.classList.add('drag-source');
      drag.marker = h('span', { class: 'drop-marker' });
    }
    e.preventDefault();
    drag.ghost.style.transform = `translate(${e.clientX - drag.offX}px, ${e.clientY - drag.offY}px)`;
    drag.to = dropIndex(e.clientX, e.clientY);
    const els = tilesIn();
    const before = els.find((el) => Number(el.dataset.index) >= drag.to);
    if (before) container.insertBefore(drag.marker, before);
    else if (els.length) els[els.length - 1].after(drag.marker);
    else container.prepend(drag.marker);
  });

  const finish = (e, cancelled) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.moved) return; // a plain tap: the tile's click handler does the rest
    d.ghost?.remove();
    d.marker?.remove();
    d.el.classList.remove('drag-source');
    state.dragging = false;
    // Swallow the click that follows a drag so it doesn't select the tile.
    const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    container.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => container.removeEventListener('click', stop, { capture: true }), 50);
    if (!cancelled && d.to != null) {
      const order = state.order.slice();
      let to = d.to;
      if (d.fromDrawn) {
        state.drawnMerged = drawKey;
        order.splice(to, 0, drawnTile);
      } else {
        const from = Number(d.el.dataset.index);
        const [k] = order.splice(from, 1);
        if (to > from) to -= 1;
        order.splice(to, 0, k);
      }
      state.order = order;
      state.hasDragged = true;
    }
    render();
  };
  container.addEventListener('pointerup', (e) => finish(e, false));
  container.addEventListener('pointercancel', (e) => finish(e, true));
}

function handResult(t, hv) {
  const r = hv.result;
  const iAmReady = t.ready.includes(t.mySeat);
  const readyBtn = h('button', { class: 'primary', disabled: iAmReady, onclick: () => act({ type: 'ready' }) },
    iAmReady ? 'Waiting for the others…' : 'Ready for the next hand');
  // Who still needs to press Ready (bots and players who stepped away don't count).
  const people = t.seats.map((s, i) => ({ s, i })).filter(({ s }) => !s.bot && !s.away);
  const readyList = h('div', { class: 'ready-list' }, people.map(({ s, i }) =>
    h('span', { class: `ready-chip ${t.ready.includes(i) ? 'yes' : ''}` }, t.ready.includes(i) ? '✓ ' : '… ', i === t.mySeat ? 'You' : s.name)));
  const countdown = h('span', { class: 'muted small' });
  const tick = () => {
    if (!t.nextHandAt) return;
    const left = Math.max(0, Math.ceil((t.nextHandAt - (Date.now() + state.clockSkew)) / 1000));
    // Only mention the fallback near the end, so nobody feels rushed while reading the score.
    countdown.textContent = left <= 60 ? `Starting anyway in ${left}s` : '';
    if (left > 0 && countdown.isConnected) setTimeout(tick, 500);
  };
  tick();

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
        h('span', { class: 'concealed-run' }, (() => {
          let marked = false; // highlight one copy of the winning tile, not every copy
          return wp.concealed.map((k) => { const sel = !marked && k === r.winTile; if (sel) marked = true; return tile(k, { size: 'sm', selected: sel }); });
        })()),
        wp.flowers.length ? h('span', { class: 'flowers inline' }, wp.flowers.map((f) => tile(f, { size: 'xs' }))) : null),
      h('table', { class: 'breakdown' },
        h('tbody', {}, r.score.items.map((i) => h('tr', {}, h('td', {}, i.label), h('td', { class: 'num' }, i.points)))),
        h('tfoot', {}, h('tr', {}, h('td', {}, 'Total'), h('td', { class: 'num' }, r.score.total)))));
  }
  const pays = hv.payments.length ? h('ul', { class: 'payments' }, hv.payments.map((p) => h('li', {}, `${t.seats[p.from].name} → ${t.seats[p.to].name}: ${p.amount} (${p.reason})`))) : null;
  const net = h('div', { class: 'net' }, t.seats.map((s, i) => h('span', {}, `${s.name} `, h('b', { class: hv.net[i] >= 0 ? 'pos' : 'neg' }, signed(hv.net[i])))));
  const reveal = h('details', { class: 'reveal' }, h('summary', {}, 'Show everyone\'s hands'),
    hv.players.map((p, i) => h('div', { class: 'reveal-row' }, h('b', {}, t.seats[i].name), p.melds.map(meldEl), (p.concealed || []).map((k) => tile(k, { size: 'xs' })))));
  const card = h('div', { class: 'card result' }, body, net, pays, reveal, h('div', { class: 'row' }, readyBtn, readyList, countdown));
  const key = `${t.id}:${t.handsPlayed}`;
  if (state.shownResult !== key) {
    state.shownResult = key;
    requestAnimationFrame(() => card.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  }
  return h('div', { class: 'overlay' }, card);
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

function passwordForm({ forced = false } = {}) {
  const current = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const next = h('input', { type: 'password', autocomplete: 'new-password', minlength: '6', required: true });
  const again = h('input', { type: 'password', autocomplete: 'new-password', minlength: '6', required: true });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const knowCurrent = forced && state.typedPassword;
  if (knowCurrent) current.value = state.typedPassword;
  const form = h('form', { class: forced ? 'card auth' : 'pw-form' },
    h('h2', {}, forced ? 'Choose a new password' : 'Change password'),
    forced ? h('p', { class: 'muted small' }, 'You signed in with a temporary password from the studio. Pick your own password to continue.') : null,
    knowCurrent ? null : h('label', {}, forced ? 'Temporary password' : 'Current password', current),
    h('label', {}, 'New password (at least 6 characters)', next),
    h('label', {}, 'New password again', again),
    err,
    h('button', { class: 'primary', type: 'submit' }, 'Save new password'));
  form.onsubmit = async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (next.value !== again.value) { err.textContent = 'The two new passwords don\'t match.'; return; }
    try {
      await api('/api/password', { current: current.value, next: next.value });
      state.typedPassword = null;
      state.user.mustChangePassword = false;
      toast('Password changed.', 'ok');
      if (forced) render();
      else { current.value = next.value = again.value = ''; }
    } catch (ex) { err.textContent = ex.message; }
  };
  return forced ? h('div', { class: 'center' }, form) : form;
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
        h('td', { class: `num ${r.score >= 0 ? 'pos' : 'neg'}` }, signed(r.score)), h('td', {}, r.ranked ? 'Ranked' : 'Unranked'))))) : h('p', { class: 'muted' }, 'Nothing yet.'),
      passwordForm());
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

// ---------- admin: members and access codes ----------

function adminView() {
  const wrap = h('section', { class: 'card wide admin' });
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  const body = h('div', {});
  const show = (which) => {
    state.adminTab = which;
    for (const b of tabs.children) b.classList.toggle('active', b.dataset.tab === which);
    body.replaceChildren(which === 'codes' ? adminCodes() : adminMembers());
  };
  for (const [k, label] of [['members', 'Members'], ['codes', 'Access codes']]) tabs.append(h('button', { 'data-tab': k, role: 'tab', onclick: () => show(k) }, label));
  wrap.append(h('h2', {}, 'Studio admin'), tabs, body);
  show(state.adminTab || 'members');
  return wrap;
}

function adminMembers() {
  const box = h('div', {}, h('p', { class: 'muted' }, 'Loading…'));
  const search = h('input', { type: 'search', placeholder: 'Search name, username, phone or email', class: 'admin-search' });
  const filter = h('select', {}, h('option', { value: 'all' }, 'Everyone'), h('option', { value: 'active' }, 'Paid up'), h('option', { value: 'expiring' }, 'Ending within 7 days'), h('option', { value: 'unpaid' }, 'Not paid / expired'));
  let data = null;
  const tableEl = h('div', { class: 'admin-table' });
  const draw = () => {
    const now = data.now;
    const q = search.value.trim().toLowerCase();
    const rows = data.members.filter((m) => {
      const active = m.access_until > now;
      if (filter.value === 'active' && !active) return false;
      if (filter.value === 'unpaid' && active) return false;
      if (filter.value === 'expiring' && !(active && m.access_until - now < 7 * 86400000)) return false;
      return !q || [m.full_name, m.username, m.phone, m.email].some((v) => String(v || '').toLowerCase().includes(q));
    });
    const paid = data.members.filter((m) => m.access_until > now).length;
    tableEl.replaceChildren(
      h('p', { class: 'muted small' }, `${data.members.length} signed up · ${paid} paid up · showing ${rows.length}`),
      h('table', { class: 'board-table' },
        h('thead', {}, h('tr', {}, ['Name', 'Username', 'Phone', 'Email', 'Joined', 'Membership', ''].map((c) => h('th', {}, c)))),
        h('tbody', {}, rows.map((m) => {
          const active = m.access_until > now;
          const left = Math.ceil((m.access_until - now) / 86400000);
          const wa = String(m.phone || '').replace(/[^\d]/g, '');
          return h('tr', {},
            h('td', {}, m.full_name || '—'),
            h('td', {}, m.username),
            h('td', {}, m.phone ? h('a', { href: `https://wa.me/${wa}`, target: '_blank', rel: 'noopener' }, m.phone) : '—'),
            h('td', {}, m.email ? h('a', { href: `mailto:${m.email}` }, m.email) : '—'),
            h('td', {}, fmtDate(m.created_at)),
            h('td', {}, active ? h('span', { class: `badge ${left <= 7 ? 'warn' : 'ok'}` }, `Until ${fmtDate(m.access_until)}`) : h('span', { class: 'badge' }, m.access_until ? `Ended ${fmtDate(m.access_until)}` : 'Not paid')),
            h('td', { class: 'admin-actions' },
              h('button', { class: 'small', onclick: () => change(m, 30) }, '+30 days'),
              h('button', { class: 'small ghost', onclick: () => reset(m) }, 'Reset password'),
              active ? h('button', { class: 'small ghost', onclick: () => end(m) }, 'End') : null));
        }))));
  };
  const load = async () => {
    try { data = await api('/api/admin/members'); draw(); } catch (e) { box.replaceChildren(h('p', { class: 'form-error' }, e.message)); }
  };
  const change = async (m, days) => {
    try { await api('/api/admin/extend', { userId: m.id, days }); toast(`${days} days added for ${m.full_name || m.username}.`, 'ok'); load(); } catch (e) { toast(e.message); }
  };
  const notice = h('div', {});
  const reset = async (m) => {
    const who = m.full_name || m.username;
    if (!confirm(`Reset ${who}'s password? They'll be signed out and get a temporary password, then choose a new one when they sign in.`)) return;
    try {
      const r = await api('/api/admin/reset-password', { userId: m.id });
      const msg = `Hi ${m.full_name?.split(' ')[0] || m.username}, your mahjong password has been reset. Sign in with username ${r.username} and temporary password ${r.tempPassword}, then choose a new password.`;
      const wa = String(m.phone || '').replace(/[^\d]/g, '');
      notice.replaceChildren(h('div', { class: 'new-codes' },
        h('strong', {}, `Temporary password for ${who}`),
        h('div', { class: 'mono big' }, r.tempPassword),
        h('span', { class: 'muted small' }, `Username: ${r.username}. It works once: they'll be asked to pick their own password straight away.`),
        h('div', { class: 'row' },
          wa ? h('a', { class: 'button primary', href: `https://wa.me/${wa}?text=${encodeURIComponent(msg)}`, target: '_blank', rel: 'noopener' }, 'Send on WhatsApp') : null,
          h('button', { onclick: async () => { try { await navigator.clipboard.writeText(msg); toast('Message copied.', 'ok'); } catch { prompt('Copy:', msg); } } }, 'Copy message'))));
      notice.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (e) { toast(e.message); }
  };
  const end = async (m) => {
    if (!confirm(`End ${m.full_name || m.username}'s membership now? They'll be limited to practising against bots.`)) return;
    try { await api('/api/admin/end', { userId: m.id }); load(); } catch (e) { toast(e.message); }
  };
  const csv = () => {
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['Name', 'Username', 'Phone', 'Email', 'Joined', 'Paid until', 'Status'].join(',')];
    for (const m of data.members) {
      lines.push([m.full_name, m.username, m.phone, m.email, new Date(m.created_at).toISOString().slice(0, 10),
        m.access_until ? new Date(m.access_until).toISOString().slice(0, 10) : '', m.access_until > data.now ? 'Paid' : 'Not paid'].map(esc).join(','));
    }
    const a = h('a', { href: URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' })), download: `mahjong-members-${new Date().toISOString().slice(0, 10)}.csv` });
    document.body.append(a); a.click(); a.remove();
  };
  search.oninput = () => data && draw();
  filter.onchange = () => data && draw();
  box.replaceChildren(h('div', { class: 'row admin-tools' }, search, filter, h('button', { onclick: () => data && csv() }, 'Download list (CSV)')), notice, tableEl);
  load();
  return box;
}

function adminCodes() {
  const count = h('input', { type: 'number', min: '1', max: '50', value: '1' });
  const days = h('input', { type: 'number', min: '1', max: '366', value: '30' });
  const note = h('input', { maxlength: '80', placeholder: 'e.g. Amna, paid cash 16 Dec' });
  const out = h('div', {});
  const listEl = h('div', {}, h('p', { class: 'muted' }, 'Loading…'));
  const form = h('form', { class: 'admin-codes-form' },
    h('label', {}, 'How many codes', count),
    h('label', {}, 'Days each', days),
    h('label', { class: 'wide' }, 'Note (who paid, for your records)', note),
    h('button', { class: 'primary', type: 'submit' }, 'Create codes'));
  const loadList = async () => {
    try {
      const { codes } = await api('/api/admin/codes');
      listEl.replaceChildren(codes.length ? h('table', { class: 'board-table' },
        h('thead', {}, h('tr', {}, ['Code', 'Days', 'Note', 'Created', 'Used by'].map((c) => h('th', {}, c)))),
        h('tbody', {}, codes.map((c) => h('tr', {},
          h('td', { class: 'mono' }, c.code), h('td', {}, c.days), h('td', {}, c.note || ''), h('td', {}, fmtDate(c.created_at)),
          h('td', {}, c.used_at ? `${c.used_by_full || c.used_by_name} (${fmtDate(c.used_at)})` : h('span', { class: 'badge ok' }, 'Not used yet')))))) : h('p', { class: 'muted' }, 'No codes yet.'));
    } catch (e) { listEl.replaceChildren(h('p', { class: 'form-error' }, e.message)); }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api('/api/admin/codes', { count: Number(count.value), days: Number(days.value), note: note.value });
      const text = r.codes.join('\n');
      out.replaceChildren(h('div', { class: 'new-codes' },
        h('strong', {}, `New code${r.codes.length > 1 ? 's' : ''} (${r.days} days each). Each works once:`),
        h('div', { class: 'mono big' }, r.codes.map((c) => h('div', {}, c))),
        h('button', { onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Copied.', 'ok'); } catch { prompt('Copy:', text); } } }, 'Copy')));
      note.value = '';
      loadList();
    } catch (ex) { toast(ex.message); }
  };
  loadList();
  return h('div', {}, h('p', { class: 'muted small' }, 'When someone pays at the studio, create a code and give it to them. They enter it in the lobby after signing up. Each code adds its days to their membership and can only be used once.'),
    form, out, h('h3', {}, 'Recent codes'), listEl);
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
const embedded = (() => { try { return window.self !== window.top; } catch { return true; } })();
if (embedded) {
  document.body.classList.add('embedded');
  // Tell the store page how tall the game is, so the page grows with it instead of
  // showing a box that scrolls inside the page (awkward on phones).
  let lastH = 0;
  const report = () => {
    const hgt = Math.ceil(document.documentElement.scrollHeight);
    if (Math.abs(hgt - lastH) < 4) return;
    lastH = hgt;
    window.parent.postMessage({ type: 'mahjong-height', height: hgt }, '*');
  };
  new ResizeObserver(report).observe(document.body);
  window.addEventListener('load', report);
  // The store page tells us which part of the game is on screen, so messages
  // appear where the player is looking rather than at the bottom of a tall frame.
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.type !== 'mahjong-viewport' || typeof d.top !== 'number') return;
    state.viewport = { top: d.top, height: d.height };
    const t = document.getElementById('toast');
    const top = Math.max(0, Math.min(d.top + d.height - 90, document.documentElement.scrollHeight - 70));
    t.style.position = 'absolute';
    t.style.bottom = 'auto';
    t.style.top = `${top}px`;
  });
}

(async () => {
  try {
    const { user, access } = await api('/api/me');
    state.user = user;
    state.access = access;
    connect();
  } catch { /* not signed in */ }
  render();
})();
