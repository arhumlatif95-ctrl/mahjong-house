// Hand analysis: splitting a hand into sets, special shapes and waits.
// A winning hand is 17 tiles: five sets (pong/gong/sheung) plus a pair,
// or one of the special concealed shapes (Nico Nico, Thirteen Orphans).

import { NUM_PLAYABLE, isSuited, rankOf, toCounts } from './tiles.js';

export const ORPHANS = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];

function decomposeSets(counts, need, start, sets, out) {
  if (need === 0) {
    for (let i = start; i < NUM_PLAYABLE; i++) if (counts[i]) return;
    out.push(sets.slice());
    return;
  }
  let i = start;
  while (i < NUM_PLAYABLE && counts[i] === 0) i++;
  if (i >= NUM_PLAYABLE) return;
  if (counts[i] >= 3) {
    counts[i] -= 3;
    sets.push({ type: 'pong', tile: i });
    decomposeSets(counts, need - 1, i, sets, out);
    sets.pop();
    counts[i] += 3;
  }
  if (isSuited(i) && rankOf(i) <= 7 && counts[i + 1] > 0 && counts[i + 2] > 0) {
    counts[i]--; counts[i + 1]--; counts[i + 2]--;
    sets.push({ type: 'chow', tile: i });
    decomposeSets(counts, need - 1, i, sets, out);
    sets.pop();
    counts[i]++; counts[i + 1]++; counts[i + 2]++;
  }
}

/** All ways to split concealed counts into `need` sets plus one pair. */
export function decomposeStandard(counts, need) {
  const out = [];
  for (let p = 0; p < NUM_PLAYABLE; p++) {
    if (counts[p] < 2) continue;
    counts[p] -= 2;
    const found = [];
    decomposeSets(counts, need, 0, [], found);
    counts[p] += 2;
    for (const sets of found) out.push({ pair: p, sets });
  }
  return out;
}

/** Nico Nico: seven pairs and a pong (17 concealed tiles). Four of a kind counts as two pairs (a "gong"). */
export function decomposeNico(counts) {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total !== 17) return null;
  let best = null;
  for (let k = 0; k < NUM_PLAYABLE; k++) {
    if (counts[k] < 3) continue;
    counts[k] -= 3;
    let ok = true;
    let quads = 0;
    for (let i = 0; i < NUM_PLAYABLE; i++) {
      if (counts[i] % 2) { ok = false; break; }
      if (counts[i] === 4) quads++;
    }
    counts[k] += 3;
    if (ok && (!best || quads > best.quads)) best = { pong: k, quads };
  }
  return best;
}

/** Thirteen Orphans (16-tile form): one of each terminal and honor, one extra orphan to pair, plus any set. */
export function decomposeOrphans(counts) {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total !== 17) return null;
  for (const k of ORPHANS) if (counts[k] < 1) return null;
  const c = counts.slice();
  for (const k of ORPHANS) c[k]--;
  for (const k of ORPHANS) {
    if (c[k] < 1) continue;
    c[k]--;
    const sets = [];
    decomposeSets(c, 1, 0, [], sets);
    c[k]++;
    if (sets.length) return { pair: k, set: sets[0][0] };
  }
  return null;
}

/** Is this concealed portion (with `meldCount` sets already exposed) a complete hand shape? */
export function isCompleteShape(concealed, meldCount) {
  const counts = toCounts(concealed);
  if (decomposeStandard(counts, 5 - meldCount).length) return true;
  if (meldCount === 0 && (decomposeNico(counts) || decomposeOrphans(counts))) return true;
  return false;
}

/** Tile kinds that would complete a 16-tile-equivalent hand. */
export function waitingTiles(concealed, meldCount) {
  const waits = [];
  for (let k = 0; k < NUM_PLAYABLE; k++) {
    if (isCompleteShape([...concealed, k], meldCount)) waits.push(k);
  }
  return waits;
}
