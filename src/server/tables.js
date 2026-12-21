// Live tables: seating, turn timers, bots, reconnection and recording results.

import { Match, GameError } from '../engine/game.js';
import { botAction } from '../engine/bot.js';
import { DEFAULT_RULES } from '../engine/rules.js';

const BOT_NAMES = ['Lotus', 'Jade', 'Peony', 'Bamboo', 'Plum', 'Orchid', 'Willow', 'Pearl'];
// Table codes avoid look-alike characters (0/O, 1/I/L) so they are easy to read out.
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LEN = 5;
// Each table chooses its own turn time, up to a minute.
const TURN_MIN = 10;
const TURN_MAX = 60;
const clampTurn = (v, dflt) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(TURN_MAX, Math.max(TURN_MIN, n)) : dflt;
};

export class TableManager {
  /**
   * @param {object} o
   * @param {(userId:number, msg:object)=>void} o.sendTo
   * @param {(msg:object)=>void} o.broadcastLobby
   * @param {object} o.db
   * @param {object} o.config  {turnSeconds, claimSeconds, botDelayMs, nextHandSeconds, rankedWithBots, awaySeconds}
   */
  constructor({ sendTo, broadcastLobby, db, config }) {
    this.sendTo = sendTo;
    this.broadcastLobby = broadcastLobby;
    this.db = db;
    this.config = config;
    this.rules = config.rules || DEFAULT_RULES;
    this.tables = new Map();
    this.userTable = new Map(); // userId -> tableId
    this.online = new Set();
    this.nextId = 1;
  }

  // ---------- membership ----------

  hasAccess(userId) {
    return !this.config.membership || this.db.hasAccess(userId);
  }

  requireAccess(user, what) {
    if (!this.hasAccess(user.id)) {
      throw new GameError(`${what} needs a membership. Without one you can practise against bots: start a table and add bots. Enter your access code in the lobby once you've paid at the studio.`);
    }
  }

  // ---------- lobby ----------

  lobbyList() {
    return [...this.tables.values()].filter((t) => !t.private).map((t) => ({
      id: t.id,
      name: t.name,
      rounds: t.rounds,
      status: t.status,
      host: t.seats.find((s) => s && s.userId === t.hostId)?.name,
      seats: t.seats.map((s) => (s ? { name: s.name, bot: s.bot } : null)),
    }));
  }

  pushLobby() {
    this.broadcastLobby({ t: 'lobby', tables: this.lobbyList() });
  }

