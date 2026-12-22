// Scores a winning hand against the house card. Every way of reading the hand
// is tried and the highest total is kept, so players always get their best score.

import {
  NUM_PLAYABLE, EAST, RED, GREEN, WHITE,
  isSuited, isHonor, isWind, isDragon, isTerminal, isTerminalOrHonor,
  suitOf, rankOf, toCounts, flowerNumber, flowerSet,
} from './tiles.js';
import { decomposeStandard, decomposeNico, decomposeOrphans, waitingTiles } from './hand.js';

/**
 * @param {object} w
 * @param {number[]} w.concealed   concealed tiles including the winning tile
 * @param {object[]} w.melds       {type:'chow'|'pong'|'gong', tile, concealed}
 * @param {number[]} w.flowers
 * @param {number}   w.winTile
 * @param {'ron'|'tsumo'|'robgong'} w.method
 * @param {number}   w.seatWind    0-3 (East..North)
 * @param {number}   w.roundWind   0-3
 * @param {object}   w.ctx         {afterFlower, lastTile, early: 'heavenlyDealer'|...|null}
 * @param {object}   rules
 * @returns {{total:number, items:{key:string,label:string,points:number}[], shape:string}|null}
 */
export function scoreWin(w, rules) {
  const P = rules.points;
  const counts = toCounts(w.concealed);
  const meldCount = w.melds.length;
  const candidates = [];

  // Waits: what the hand was waiting on before the winning tile arrived.
  const before = w.concealed.slice();
  before.splice(before.indexOf(w.winTile), 1);
  const waits = waitingTiles(before, meldCount);

  const common = commonItems(w, rules, waits);

  // Standard: five sets and a pair.
  for (const d of decomposeStandard(counts.slice(), 5 - meldCount)) {
    // Which concealed group did the winning tile complete? Try each possibility.
    const options = [];
    if (d.pair === w.winTile) options.push({ kind: 'pair' });
    d.sets.forEach((s, i) => {
      if (s.type === 'pong' && s.tile === w.winTile) options.push({ kind: 'set', index: i });
      if (s.type === 'chow' && w.winTile >= s.tile && w.winTile <= s.tile + 2) options.push({ kind: 'set', index: i });
    });
    for (const opt of options) candidates.push(scoreStandard(w, rules, d, opt, waits, common));
  }

  if (meldCount === 0) {
    const nico = decomposeNico(counts.slice());
    if (nico) {
      const items = [item('mahjong', 'Mah Jong', P.mahjong)];
      if (nico.quads >= 2) items.push(item('nico2Gong', 'Nico Nico with 2 Gongs', P.nico2Gong));
      else if (nico.quads === 1) items.push(item('nicoGong', 'Nico Nico with Gong', P.nicoGong));
      else items.push(item('nico', 'Nico Nico (7 pairs and a pong)', P.nico));
      candidates.push(finish([...items, ...common.special, ...suitItems(w, rules)], 'nico'));
    }
    const orph = decomposeOrphans(counts.slice());
    if (orph) {
      const items = [item('mahjong', 'Mah Jong', P.mahjong), item('orphans13', 'Thirteen Orphans', P.orphans13)];
      candidates.push(finish([...items, ...common.special], 'orphans'));
    }
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => b.total - a.total);
  return candidates[0];
}

/** Instant win on flowers (seven or eight). */
export function scoreFlowerWin(flowers, seatWind, minimum, rules) {
  const P = rules.points;
  if (flowers.length >= 8) {
    const items = [item('eightFlowers', 'Eight Flowers', P.eightFlowers), ...bouquetItems(flowers, rules)];
    return finish(items, 'eightFlowers');
  }
  return finish([item('sevenFlowers', 'Seven Flowers (instant win: round minimum)', minimum)], 'sevenFlowers');
}

function item(key, label, points) {
  return { key, label, points };
}

function finish(items, shape) {
  const kept = items.flat().filter((i) => i && i.points);
  return { total: kept.reduce((a, i) => a + i.points, 0), items: kept, shape };
}

function allTiles(w) {
  const tiles = w.concealed.slice();
  for (const m of w.melds) {
    if (m.type === 'chow') tiles.push(m.tile, m.tile + 1, m.tile + 2);
    else tiles.push(m.tile, m.tile, m.tile);
  }
  return tiles;
}

