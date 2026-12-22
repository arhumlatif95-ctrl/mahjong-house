import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/engine/tiles.js';
import { scoreWin } from '../src/engine/scoring.js';
import { isCompleteShape, waitingTiles } from '../src/engine/hand.js';
import { DEFAULT_RULES } from '../src/engine/rules.js';
import { HandGame } from '../src/engine/game.js';

const R = DEFAULT_RULES;
function score(hand, { win, method = 'tsumo', melds = [], flowers = '', seatWind = 1, roundWind = 0, ctx = {}, closed = false } = {}) {
  const concealed = parse(hand);
  return scoreWin({
    concealed,
    melds,
    flowers: flowers ? parse(flowers) : [],
    winTile: win !== undefined ? parse(win)[0] : concealed[concealed.length - 1],
    method, seatWind, roundWind, ctx, closed,
  }, R);
}
const keys = (s) => s.items.map((i) => i.key);

test('shapes: 17-tile hands', () => {
  assert.ok(isCompleteShape(parse('123m 456m 789p 234s 678s 55p'), 0));
  assert.ok(!isCompleteShape(parse('123m 456m 789p 234s 678s 56p'), 0));
  assert.deepEqual(waitingTiles(parse('123m 456m 789p 234s 678s 5p'), 0), parse('5p'));
});

test('base items always present on a standard win', () => {
  const s = score('123m 456m 789p 234s 678s 55p', { win: '5p', closed: true });
  for (const k of ['mahjong', 'closing', 'goodEye', 'selfPick', 'concealedTsumo', 'singleWait']) {
    assert.ok(keys(s).includes(k), `missing ${k}`);
  }
});

test('no flowers and no honors gives 5 instead of 1', () => {
  const s = score('123m 456m 789p 234s 678s 55p', { win: '5p' });
  assert.ok(keys(s).includes('noFlowerNoHonor'));
  assert.ok(!keys(s).includes('noFlower'));
});

test('flowers: each flower plus seat flower; full bouquet', () => {
  const s = score('123m 456m 789p 234s 678s 55p', { win: '5p', flowers: '1234f', seatWind: 1 });
  const fl = s.items.filter((i) => i.key === 'flowers');
  assert.equal(fl.length, 1, 'flowers are one combined line');
  assert.equal(fl[0].points, 4 + 1);
  assert.ok(keys(s).includes('bouquet'));
});

test('pure hidden dragon (1-9 same suit, concealed)', () => {
  const s = score('123m 456m 789m 234p 678s 99s', { win: '9s' });
  assert.ok(keys(s).includes('pureDragonConcealed'));
});

test('big dragons replaces individual dragon pongs', () => {
  const s = score('CCC FFF PPP 123m 456m 77m', { win: '7m', method: 'ron' });
  assert.ok(keys(s).includes('bigDragons'));
  assert.ok(!keys(s).includes('dragonPong'));
  assert.ok(keys(s).includes('semiPure'));
});

test('little dragons: two dragon pongs and a dragon pair', () => {
  const s = score('CCC FFF PP 123m 456m 789m', { win: '9m', method: 'ron' });
  assert.ok(keys(s).includes('littleDragons'));
});

test('nico nico and nico with gong', () => {
  assert.ok(keys(score('11m 22m 33p 44p 55s 66s EE CCC', { win: 'C' })).includes('nico'));
  assert.ok(keys(score('1111m 33p 44p 55s 66s EE CCC', { win: 'C' })).includes('nicoGong'));
  assert.ok(!keys(score('11m 22m 33p 44p 55s 66s EE CCC', { win: 'C' })).includes('closing'));
});

test('thirteen orphans (16-tile form)', () => {
  const s = score('19m 19p 19s ESWNCFP 1m 234p', { win: '1m', method: 'ron' });
  assert.equal(s.shape, 'orphans');
  assert.ok(keys(s).includes('orphans13'));
});

test('uncle pongs with pair scores 80 and pure suit', () => {
  const s = score('111p 222p 333p 444p 555p 66p', { win: '6p' });
  assert.ok(keys(s).includes('unclePongsWithPair'));
  assert.ok(keys(s).includes('pure'));
  assert.ok(keys(s).includes('fiveConcealedTsumoNoGong'));
});

test('concealed pongs: a pong completed by a discard is not concealed', () => {
  const ron = score('111m 222p 333s 789m 456p 55s', { win: '1m', method: 'ron' });
  const tsumo = score('111m 222p 333s 789m 456p 55s', { win: '1m', method: 'tsumo' });
  assert.equal(ron.items.find((i) => i.key === 'concealedPongs').points, R.points.concealedPongs[2]);
  assert.equal(tsumo.items.find((i) => i.key === 'concealedPongs').points, R.points.concealedPongs[3]);
});

