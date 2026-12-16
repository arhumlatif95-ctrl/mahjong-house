// The rules engine: one hand of play (HandGame) and a full match (Match).
// Pure logic with no networking, so it can be tested and replayed from a seed.

import {
  fullSet, makeRng, shuffle, sortTiles, isFlower, isSuited, isHonor, rankOf, suitOf, WIND_NAMES,
} from './tiles.js';
import { isCompleteShape, waitingTiles } from './hand.js';
import { scoreWin, scoreFlowerWin } from './scoring.js';
import { DEFAULT_RULES, minimumFor } from './rules.js';

export class GameError extends Error {}

const next = (s) => (s + 1) % 4;

function removeTiles(arr, tile, n) {
  for (let i = 0; i < n; i++) {
    const idx = arr.indexOf(tile);
    if (idx < 0) throw new GameError('Tile not in hand');
    arr.splice(idx, 1);
  }
}
const countOf = (arr, t) => arr.reduce((a, x) => a + (x === t), 0);

export class HandGame {
  constructor({ dealer = 0, roundWind = 0, seed = Date.now(), rules = DEFAULT_RULES, handNumber = 1 } = {}) {
    this.rules = rules;
    this.dealer = dealer;
    this.roundWind = roundWind;
    this.handNumber = handNumber;
    this.seed = seed;
    this.minimum = minimumFor(rules, roundWind);
    this.wall = shuffle(fullSet(), makeRng(seed));
    this.head = 0;
    this.tail = this.wall.length - 1;
    this.players = [0, 1, 2, 3].map(() => ({ concealed: [], melds: [], flowers: [], discards: [], draws: 0, closed: false, locked: false }));
    this.phase = 'dealing';
    this.turn = dealer;
    this.lastDraw = null;
    this.claim = null;
    this.discardCount = 0;
    this.firstDiscards = [];
    this.interrupted = false;
    this.payments = [];
    this.log = [];
    this.result = null;
    this.deal();
  }

  seatWind(seat) {
    return (seat - this.dealer + 4) % 4;
  }

  get remaining() {
    return this.tail - this.head + 1;
  }

  get liveRemaining() {
    return Math.max(0, this.remaining - this.rules.deadWall);
  }

  // ---------- setup ----------

  deal() {
    for (let i = 0; i < 16; i++) {
      for (let k = 0; k < 4; k++) this.players[(this.dealer + k) % 4].concealed.push(this.wall[this.head++]);
    }
    this.players[this.dealer].concealed.push(this.wall[this.head++]);
    this.players[this.dealer].draws = 1;
    // Reveal and replace flowers, dealer first, until nobody holds one.
    let changed = true;
    while (changed && !this.result) {
      changed = false;
      for (let k = 0; k < 4 && !this.result; k++) {
        const seat = (this.dealer + k) % 4;
        const p = this.players[seat];
        while (p.concealed.some(isFlower) && !this.result) {
          const f = p.concealed.find(isFlower);
          p.concealed.splice(p.concealed.indexOf(f), 1);
          p.flowers.push(f);
          changed = true;
          if (this.checkFlowerWin(seat)) return;
          if (this.remaining <= 0) return this.endDraw();
          p.concealed.push(this.wall[this.tail--]);
        }
      }
    }
    if (this.result) return;
    const dealt = this.players[this.dealer].concealed;
    const lastDealt = dealt[dealt.length - 1];
    for (const p of this.players) p.concealed = sortTiles(p.concealed);
    this.phase = 'turn';
    this.turn = this.dealer;
    this.lastDraw = { tile: lastDealt, afterFlower: false, afterGong: false, dealt: true };
    this.emit({ type: 'start', dealer: this.dealer });
  }

  emit(ev) {
    this.log.push(ev);
  }

  checkFlowerWin(seat) {
    const p = this.players[seat];
    if (p.flowers.length < 7) return false;
    const score = scoreFlowerWin(p.flowers, this.seatWind(seat), this.minimum, this.rules);
    this.finishWin({ winner: seat, from: null, method: 'flowers', score, winTile: null });
    return true;
  }

  // ---------- drawing ----------