  newCode() {
    const taken = new Set([...this.tables.values()].map((t) => t.code));
    for (;;) {
      let c = '';
      for (let i = 0; i < CODE_LEN; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
      if (!taken.has(c)) return c;
    }
  }

  createTable(user, { name, rounds, private: isPrivate, turnSeconds }) {
    this.leaveCurrent(user);
    const t = {
      id: this.nextId++,
      code: this.newCode(),
      private: isPrivate === true,
      turnSeconds: clampTurn(turnSeconds, this.config.turnSeconds),
      name: String(name || `${user.username}'s table`).slice(0, 40),
      rounds: rounds === 4 ? 4 : 1,
      hostId: user.id,
      seats: [null, null, null, null],
      status: 'waiting',
      match: null,
      timers: new Map(),
      deadlines: {},
      startedAt: null,
      final: null,
      chat: [],
      nextHandAt: null,
    };
    this.tables.set(t.id, t);
    this.seat(t, user, 0);
    this.pushLobby();
    this.pushTable(t);
    return t;
  }

  seat(t, user, index) {
    t.seats[index] = { userId: user.id, name: user.username, bot: false, away: false };
    this.userTable.set(user.id, t.id);
  }

  /** Join a table by the code its host shared, even a private one or one already playing. */
  joinCode(user, code) {
    this.requireAccess(user, 'Joining a friend\'s table');
    const c = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const t = [...this.tables.values()].find((x) => x.code === c);
    if (!t) throw new GameError(`No table with code ${c || '(blank)'}. Check the code with the host; tables close when everyone leaves.`);
    this.enter(user, t, { byCode: true });
  }

  join(user, tableId) {
    const t = this.tables.get(Number(tableId));
    if (!t) throw new GameError('That table no longer exists');
    const mine = t.seats.findIndex((s) => s && s.userId === user.id);
    if (t.private && mine < 0) throw new GameError('That table is private. Ask the host for its code.');
    if (mine < 0) this.requireAccess(user, 'Playing with other people');
    this.enter(user, t, { byCode: false });
  }

  enter(user, t, { byCode }) {
    const mine = t.seats.findIndex((s) => s && s.userId === user.id);
    if (mine >= 0) {
      // Returning to a seat (reconnect or came back after leaving mid-game).
      t.seats[mine].away = false;
      this.userTable.set(user.id, t.id);
      this.systemChat(t, `${user.username} is back.`);
      this.pump(t);
      return;
    }
    const free = t.seats.findIndex((s) => !s);
    // With the code, a friend can also take over a bot's seat, even mid-game.
    const botSeat = byCode ? t.seats.findIndex((s) => s && s.bot) : -1;
    if (t.status !== 'waiting' && botSeat < 0) {
      throw new GameError(byCode ? 'That game has started and every seat is taken by a person.' : 'That game has already started. Ask the host for the table code to take a bot\'s seat.');
    }
    const target = t.status === 'waiting' && free >= 0 ? free : botSeat;
    if (target < 0) throw new GameError('That table is full');
    this.leaveCurrent(user);
    const replaced = t.seats[target];
    this.seat(t, user, target);
    this.systemChat(t, replaced?.bot ? `${user.username} took over ${replaced.name}'s seat.` : `${user.username} sat down.`);
    this.pushLobby();
    if (t.status === 'playing') this.pump(t); // reschedules turns: the seat is no longer a bot's
    else this.pushTable(t);
  }

  leaveCurrent(user) {
    const id = this.userTable.get(user.id);
    if (id !== undefined) this.leave(user, id);
  }

  leave(user, tableId = this.userTable.get(user.id)) {
    const t = this.tables.get(tableId);
    this.userTable.delete(user.id);
    if (!t) return;
    const i = t.seats.findIndex((s) => s && s.userId === user.id);
    if (i < 0) return;
    if (t.status === 'playing') {
      t.seats[i].away = true; // a bot plays for them until they return
      this.systemChat(t, `${user.username} left; a bot is playing their seat.`);
      if (t.seats.every((s) => s.bot || s.away)) return this.closeTable(t);
      this.pump(t);
    } else {
      t.seats[i] = null;
      if (!t.seats.some((s) => s && !s.bot)) return this.closeTable(t);
      if (t.hostId === user.id) t.hostId = t.seats.find((s) => s && !s.bot).userId;
      this.systemChat(t, `${user.username} left.`);
      this.pushTable(t);
    }
    this.pushLobby();
  }

  closeTable(t) {
    for (const timer of t.timers.values()) clearTimeout(timer);
    clearTimeout(t.nextTimer);
    for (const s of t.seats) if (s && !s.bot && this.userTable.get(s.userId) === t.id) this.userTable.delete(s.userId);
    this.tables.delete(t.id);
    this.pushLobby();
  }

  addBot(user, tableId) {
    const t = this.requireHost(user, tableId);
    if (t.status !== 'waiting') throw new GameError('Game already started');
    const free = t.seats.findIndex((s) => !s);
    if (free < 0) throw new GameError('Table is full');
    const used = new Set(t.seats.filter(Boolean).map((s) => s.name));
    const name = `Bot ${BOT_NAMES.find((n) => !used.has(`Bot ${n}`)) || free}`;
    t.seats[free] = { userId: null, name, bot: true, away: false };
    this.pushLobby();
    this.pushTable(t);
  }

  setTurnSeconds(user, seconds) {
    const t = this.requireHost(user);
    if (t.status === 'playing') throw new GameError('Change the turn time between games');
    t.turnSeconds = clampTurn(seconds, t.turnSeconds);
    this.pushTable(t);
  }

  removeSeat(user, tableId, index) {
    const t = this.requireHost(user, tableId);
    if (t.status !== 'waiting') throw new GameError('Game already started');
    const s = t.seats[index];
    if (!s || !s.bot) throw new GameError('Only bots can be removed');
    t.seats[index] = null;
    this.pushLobby();
    this.pushTable(t);
  }

  requireHost(user, tableId) {
    const t = this.tables.get(Number(tableId ?? this.userTable.get(user.id)));
    if (!t) throw new GameError('No such table');
    if (t.hostId !== user.id) throw new GameError('Only the host can do that');
    return t;
  }

  start(user) {
    const t = this.requireHost(user);
    if (t.status === 'playing') throw new GameError('Already playing');
    if (t.seats.some((s) => !s)) throw new GameError('Fill all four seats first (add bots for empty ones)');
    const people = t.seats.filter((s) => !s.bot);
    if (people.length > 1) {
      const unpaid = people.filter((s) => !this.hasAccess(s.userId)).map((s) => s.name);
      if (unpaid.length) throw new GameError(`Playing together needs a membership for everyone. Not yet a member: ${unpaid.join(', ')}.`);
    }
    t.status = 'playing';
    t.final = null;
    t.startedAt = Date.now();
    t.ranked = this.config.rankedWithBots || t.seats.every((s) => !s.bot);
    t.match = new Match({ rules: this.rules, rounds: t.rounds, seed: (Math.random() * 2 ** 32) >>> 0 });
    t.match.startHand();
    this.systemChat(t, `Game started. ${t.ranked ? 'Ranked' : 'Unranked (bots seated)'}, ${t.rounds === 4 ? 'full game (4 winds)' : 'East round only'}.`);
    this.pushLobby();
    this.pump(t);
  }

  // ---------- play ----------

  act(user, action) {
    const t = this.tables.get(this.userTable.get(user.id));
    if (!t || t.status !== 'playing') throw new GameError('You are not in a game');
    const seat = t.seats.findIndex((s) => s && s.userId === user.id);
    const hand = t.match.hand;
    if (action?.type === 'ready') {
      if (hand.phase === 'ended') {
        t.ready = t.ready || new Set();
        t.ready.add(seat);
        const humans = t.seats.map((s, i) => (!s.bot && !s.away ? i : -1)).filter((i) => i >= 0);
        if (humans.every((i) => t.ready.has(i))) this.nextHand(t);
        else this.pushTable(t);
      }
      return;
    }
    hand.act(seat, sanitizeAction(action));
    this.pump(t);
  }

  /** After any change: schedule bots and timers, or move on when the hand ends. */
  pump(t) {
    for (const timer of t.timers.values()) clearTimeout(timer);
    t.timers.clear();
    t.deadlines = {};
    const hand = t.match?.hand;
    if (!hand) return this.pushTable(t);

    if (hand.phase === 'ended') {
      if (!t.handClosed) {
        t.handClosed = true;
        t.match.finishHand();
        t.ready = new Set();
        if (t.match.over) return this.finishMatch(t);
        t.nextHandAt = Date.now() + this.config.nextHandSeconds * 1000;
        clearTimeout(t.nextTimer);
        t.nextTimer = setTimeout(() => this.nextHand(t), this.config.nextHandSeconds * 1000);
      } else {
        // Someone who hadn't pressed Ready may have left: start if everyone left is ready.
        const humans = t.seats.map((s, i) => (!s.bot && !s.away ? i : -1)).filter((i) => i >= 0);
        if (humans.length && humans.every((i) => t.ready?.has(i))) return this.nextHand(t);
      }
      return this.pushTable(t);
    }

    const actors = hand.phase === 'turn'
      ? [hand.turn]
      : Object.keys(hand.claim.options).map(Number).filter((s) => !(s in hand.claim.responses));
    for (const seat of actors) {
      const s = t.seats[seat];
      if (s.bot || s.away) {
        const delay = s.bot ? this.config.botDelayMs : Math.min(this.config.botDelayMs, 400);
        t.timers.set(seat, setTimeout(() => this.runSafely(t, () => {
          const a = botAction(hand, seat);
          if (a) hand.act(seat, a);
        }), delay));
      } else if (hand.phase === 'turn' && hand.players[seat].locked && !hand.optionsFor(seat)?.win) {
        // Closed hand and the drawn tile doesn't win: it goes straight out.
        t.timers.set(seat, setTimeout(() => this.runSafely(t, () => hand.autoAction(seat)), this.config.lockedDiscardMs ?? 1200));
      } else {
        const secs = hand.phase === 'turn' ? (t.turnSeconds ?? this.config.turnSeconds) : this.config.claimSeconds;
        t.deadlines[seat] = Date.now() + secs * 1000;
        t.timers.set(seat, setTimeout(() => this.runSafely(t, () => hand.autoAction(seat)), secs * 1000));
      }
    }
    this.pushTable(t);
  }

  runSafely(t, fn) {
    if (!this.tables.has(t.id)) return;
    try {
      fn();
    } catch (e) {
      console.error(`table ${t.id}:`, e);
    }
    this.pump(t);
  }

  nextHand(t) {
    clearTimeout(t.nextTimer);
    if (!this.tables.has(t.id) || t.status !== 'playing' || t.match.hand.phase !== 'ended' || t.match.over) return;
    t.handClosed = false;
    t.nextHandAt = null;
    t.match.startHand();
    this.pump(t);
  }

  finishMatch(t) {
    const scores = t.match.scores;
    const order = [0, 1, 2, 3].sort((a, b) => scores[b] - scores[a]);
    const place = [];
    order.forEach((seat, i) => {
      place[seat] = i > 0 && scores[seat] === scores[order[i - 1]] ? place[order[i - 1]] : i + 1;
    });
    const players = t.seats.map((s, seat) => {
      const wins = t.match.history.filter((h) => h.result.type === 'win' && h.result.winner === seat);
      const best = wins.reduce((b, h) => (h.result.score.total > (b?.result.score.total ?? -1) ? h : b), null);
      return {
        seat,
        userId: s.bot ? null : s.userId,
        name: s.name,
        score: scores[seat],
        place: place[seat],
        handsWon: wins.length,
        bestHand: best ? best.result.score.total : 0,
        bestHandDesc: best ? best.result.score.items.filter((i) => i.points >= 5).map((i) => i.label).slice(0, 4).join(', ') : null,
      };
    });
    try {
      this.db.recordMatch({ tableName: t.name, rounds: t.rounds, ranked: t.ranked, hands: t.match.handNumber, startedAt: t.startedAt, players });
    } catch (e) {
      console.error('failed to record match', e);
    }
    t.final = players.sort((a, b) => a.place - b.place);
    t.status = 'waiting';
    t.lastMatch = t.match;
    t.match = null;
    t.handClosed = false;
    // Players who left mid-game give up their seats now.
    t.seats = t.seats.map((s) => (s && s.away ? null : s));
    if (!t.seats.some((s) => s && !s.bot)) return this.closeTable(t);
    if (!t.seats.some((s) => s && s.userId === t.hostId)) t.hostId = t.seats.find((s) => s && !s.bot).userId;
    this.systemChat(t, `Game over. ${t.final[0].name} wins with ${t.final[0].score}.`);
    this.pushLobby();
    this.pushTable(t);
  }

  // ---------- chat & views ----------

  chat(user, text) {
    const t = this.tables.get(this.userTable.get(user.id));
    if (!t) return;
    const msg = String(text || '').trim().slice(0, 200);
    if (!msg) return;
    this.addChat(t, { from: user.username, text: msg });
  }

  systemChat(t, text) {
    this.addChat(t, { from: null, text });
  }

  addChat(t, m) {
    t.chat.push({ ...m, at: Date.now() });
    if (t.chat.length > 50) t.chat.shift();
  }

  tableView(t, userId) {
    const mySeat = t.seats.findIndex((s) => s && s.userId === userId);
    const hand = t.match?.hand;
    return {
      id: t.id,
      code: t.code,
      private: t.private,
      turnSeconds: t.turnSeconds,
      name: t.name,
      rounds: t.rounds,
      status: t.status,
      hostId: t.hostId,
      ranked: t.status === 'playing' ? t.ranked : null,
      mySeat,
      seats: t.seats.map((s) => (s ? { name: s.name, bot: s.bot, away: s.away, online: s.bot || this.online.has(s.userId) } : null)),
      scores: t.match ? t.match.scores : null,
      handsPlayed: t.match ? t.match.history.length : 0,
      hand: hand ? hand.viewFor(mySeat) : null,
      deadlines: t.deadlines,
      nextHandAt: t.nextHandAt,
      ready: t.ready ? [...t.ready] : [],
      final: t.final,
      chat: t.chat.slice(-30),
      now: Date.now(),
    };
  }

  pushTable(t) {
    for (const s of t.seats) {
      if (s && !s.bot && this.userTable.get(s.userId) === t.id) this.sendTo(s.userId, { t: 'table', table: this.tableView(t, s.userId) });
    }
  }

  /** Called when a user's socket connects; resends their table if they have one. */
  connected(user) {
    this.online.add(user.id);
    const t = this.tables.get(this.userTable.get(user.id));
    if (t) {
      const s = t.seats.find((x) => x && x.userId === user.id);
      if (s?.away) { s.away = false; this.systemChat(t, `${user.username} reconnected.`); }
      this.pump(t);
    }
  }

  disconnected(user) {
    this.online.delete(user.id);
    const t = this.tables.get(this.userTable.get(user.id));
    if (!t) return;
    if (t.status === 'playing') {
      const s = t.seats.find((x) => x && x.userId === user.id);
      // Give a short grace period before a bot covers the seat.
      setTimeout(() => {
        if (this.online.has(user.id) || !this.tables.has(t.id) || t.status !== 'playing' || !s || s.away) return;
        s.away = true;
        this.systemChat(t, `${user.username} disconnected; a bot is covering until they return.`);
        this.pump(t);
      }, this.config.awaySeconds * 1000);
    } else {
      this.pushTable(t);
    }
  }
}

function sanitizeAction(a) {
  if (!a || typeof a !== 'object') throw new GameError('Bad action');
  const out = { type: String(a.type) };
  if (a.tile !== undefined) {
    const n = Number(a.tile);
    if (!Number.isInteger(n) || n < 0 || n > 41) throw new GameError('Bad tile');
    out.tile = n;
  }
  return out;
}