test('sisters: same sheung in three suits', () => {
  const s = score('234m 234p 234s 678m 99p', { win: '9p', melds: [] });
  // only 14 tiles: not a valid hand
  assert.equal(s, null);
  const ok = score('234m 234p 234s 678m 456s 99p', { win: '9p' });
  assert.ok(keys(ok).includes('sisters'));
  assert.equal(ok.items.find((i) => i.key === 'sisters').points, R.points.sisters[3]);
});

test('fully exposed win on discard', () => {
  const melds = [
    { type: 'pong', tile: parse('E')[0], concealed: false },
    { type: 'chow', tile: parse('1m')[0], concealed: false },
    { type: 'chow', tile: parse('4p')[0], concealed: false },
    { type: 'pong', tile: parse('9s')[0], concealed: false },
    { type: 'chow', tile: parse('2s')[0], concealed: false },
  ];
  const s = score('55m', { win: '5m', method: 'ron', melds, seatWind: 0, roundWind: 0 });
  assert.ok(keys(s).includes('exposedRon'));
  assert.ok(keys(s).includes('seatWind'));
  assert.ok(keys(s).includes('roundWind'));
});

test('early-win bonuses use the highest that applies', () => {
  const s = score('123m 456m 789p 234s 678s 55p', { win: '5p', ctx: { early: 'heavenlyDealer' } });
  assert.ok(keys(s).includes('heavenlyDealer'));
  assert.ok(s.total >= 200);
});

// ---- game-level rules ----

function rigged(hands, opts = {}) {
  const g = new HandGame({ seed: 1, ...opts });
  hands.forEach((h, i) => {
    g.players[i].concealed = parse(h);
    g.players[i].flowers = [];
  });
  g.phase = 'turn';
  g.turn = 0;
  g.lastDraw = { tile: g.players[0].concealed.at(-1) };
  g.discardCount = 10;
  g.interrupted = true;
  return g;
}

test('a hand below the round minimum cannot be declared', () => {
  // Seat 1 waits on 5p with a cheap open-ish hand; minimum in East is 20.
  const g = rigged([
    '1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 2p 3p 4p 6s 7s 9s 5p',
    '123m 456m 789p 234s 678s 5p',
    '11s 22s 33s 44s 55s 66s 77s 8s 9s 1p',
    '1p 2p 3p 4p 5p 6p 7p 8p 9p 1s 2s 3s 4s 5s 6s 7s',
  ]);
  g.minimum = 999;
  assert.ok(g.evaluateWin(1, 'ron', parse('5p')[0], 0)); // complete shape...
  g.act(0, { type: 'discard', tile: parse('5p')[0] });
  // seat 1 is complete but far below 999, so it is not offered as a win
  assert.ok(!g.claim || !g.claim.options[1]?.win);
  assert.equal(g.turn, 1); // play simply moved on
});

test('win on a discard: discarder pays the full score', () => {
  const g = rigged([
    '1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 2p 3p 4p 6s 7s 9s 5p',
    '123m 456m 789p 234s 678s 5p',
    '11s 22s 33s 44s 55s 66s 77s 8s 9s 1p',
    '1p 2p 3p 4p 5p 6p 7p 8p 9p 1s 2s 3s 4s 5s 6s 7s',
  ]);
  g.minimum = 0;
  g.act(0, { type: 'discard', tile: parse('5p')[0] });
  for (let s = 1; s < 4; s++) {
    const o = g.optionsFor(s);
    if (o) g.act(s, s === 1 ? { type: 'win' } : { type: 'pass' });
  }
  assert.equal(g.result.type, 'win');
  assert.equal(g.result.winner, 1);
  const net = g.netScores();
  assert.equal(net[1], g.result.score.total);
  assert.equal(net[0], -g.result.score.total);
  assert.equal(net[2], 0);
});

test('concealed gong collects from each other player immediately', () => {
  const g = rigged([
    '1111m 2m 3m 4m 5m 6m 7m 8m 9m 1p 2p 3p 4p 5p',
    '123m 456m 789p 234s 678s 5p',
    '11s 22s 33s 44s 55s 66s 77s 8s 9s 1p',
    '1p 2p 3p 4p 5p 6p 7p 8p 9p 1s 2s 3s 4s 5s 6s 7s',
  ]);
  g.act(0, { type: 'gong', tile: parse('1m')[0] });
  const net = g.netScores();
  assert.equal(net[0], 3 * R.concealedGongCollect);
  assert.equal(g.players[0].melds[0].concealed, true);
});

test('sheung only from the player on your left', () => {
  const g = rigged([
    '1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 2p 3p 4p 6s 7s 9s 5s',
    '3s 4s 1p 1p 2p 9p 9p E E S S W W N N C',
    '3s 4s 1p 1p 2p 9p 9p E E S S W W N N C',
    '3s 4s 1p 1p 2p 9p 9p E E S S W W N N C',
  ]);
  g.act(0, { type: 'discard', tile: parse('5s')[0] });
  assert.ok(g.optionsFor(1).chows.length > 0);
  assert.equal(g.claim.options[2], undefined);
});