  drawFor(seat, fromTail = false) {
    const p = this.players[seat];
    let afterFlower = false;
    for (;;) {
      if (this.liveRemaining <= 0) return this.endDraw();
      const tile = fromTail ? this.wall[this.tail--] : this.wall[this.head++];
      if (isFlower(tile)) {
        p.flowers.push(tile);
        this.emit({ type: 'flower', seat, tile });
        if (this.checkFlowerWin(seat)) return;
        afterFlower = true;
        fromTail = true;
        continue;
      }
      p.concealed.push(tile);
      p.concealed = sortTiles(p.concealed);
      p.draws++;
      // A player who closed on an earlier turn may no longer change their hand.
      if (p.closed) p.locked = true;
      this.turn = seat;
      this.phase = 'turn';
      this.lastDraw = { tile, afterFlower, afterGong: fromTail && !afterFlower, isLast: this.liveRemaining === 0 };
      this.emit({ type: 'draw', seat });
      return;
    }
  }

  // ---------- options ----------

  winContext(seat, method, from) {
    const isDealer = seat === this.dealer;
    const candidates = [];
    const p = this.players[seat];
    if (!this.interrupted) {
      if (method === 'tsumo' && isDealer && this.discardCount === 0) candidates.push('heavenlyDealer');
      if (method === 'tsumo' && !isDealer && p.draws === 1 && this.discardCount < 4) candidates.push('heavenlyNonDealer');
      if (method === 'ron' && !isDealer && from === this.dealer && this.discardCount === 1) candidates.push('earthly');
      if (method === 'ron' && !isDealer && this.discardCount <= 4) candidates.push('humanWithin4');
    }
    if (this.discardCount <= 7) candidates.push('within7');
    const order = ['heavenlyDealer', 'heavenlyNonDealer', 'earthly', 'humanWithin4', 'within7'];
    const values = this.rules.points;
    candidates.sort((a, b) => values[b] - values[a] || order.indexOf(a) - order.indexOf(b));
    return {
      afterFlower: method === 'tsumo' && !!this.lastDraw?.afterFlower,
      lastTile: method === 'tsumo' && !!this.lastDraw?.isLast,
      early: candidates[0] || null,
    };
  }

  /** Score if `seat` declared a win now (tile = claimed tile for ron). Returns null if not a valid shape. */
  evaluateWin(seat, method, tile = null, from = null) {
    const p = this.players[seat];
    const concealed = method === 'tsumo' ? p.concealed.slice() : [...p.concealed, tile];
    if (!isCompleteShape(concealed, p.melds.length)) return null;
    const winTile = method === 'tsumo' ? this.lastDraw.tile : tile;
    return scoreWin({
      concealed,
      melds: p.melds,
      flowers: p.flowers,
      winTile,
      method,
      closed: p.closed,
      seatWind: this.seatWind(seat),
      roundWind: this.roundWind,
      ctx: this.winContext(seat, method === 'robgong' ? 'ron' : method, from),
    }, this.rules);
  }

  /** Everything `seat` may do right now. */
  optionsFor(seat) {
    if (this.phase === 'turn' && seat === this.turn) {
      const p = this.players[seat];
      const opts = { kind: 'turn', discard: [...new Set(p.concealed)], gongs: [], win: null, shortOfMinimum: null, canClose: !p.closed, locked: p.locked };
      if (p.locked && this.lastDraw) opts.discard = [this.lastDraw.tile];
      // Which discards would leave the hand one tile from winning (for the Close warning).
      opts.readyDiscards = p.closed ? [] : opts.discard.filter((d) => {
        const rest = p.concealed.slice();
        rest.splice(rest.indexOf(d), 1);
        return waitingTiles(rest, p.melds.length).length > 0;
      });
      if (this.lastDraw) {
        const score = this.evaluateWin(seat, 'tsumo');
        if (score && score.total >= this.minimum) opts.win = score;
        else if (score) opts.shortOfMinimum = score;
        if (this.liveRemaining > 0 && !p.locked) {
          for (const t of new Set(p.concealed)) if (countOf(p.concealed, t) === 4) opts.gongs.push({ tile: t, kind: 'concealed' });
          for (const m of p.melds) if (m.type === 'pong' && p.concealed.includes(m.tile)) opts.gongs.push({ tile: m.tile, kind: 'added' });
        }
      }
      return opts;
    }
    if (this.phase === 'claim' && this.claim.options[seat] && !(seat in this.claim.responses)) {
      return { kind: 'claim', tile: this.claim.tile, from: this.claim.from, source: this.claim.source, ...this.claim.options[seat] };
    }
    return null;
  }