function bouquetItems(flowers, rules) {
  const P = rules.points;
  const out = [];
  const sets = [0, 0];
  const numbers = new Set();
  for (const f of flowers) { sets[flowerSet(f)]++; numbers.add(flowerNumber(f)); }
  let full = 0;
  if (sets[0] === 4) { out.push(item('bouquet', 'Bouquet (all four Flowers)', P.bouquet)); full++; }
  if (sets[1] === 4) { out.push(item('bouquet', 'Bouquet (all four Seasons)', P.bouquet)); full++; }
  if (!full && numbers.size === 4) out.push(item('mixedBouquet', 'Mixed Bouquet (numbers 1-4)', P.mixedBouquet));
  return out;
}

/** Items that do not depend on how the hand is split into sets. */
function commonItems(w, rules, waits) {
  const P = rules.points;
  const tiles = allTiles(w);
  const hasHonor = tiles.some(isHonor);
  const items = [];

  // Flowers
  if (w.flowers.length === 0 && !hasHonor) items.push(item('noFlowerNoHonor', 'No Flowers and No Honors', P.noFlowerNoHonor));
  else if (w.flowers.length === 0) items.push(item('noFlower', 'No Flowers', P.noFlower));
  else if (!hasHonor) items.push(item('noHonor', 'No Honors', P.noHonor));
  // All flowers on one line: 1 each, plus 1 for each numbered for your seat.
  if (w.flowers.length) {
    const seat = w.flowers.filter((f) => flowerNumber(f) === w.seatWind + 1).length;
    const pts = w.flowers.length * P.flowerEach + seat * P.seatFlower;
    items.push(item('flowers', `Flowers: ${w.flowers.length}${seat ? ` (+${seat} for your seat's flower${seat > 1 ? 's' : ''})` : ''}`, pts));
  }
  items.push(...bouquetItems(w.flowers, rules));

  // How the hand was won
  const winItems = [];
  if (w.method === 'tsumo') winItems.push(item('selfPick', 'Self Pick', P.selfPick));
  if (w.method === 'tsumo' && w.ctx.afterFlower) winItems.push(item('flowerWallDraw', 'Self Draw from Flower Wall', P.flowerWallDraw));
  if (w.method === 'tsumo' && w.ctx.lastTile) winItems.push(item('lastTile', 'Win Last Tile from Wall', P.lastTile));
  if (w.method === 'robgong') winItems.push(item('robGong', 'Robbing a Gong', P.robGong));
  const early = {
    heavenlyDealer: ['Dealer Wins First Tile (Heavenly)', P.heavenlyDealer],
    heavenlyNonDealer: ['Wins First Tile (Heavenly)', P.heavenlyNonDealer],
    earthly: ["Win on Dealer's First Discard (Earthly)", P.earthly],
    humanWithin4: ['Human Hand within 4 Tiles', P.humanWithin4],
    within7: ['Win within 7 Tiles in the Sea', P.within7],
  };
  if (w.ctx.early && early[w.ctx.early]) winItems.push(item(w.ctx.early, ...early[w.ctx.early]));

  return { base: items, win: winItems, special: [...items, ...winItems] };
}

function suitItems(w, rules) {
  const P = rules.points;
  const tiles = allTiles(w);
  const suits = new Set(tiles.filter(isSuited).map(suitOf));
  const hasHonor = tiles.some(isHonor);
  const hasWind = tiles.some(isWind);
  const hasDragon = tiles.some(isDragon);
  const out = [];
  if (suits.size === 0) out.push(item('pureHonor', 'Pure Honor Hand', P.pureHonor));
  else if (suits.size === 1 && !hasHonor) out.push(item('pure', 'Pure Suit, No Honors', P.pure));
  else if (suits.size === 1) out.push(item('semiPure', 'Semi-Pure (one suit with honors)', P.semiPure));
  else if (suits.size === 2 && !hasHonor && w.flowers.length === 0) out.push(item('twoSuitClean', 'Two Suits, No Honors, No Flowers', P.twoSuitClean));
  // Winds and dragons count as suits of their own (the card's "5 Suits"), so a
  // Two Suit Hand has no honors; the 15-point version also has no flowers.
  else if (suits.size === 2 && !hasHonor) out.push(item('twoSuit', 'Two Suit Hand', P.twoSuit));
  else if (suits.size === 3 && hasWind && hasDragon) out.push(item('fiveTypes', '5 Suits (3 suits, dragons and winds)', P.fiveTypes));

  // Special colour hands
  const others = (dragon) => tiles.filter((t) => t !== dragon);
  const pongOf = (k) => tiles.filter((t) => t === k).length >= 3;
  const onlySuit = (arr, s) => arr.length > 0 && arr.every((t) => isSuited(t) && suitOf(t) === s);
  if (pongOf(GREEN) && onlySuit(others(GREEN), 2)) out.push(item('jade', 'Jade Hand', P.jade));
  if (pongOf(RED) && onlySuit(others(RED), 0)) out.push(item('ruby', 'Ruby Hand', P.ruby));
  if (pongOf(WHITE) && onlySuit(others(WHITE), 1)) out.push(item('diamond', 'Diamond Hand', P.diamond));
  return out;
}

function tierItem(key, label, table, n) {
  let best = 0;
  for (const [k, v] of Object.entries(table)) if (n >= Number(k)) best = v;
  return best ? item(key, label, best) : null;
}

function scoreStandard(w, rules, d, opt, waits, common) {
  const P = rules.points;
  const ronLike = w.method !== 'tsumo';

  // Unified list of the five sets.
  const sets = [];
  for (const m of w.melds) {
    sets.push({ type: m.type, tile: m.tile, concealed: m.type === 'gong' ? !!m.concealed : false, melded: !m.concealed });
  }
  d.sets.forEach((s, i) => {
    const completedByDiscard = ronLike && opt.kind === 'set' && opt.index === i;
    sets.push({ type: s.type, tile: s.tile, concealed: !completedByDiscard, melded: false });
  });
  const pair = d.pair;
  const chows = sets.filter((s) => s.type === 'chow');
  const pongs = sets.filter((s) => s.type !== 'chow'); // pongs and gongs
  const gongs = sets.filter((s) => s.type === 'gong');
  const tiles = allTiles(w);
  const hasHonor = tiles.some(isHonor);

  const items = [item('mahjong', 'Mah Jong', P.mahjong)];
  if (w.closed) items.push(item('closing', 'Closing', P.closing));
  if (isSuited(pair) && [2, 5, 8].includes(rankOf(pair))) items.push(item('goodEye', 'Good Eye Pair (2/5/8)', P.goodEye));
  items.push(...common.base, ...common.win);

  // Waits
  const winSet = opt.kind === 'set' ? d.sets[opt.index] : null;
  const shanpon = winSet && winSet.type === 'pong';
  if (waits.length === 1) items.push(item('singleWait', 'True Single Wait', P.singleWait));
  else if (opt.kind === 'pair') items.push(item('singleWait', 'False Single Wait', P.singleWait));
  else if (shanpon && waits.length === 2) items.push(item('singleWait', 'Calling by Pairs', P.singleWait));

  // Concealed / exposed
  const exposedMelds = w.melds.filter((m) => !m.concealed).length;
  if (exposedMelds === 0) {
    items.push(w.method === 'tsumo'
      ? item('concealedTsumo', 'Fully Concealed (Self Draw)', P.concealedTsumo)
      : item('concealedRon', 'Fully Concealed', P.concealedRon));
  } else if (exposedMelds === 5) {
    items.push(w.method === 'tsumo'
      ? item('exposedTsumo', 'Fully Exposed (Self Draw)', P.exposedTsumo)
      : item('exposedRon', 'Fully Exposed (Pick from the Sea)', P.exposedRon));
  }

  items.push(...suitItems(w, rules));

  // Sheung hands
  if (chows.length === 5) {
    items.push(!hasHonor && w.flowers.length === 0
      ? item('allSheungClean', 'All Sheung, No Honors, No Flowers', P.allSheungClean)
      : item('allSheung', 'All Sheung', P.allSheung));
  }
  items.push(dragonRun(chows, P));
  items.push(stepUp(chows, P));
  items.push(brothersSisters(chows, P));
  items.push(...sistersDiffSuit(chows, P));

  // Pong hands
  if (pongs.length === 5) items.push(item('allPong', 'All Pong Hand', P.allPong));
  const concealedPongs = pongs.filter((s) => s.type === 'gong' || s.concealed).length; // all gongs count as concealed pongs
  if (concealedPongs === 5 && gongs.length === 0 && w.method === 'tsumo') {
    items.push(item('fiveConcealedTsumoNoGong', 'Five Concealed Pongs (no gong, self draw)', P.fiveConcealedTsumoNoGong));
  } else {
    items.push(tierItem('concealedPongs', `${concealedPongs} Concealed Pongs`, P.concealedPongs, concealedPongs));
  }
  items.push(sisterPongs(pongs, P));
  items.push(unclePongs(pongs, pair, P));

  // Winds and dragons
  items.push(...windDragonItems(pongs, pair, w, P));

  // Gongs
  for (const g of gongs) {
    items.push(g.concealed ? item('concealedGong', 'Concealed Gong', P.concealedGong) : item('exposedGong', 'Open Gong', P.exposedGong));
  }
  items.push(tierItem('gongCount', `Gong in ${gongs.length} Ways`, P.gongCount, gongs.length));

  // Terminals
  const anyTermOrHonor = tiles.some(isTerminalOrHonor);
  if (!anyTermOrHonor) items.push(item('simple', 'Simple Hand (no terminals, no honors)', P.simple));
  else if (tiles.every(isTerminalOrHonor) && tiles.some(isSuited)) {
    items.push(hasHonor
      ? item('allTerminalsHonors', 'All Terminals with Honors', P.allTerminalsHonors)
      : item('allTerminals', 'All Terminals, No Honors', P.allTerminals));
  }
  items.push(terminalPairs(pongs, chows, P));

  const result = finish(items, 'standard');
  // Chicken hand: nothing beyond the base.
  const extras = result.items.filter((i) => i.key !== 'mahjong' && i.key !== 'closing');
  if (extras.length === 0) return finish([item('mahjong', 'Mah Jong', P.mahjong), item('chicken', 'Chicken Hand', P.chicken)], 'standard');
  return result;
}

function dragonRun(chows, P) {
  // Pure: 123 456 789 in one suit. Mixed: 1-9 run spread across all three suits.
  for (let s = 0; s < 3; s++) {
    const need = [0, 3, 6].map((r) => chows.find((c) => c.tile === s * 9 + r));
    if (need.every(Boolean)) {
      return need.every((c) => !c.melded)
        ? item('pureDragonConcealed', 'Pure Hidden Dragon (1-9 same suit)', P.pureDragonConcealed)
        : item('pureDragon', 'Pure Dragon (1-9 same suit)', P.pureDragon);
    }
  }
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const p of perms) {
    const need = [0, 3, 6].map((r, i) => chows.find((c) => c.tile === p[i] * 9 + r));
    if (need.every(Boolean)) {
      return need.every((c) => !c.melded)
        ? item('mixDragonConcealed', 'Mix Dragon Concealed (1-9, three suits)', P.mixDragonConcealed)
        : item('mixDragon', 'Mix Dragon (1-9, three suits)', P.mixDragon);
    }
  }
  return null;
}

function stepUp(chows, P) {
  const ranks = new Set(chows.map((c) => rankOf(c.tile)));
  if (chows.length === 5) {
    const sorted = chows.map((c) => rankOf(c.tile)).sort((a, b) => a - b);
    if (sorted.every((r, i) => i === 0 || r === sorted[i - 1] + 1)) return item('allStepUp', 'All Step-Up Hand (5 sheungs)', P.allStepUp);
  }
  for (let r = 1; r <= 5; r++) {
    if (ranks.has(r) && ranks.has(r + 1) && ranks.has(r + 2)) return item('stepUp', 'Step-Up (3 sheungs)', P.stepUp);
  }
  return null;
}

function brothersSisters(chows, P) {
  // Brothers: identical sheungs in the same suit.
  const byTile = {};
  for (const c of chows) byTile[c.tile] = (byTile[c.tile] || 0) + 1;
  const most = Math.max(0, ...Object.values(byTile));
  return tierItem('brothers', `Brothers (${most} identical sheungs)`, P.brothers, most);
}

function sistersDiffSuit(chows, P) {
  // Sisters: sheungs with the same numbers in different suits.
  let best = 0;
  for (let r = 1; r <= 7; r++) {
    const same = chows.filter((c) => rankOf(c.tile) === r);
    const suits = new Set(same.map((c) => suitOf(c.tile)));
    if (suits.size >= 2) best = Math.max(best, same.length);
  }
  const it = tierItem('sisters', `Sisters (${best} sheungs, different suits)`, P.sisters, best);
  return it ? [it] : [];
}

function sisterPongs(pongs, P) {
  let best = 0;
  for (let r = 1; r <= 9; r++) {
    const n = new Set(pongs.filter((p) => isSuited(p.tile) && rankOf(p.tile) === r).map((p) => suitOf(p.tile))).size;
    best = Math.max(best, n);
  }
  return tierItem('sisterPongs', `Sister Pongs (${best} suits)`, P.sisterPongs, best);
}

function unclePongs(pongs, pair, P) {
  let best = 0;
  let withPair = false;
  for (let s = 0; s < 3; s++) {
    const has = new Set(pongs.filter((p) => isSuited(p.tile) && suitOf(p.tile) === s).map((p) => rankOf(p.tile)));
    for (let r = 1; r <= 9; r++) {
      let n = 0;
      while (has.has(r + n)) n++;
      if (n > best) best = n;
      if (n >= 5) {
        const next = s * 9 + (r + n) - 1;
        const prev = s * 9 + (r - 1) - 1;
        if ((r + n <= 9 && pair === next) || (r > 1 && pair === prev)) withPair = true;
      }
    }
  }
  if (best >= 5 && withPair) return item('unclePongsWithPair', 'Uncle Pongs (5 in a row plus pair)', P.unclePongsWithPair);
  return tierItem('unclePongs', `Uncle Pongs (${best} in a row)`, P.unclePongs, best);
}

function windDragonItems(pongs, pair, w, P) {
  const out = [];
  const windPongs = pongs.filter((p) => isWind(p.tile)).map((p) => p.tile);
  const dragonPongs = pongs.filter((p) => isDragon(p.tile)).map((p) => p.tile);
  const windPair = isWind(pair);
  const dragonPair = isDragon(pair);

  // Wind patterns replace the 1-point-per-wind-pong item; seat/round winds always score.
  let windPattern = null;
  if (windPongs.length === 4) windPattern = item('big4Winds', 'Big 4 Winds', P.big4Winds);
  else if (windPongs.length === 3 && windPair) windPattern = item('little4Winds', 'Little 4 Winds', P.little4Winds);
  else if (windPongs.length === 3) windPattern = item('big3Winds', 'Big 3 Winds', P.big3Winds);
  else if (windPongs.length === 2 && windPair) windPattern = item('little3Winds', 'Little 3 Winds', P.little3Winds);
  if (windPattern) out.push(windPattern);
  for (const t of windPongs) {
    if (!windPattern) out.push(item('windPong', 'Pong of Winds', P.windPong));
    if (t === EAST + w.seatWind) out.push(item('seatWind', 'Pong of Seat Wind', P.seatWind));
    if (t === EAST + w.roundWind) out.push(item('roundWind', 'Pong of Round Wind', P.roundWind));
  }

  if (dragonPongs.length === 3) out.push(item('bigDragons', 'Big Dragons (3 pongs)', P.bigDragons));
  else if (dragonPongs.length === 2 && dragonPair) out.push(item('littleDragons', 'Little Dragons (2 pongs and pair)', P.littleDragons));
  else for (let i = 0; i < dragonPongs.length; i++) out.push(item('dragonPong', 'Dragon Pong', P.dragonPong));
  return out;
}

function terminalPairs(pongs, chows, P) {
  // Terminal pongs: 111 and 999 in the same suit. Terminal sheungs: 123 and 789 in the same suit.
  let pongSuits = 0;
  let chowSuits = 0;
  for (let s = 0; s < 3; s++) {
    const has = (t) => pongs.some((p) => p.tile === t);
    if (has(s * 9) && has(s * 9 + 8)) pongSuits++;
    const hasC = (t) => chows.some((c) => c.tile === t);
    if (hasC(s * 9) && hasC(s * 9 + 6)) chowSuits++;
  }
  const out = [];
  if (pongSuits >= 2) out.push(item('terminalPongTwoSuits', 'Terminal Pongs in 2 Suits', P.terminalPongTwoSuits));
  else if (pongSuits === 1) out.push(item('terminalPongPure', 'Terminal Pongs (111, 999) Pure', P.terminalPongPure));
  if (chowSuits >= 2) out.push(item('terminalSheungTwoSuits', 'Terminal Sheungs in 2 Suits', P.terminalSheungTwoSuits));
  else if (chowSuits === 1) out.push(item('terminalSheungPure', 'Terminal Sheung Pure (123, 789)', P.terminalSheungPure));
  return out.length ? out : null;
}
