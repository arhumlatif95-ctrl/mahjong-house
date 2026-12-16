// A simple bot: keeps its hand concealed (concealed self-draws reach the
// minimum most easily on this card), claims wins and honor pongs, and discards
// the tile that is least connected to the rest of its hand.

import { isSuited, isDragon, isWind, rankOf, suitOf, EAST, toCounts } from './tiles.js';
import { waitingTiles } from './hand.js';

function tileValue(tile, counts) {
  let v = 0;
  const n = counts[tile];
  if (n >= 2) v += 6 * (n - 1);
  if (isSuited(tile)) {
    const r = rankOf(tile);
    const s = suitOf(tile);
    for (const d of [-2, -1, 1, 2]) {
      const rr = r + d;
      if (rr < 1 || rr > 9) continue;
      if (counts[s * 9 + rr - 1]) v += Math.abs(d) === 1 ? 3 : 2;
    }
    if (r === 1 || r === 9) v -= 1;
  } else {
    v -= 1;
  }
  return v;
}

/** Choose an action for `seat` given the hand's view and the seat's options. */
export function botAction(game, seat) {
  const o = game.optionsFor(seat);
  if (!o) return null;
  if (o.win) return { type: 'win' };

  if (o.kind === 'claim') {
    const t = o.tile;
    const p = game.players[seat];
    const myWind = EAST + game.seatWind(seat);
    const roundWind = EAST + game.roundWind;
    if (o.gong && (isDragon(t) || t === myWind || t === roundWind)) return { type: 'gong' };
    if (o.pong && (isDragon(t) || t === myWind || t === roundWind)) return { type: 'pong' };
    // Late in the hand, take pongs that lead straight to a ready hand.
    if (o.pong && game.liveRemaining < 40) {
      const after = p.concealed.slice();
      after.splice(after.indexOf(t), 1);
      after.splice(after.indexOf(t), 1);
      for (const d of new Set(after)) {
        const rest = after.slice();
        rest.splice(rest.indexOf(d), 1);
        if (waitingTiles(rest, p.melds.length + 1).length) return { type: 'pong' };
      }
    }
    return { type: 'pass' };
  }

  // Own turn.
  const p = game.players[seat];
  if (o.gongs.length) return { type: 'gong', tile: o.gongs[0].tile };

  // Prefer discards that leave a ready hand with the most winning tiles.
  let best = null;
  for (const d of o.discard) {
    const rest = p.concealed.slice();
    rest.splice(rest.indexOf(d), 1);
    const waits = waitingTiles(rest, p.melds.length).length;
    if (waits && (!best || waits > best.waits)) best = { tile: d, waits };
  }
  // Ready after this discard: close first for the 5 points, then throw.
  if (best && o.canClose) return { type: 'close' };
  if (best) return { type: 'discard', tile: best.tile };

  const counts = toCounts(p.concealed);
  let pick = o.discard[0];
  let low = Infinity;
  for (const d of o.discard) {
    let v = tileValue(d, counts);
    if (isWind(d) && d !== EAST + game.seatWind(seat) && d !== EAST + game.roundWind && counts[d] < 2) v -= 2;
    if (v < low) { low = v; pick = d; }
  }
  return { type: 'discard', tile: pick };
}