  computeClaimOptions(tile, from, source) {
    const options = {};
    for (let k = 1; k < 4; k++) {
      const seat = (from + k) % 4;
      const p = this.players[seat];
      const o = { win: null, pong: false, gong: false, chows: [], shortOfMinimum: null };
      const method = source === 'robgong' ? 'robgong' : 'ron';
      const score = this.evaluateWin(seat, method, tile, from);
      if (score && score.total >= this.minimum) o.win = score;
      else if (score) o.shortOfMinimum = score;
      if (source === 'discard' && !p.closed) {
        const n = countOf(p.concealed, tile);
        if (n >= 2) o.pong = true;
        if (n >= 3 && this.liveRemaining > 0) o.gong = true;
        if (seat === next(from) && isSuited(tile)) {
          const r = rankOf(tile);
          for (const start of [tile - 2, tile - 1, tile]) {
            const sr = r - (tile - start);
            if (sr < 1 || sr > 7 || suitOf(start) !== suitOf(tile)) continue;
            const need = [start, start + 1, start + 2].filter((t) => t !== tile);
            if (need.every((t) => p.concealed.includes(t))) o.chows.push(start);
          }
        }
      }
      if (o.win || o.pong || o.gong || o.chows.length) options[seat] = o;
    }
    return options;
  }

  // ---------- actions ----------

  act(seat, action) {
    if (this.phase === 'ended') throw new GameError('The hand is over');
    if (this.phase === 'turn') {
      if (seat !== this.turn) throw new GameError('Not your turn');
      return this.actTurn(seat, action);
    }
    if (this.phase === 'claim') return this.actClaim(seat, action);
    throw new GameError('Nothing to do right now');
  }

  actTurn(seat, action) {
    const p = this.players[seat];
    const opts = this.optionsFor(seat);
    switch (action.type) {
      case 'close': {
        if (p.closed) throw new GameError('You have already closed');
        p.closed = true;
        this.emit({ type: 'close', seat });
        return;
      }
      case 'discard': {
        if (!p.concealed.includes(action.tile)) throw new GameError('Tile not in hand');
        if (!opts.discard.includes(action.tile)) throw new GameError('Your hand is closed: you must throw the tile you drew');
        removeTiles(p.concealed, action.tile, 1);
        p.discards.push({ tile: action.tile, claimed: false, n: this.discardCount });
        this.discardCount++;
        this.lastDraw = null;
        this.emit({ type: 'discard', seat, tile: action.tile });
        this.checkChasingWind(seat, action.tile);
        return this.openClaims(action.tile, seat, 'discard');
      }
      case 'win': {
        if (!opts.win) throw new GameError(opts.shortOfMinimum ? `Hand is worth ${opts.shortOfMinimum.total}, below the minimum of ${this.minimum}` : 'Not a winning hand');
        return this.finishWin({ winner: seat, from: null, method: 'tsumo', score: opts.win, winTile: this.lastDraw.tile });
      }
      case 'gong': {
        const g = opts.gongs.find((x) => x.tile === action.tile);
        if (!g) throw new GameError('Cannot gong that tile');
        this.interrupted = true;
        if (g.kind === 'concealed') {
          removeTiles(p.concealed, g.tile, 4);
          p.melds.push({ type: 'gong', tile: g.tile, concealed: true });
          for (let k = 1; k < 4; k++) {
            this.payments.push({ from: (seat + k) % 4, to: seat, amount: this.rules.concealedGongCollect, reason: 'Concealed Gong bonus' });
          }
          this.emit({ type: 'gong', seat, tile: g.tile, concealed: true });
          return this.drawFor(seat, true);
        }
        // Added gong: others may rob it.
        removeTiles(p.concealed, g.tile, 1);
        this.pendingAddedGong = { seat, tile: g.tile };
        this.emit({ type: 'addGong', seat, tile: g.tile });
        return this.openClaims(g.tile, seat, 'robgong');
      }
      default:
        throw new GameError('Unknown action');
    }
  }

  checkChasingWind(seat, tile) {
    const cw = this.rules.chasingWind;
    if (!cw?.enabled || this.interrupted || this.discardCount > 4) return;
    this.firstDiscards.push(tile);
    if (this.discardCount !== 4) return;
    if (!this.firstDiscards.every((t) => t === tile)) return;
    if (cw.excludeWest && tile === 29) return;
    const amount = isHonor(tile) ? cw.honor : cw.suit;
    for (let k = 1; k < 4; k++) {
      this.payments.push({ from: this.dealer, to: (this.dealer + k) % 4, amount, reason: 'Chasing Wind' });
    }
    this.emit({ type: 'chasingWind', tile });
  }