test('pong from any player, and it beats a sheung claimed at the same time', () => {
  const g = rigged([
    '1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 2p 3p 4p 6s 7s 9s 5s',
    '3s 4s 1p 1p 2p 9p 9p E E S S W W N N C',
    '5s 5s 1p 1p 2p 9p 9p E E S S W W N N C',
    '2p 2p 1p 1p 2p 9p 9p E E S S W W N N C',
  ]);
  g.act(0, { type: 'discard', tile: parse('5s')[0] });
  // Across (seat 2) may pong; only the next player (seat 1) may sheung.
  assert.equal(g.optionsFor(2).pong, true);
  assert.equal(g.optionsFor(2).chows.length, 0);
  g.act(1, { type: 'chow', tile: g.optionsFor(1).chows[0] });
  g.act(2, { type: 'pong' });
  assert.equal(g.turn, 2);
  assert.equal(g.players[2].melds[0].type, 'pong');
  assert.equal(g.players[1].melds.length, 0);
});

test('the player before the discarder can pong it too', () => {
  const g = rigged([
    '1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 2p 3p 4p 6s 7s 9s 5s',
    '3s 3s 1p 1p 2p 9p 9p E E S S W W N N C',
    '3s 3s 1p 1p 2p 9p 9p E E S S W W N N C',
    '5s 5s 1p 1p 2p 9p 9p E E S S W W N N C',
  ]);
  g.act(0, { type: 'discard', tile: parse('5s')[0] });
  assert.equal(g.optionsFor(3).pong, true);
  assert.equal(g.optionsFor(3).chows.length, 0);
  g.act(3, { type: 'pong' });
  assert.equal(g.turn, 3);
});

test('closing is worth 5 only when the player closed', () => {
  const open = score('123m 456m 789p 234s 678s 55p', { win: '5p' });
  const closed = score('123m 456m 789p 234s 678s 55p', { win: '5p', closed: true });
  assert.ok(!keys(open).includes('closing'));
  assert.equal(closed.total - open.total, R.points.closing);
});

test('after closing, the hand is locked: only the drawn tile can go, no pong or sheung', () => {
  const g = rigged([
    '1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 2p 3p 4p 4p 7s 8s 5s',
    '3s 4s 6s 1p 2p 9p 9p E E S S W W N N C',
    '3s 4s 1p 1p 2p 9p 9p E E S S W W N N C',
    '3s 4s 1p 1p 2p 9p 9p E E S S W W N N C',
  ]);
  assert.equal(g.optionsFor(0).canClose, true);
  g.act(0, { type: 'close' });
  // The turn you close on, you still choose your discard.
  g.act(0, { type: 'discard', tile: parse('5s')[0] });
  assert.equal(g.players[0].closed, true);
  // Seat 1 sheungs nothing (passes); play goes round until seat 0 draws again.
  if (g.phase === 'claim') for (const s of Object.keys(g.claim.options)) g.act(Number(s), { type: 'pass' });
  for (const seat of [1, 2, 3]) {
    assert.equal(g.turn, seat);
    const t = g.players[seat].concealed.at(-1);
    g.act(seat, { type: 'discard', tile: t });
    if (g.phase === 'claim') {
      // A closed player is offered only Mah Jong, never pong or sheung.
      const o = g.claim.options[0];
      if (o) { assert.equal(o.pong, false); assert.equal(o.chows.length, 0); }
      for (const s of Object.keys(g.claim.options)) g.act(Number(s), { type: 'pass' });
    }
    if (g.phase === 'ended') return;
  }
  assert.equal(g.turn, 0);
  const o = g.optionsFor(0);
  assert.equal(o.locked, true);
  assert.deepEqual(o.discard, [g.lastDraw.tile]);
  assert.equal(o.gongs.length, 0);
  const other = g.players[0].concealed.find((k) => k !== g.lastDraw.tile);
  assert.throws(() => g.act(0, { type: 'discard', tile: other }), /closed/);
});

test('Two Suit Hand needs no winds or dragons (they are suits of their own)', () => {
  // Characters and circles plus South, Red Dragon and North: four "suits", not two.
  const withHonors = score('SSS 222m 555p CCC 999m NN', { win: '9m', flowers: '1f' });
  assert.ok(!keys(withHonors).includes('twoSuit'));
  assert.ok(!keys(withHonors).includes('twoSuitClean'));
  // Only characters and circles, with a flower: 5.
  const two = score('123m 456m 789p 234p 678m 55p', { win: '5p', flowers: '1f' });
  assert.ok(keys(two).includes('twoSuit'));
  // Same with no flowers: the 15-point version instead.
  const clean = score('123m 456m 789p 234p 678m 55p', { win: '5p' });
  assert.ok(keys(clean).includes('twoSuitClean'));
  assert.ok(!keys(clean).includes('twoSuit'));
});