  openClaims(tile, from, source) {
    const options = this.computeClaimOptions(tile, from, source);
    if (Object.keys(options).length === 0) return this.afterNoClaim(source, from);
    this.phase = 'claim';
    this.claim = { tile, from, source, options, responses: {} };
  }

  afterNoClaim(source, from) {
    this.claim = null;
    if (source === 'robgong') {
      const { seat, tile } = this.pendingAddedGong;
      const meld = this.players[seat].melds.find((m) => m.type === 'pong' && m.tile === tile);
      meld.type = 'gong';
      this.pendingAddedGong = null;
      return this.drawFor(seat, true);
    }
    return this.drawFor(next(from));
  }

  actClaim(seat, action) {
    const c = this.claim;
    const o = c.options[seat];
    if (!o) throw new GameError('You cannot claim this tile');
    if (seat in c.responses) throw new GameError('Already responded');
    if (action.type === 'win' && !o.win) throw new GameError('Not a winning hand at the minimum');
    if (action.type === 'pong' && !o.pong) throw new GameError('Cannot pong');
    if (action.type === 'gong' && !o.gong) throw new GameError('Cannot gong');
    if (action.type === 'chow' && !o.chows.includes(action.tile)) throw new GameError('Cannot sheung');
    if (!['win', 'pong', 'gong', 'chow', 'pass'].includes(action.type)) throw new GameError('Unknown action');
    c.responses[seat] = action;
    // Resolve as soon as nobody still waiting could beat the best response so far.
    const waiting = Object.keys(c.options).map(Number).filter((s) => !(s in c.responses));
    if (waiting.length === 0) return this.resolveClaims();
  }

  resolveClaims() {
    const c = this.claim;
    const order = [1, 2, 3].map((k) => (c.from + k) % 4);
    const pick = (type) => order.find((s) => c.responses[s]?.type === type);
    const winner = pick('win');
    if (winner !== undefined) {
      const p = this.players[winner];
      const method = c.source === 'robgong' ? 'robgong' : 'ron';
      const score = this.evaluateWin(winner, method, c.tile, c.from);
      if (c.source === 'discard') this.players[c.from].discards.at(-1).claimed = true;
      p.concealed.push(c.tile);
      p.concealed = sortTiles(p.concealed);
      this.claim = null;
      return this.finishWin({ winner, from: c.from, method, score, winTile: c.tile });
    }
    if (c.source === 'robgong') return this.afterNoClaim('robgong', c.from);

    const take = (seat) => {
      this.players[c.from].discards.at(-1).claimed = true;
      this.interrupted = true;
      this.claim = null;
      this.turn = seat;
      this.lastDraw = null;
    };
    const ponger = pick('gong') ?? pick('pong');
    if (ponger !== undefined) {
      const isGong = c.responses[ponger].type === 'gong';
      const p = this.players[ponger];
      removeTiles(p.concealed, c.tile, isGong ? 3 : 2);
      p.melds.push({ type: isGong ? 'gong' : 'pong', tile: c.tile, concealed: false, from: c.from });
      take(ponger);
      this.emit({ type: isGong ? 'gong' : 'pong', seat: ponger, tile: c.tile, from: c.from });
      if (isGong) return this.drawFor(ponger, true);
      this.phase = 'turn';
      return;
    }
    const chower = pick('chow');
    if (chower !== undefined) {
      const start = c.responses[chower].tile;
      const p = this.players[chower];
      for (const t of [start, start + 1, start + 2]) if (t !== c.tile) removeTiles(p.concealed, t, 1);
      p.melds.push({ type: 'chow', tile: start, concealed: false, from: c.from, claimed: c.tile });
      take(chower);
      this.emit({ type: 'chow', seat: chower, tile: start, from: c.from });
      this.phase = 'turn';
      return;
    }
    return this.afterNoClaim(c.source, c.from);
  }

  /** What to do when a player runs out of time or is away. */
  autoAction(seat) {
    const o = this.optionsFor(seat);
    if (!o) return;
    if (o.win) return this.act(seat, { type: 'win' });
    if (o.kind === 'claim') return this.act(seat, { type: 'pass' });
    const p = this.players[seat];
    const tile = this.lastDraw && p.concealed.includes(this.lastDraw.tile) ? this.lastDraw.tile : p.concealed[p.concealed.length - 1];
    return this.act(seat, { type: 'discard', tile });
  }

  // ---------- endings ----------

  finishWin({ winner, from, method, score, winTile }) {
    const total = score.total;
    if (method === 'ron' || method === 'robgong') {
      this.payments.push({ from, to: winner, amount: total, reason: method === 'robgong' ? 'Gong robbed' : 'Discarded the winning tile' });
    } else {
      for (let k = 1; k < 4; k++) this.payments.push({ from: (winner + k) % 4, to: winner, amount: total, reason: method === 'flowers' ? 'Flower win' : 'Self draw' });
    }
    this.phase = 'ended';
    this.claim = null;
    this.result = { type: 'win', winner, from, method, winTile, score };
    this.emit({ type: 'win', seat: winner, from, method, total });
  }

  endDraw() {
    this.phase = 'ended';
    this.claim = null;
    this.result = { type: 'draw' };
    this.emit({ type: 'draw-game' });
  }

  netScores() {
    const net = [0, 0, 0, 0];
    for (const pay of this.payments) { net[pay.from] -= pay.amount; net[pay.to] += pay.amount; }
    return net;
  }

  // ---------- views ----------

  /** State as seen from one seat (hidden tiles removed). seat = -1 for spectators. */
  viewFor(seat) {
    const ended = this.phase === 'ended';
    return {
      handNumber: this.handNumber,
      dealer: this.dealer,
      roundWind: this.roundWind,
      roundWindName: WIND_NAMES[this.roundWind],
      minimum: this.minimum,
      phase: this.phase,
      turn: this.turn,
      wallRemaining: this.liveRemaining,
      lastDrawTile: seat === this.turn && this.lastDraw ? this.lastDraw.tile : null,
      claim: this.claim ? { tile: this.claim.tile, from: this.claim.from, source: this.claim.source, waitingOn: Object.keys(this.claim.options).map(Number).filter((s) => !(s in this.claim.responses)) } : null,
      players: this.players.map((p, i) => ({
        seatWind: this.seatWind(i),
        concealed: i === seat || ended ? p.concealed : null,
        concealedCount: p.concealed.length,
        melds: p.melds.map((m) => (m.concealed && !ended && i !== seat ? { type: 'gong', concealed: true, tile: null } : m)),
        flowers: p.flowers,
        discards: p.discards,
        closed: p.closed,
      })),
      options: seat >= 0 ? this.optionsFor(seat) : null,
      result: this.result,
      payments: this.payments,
      net: this.netScores(),
    };
  }
}

export class Match {
  constructor({ rules = DEFAULT_RULES, rounds = 1, seed = Date.now(), maxHands = 64 } = {}) {
    this.rules = rules;
    this.rounds = rounds;
    this.seed = seed;
    this.maxHands = maxHands;
    this.scores = [0, 0, 0, 0];
    this.dealer = 0;
    this.passes = 0;
    this.handNumber = 0;
    this.history = [];
    this.hand = null;
    this.over = false;
  }

  get roundWind() {
    return Math.floor(this.passes / 4);
  }

  startHand() {
    if (this.over) throw new GameError('Match is over');
    this.handNumber++;
    this.hand = new HandGame({
      dealer: this.dealer,
      roundWind: this.roundWind,
      seed: (this.seed + this.handNumber * 7919) >>> 0,
      rules: this.rules,
      handNumber: this.handNumber,
    });
    return this.hand;
  }

  /** Call once the current hand has ended. Applies payments and moves the deal. */
  finishHand() {
    const h = this.hand;
    if (!h || h.phase !== 'ended') throw new GameError('Hand not finished');
    const net = h.netScores();
    for (let i = 0; i < 4; i++) this.scores[i] += net[i];
    this.history.push({ hand: h.handNumber, dealer: h.dealer, roundWind: h.roundWind, result: h.result, net });
    const dealerWon = h.result.type === 'win' && h.result.winner === h.dealer;
    if (!(dealerWon && this.rules.dealerKeepsOnWin)) {
      this.dealer = next(this.dealer);
      this.passes++;
    }
    if (this.roundWind >= this.rounds || this.handNumber >= this.maxHands) this.over = true;
    return net;
  }
}
