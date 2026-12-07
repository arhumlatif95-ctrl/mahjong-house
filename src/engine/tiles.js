// Tile kinds are small integers so hands can be held as count arrays.
//   0-8   characters (萬) 1-9
//   9-17  circles (筒) 1-9
//   18-26 bamboo (條) 1-9
//   27-30 winds East, South, West, North
//   31-33 dragons Red (中), Green (發), White (白)
//   34-37 flowers 1-4 (梅 蘭 菊 竹)
//   38-41 seasons 1-4 (春 夏 秋 冬)

export const SUITS = ['m', 'p', 's'];
export const SUIT_NAMES = ['Characters', 'Circles', 'Bamboo'];
export const WIND_NAMES = ['East', 'South', 'West', 'North'];
export const DRAGON_NAMES = ['Red', 'Green', 'White'];

export const EAST = 27;
export const RED = 31;
export const GREEN = 32;
export const WHITE = 33;
export const NUM_PLAYABLE = 34; // kinds that can be in a hand
export const NUM_KINDS = 42;

export const isSuited = (k) => k < 27;
export const isHonor = (k) => k >= 27 && k < 34;
export const isWind = (k) => k >= 27 && k <= 30;
export const isDragon = (k) => k >= 31 && k <= 33;
export const isFlower = (k) => k >= 34;
export const suitOf = (k) => (k < 27 ? Math.floor(k / 9) : -1);
export const rankOf = (k) => (k < 27 ? (k % 9) + 1 : 0);
export const isTerminal = (k) => k < 27 && (k % 9 === 0 || k % 9 === 8);
export const isTerminalOrHonor = (k) => isTerminal(k) || isHonor(k);
export const tileOf = (suit, rank) => suit * 9 + rank - 1;

/** Flower number 1-4 (both flowers and seasons). */
export const flowerNumber = (k) => ((k - 34) % 4) + 1;
/** 0 = flowers set, 1 = seasons set. */
export const flowerSet = (k) => (k < 38 ? 0 : 1);

export function tileName(k) {
  if (k < 27) return `${rankOf(k)} ${SUIT_NAMES[suitOf(k)]}`;
  if (isWind(k)) return `${WIND_NAMES[k - 27]} Wind`;
  if (isDragon(k)) return `${DRAGON_NAMES[k - 31]} Dragon`;
  return `${flowerSet(k) === 0 ? 'Flower' : 'Season'} ${flowerNumber(k)}`;
}

/** The full 144-tile set. */
export function fullSet() {
  const tiles = [];
  for (let k = 0; k < NUM_PLAYABLE; k++) for (let i = 0; i < 4; i++) tiles.push(k);
  for (let k = 34; k < NUM_KINDS; k++) tiles.push(k);
  return tiles;
}

/** Small deterministic PRNG (mulberry32) so games can be replayed from a seed. */
export function makeRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export const sortTiles = (tiles) => tiles.slice().sort((a, b) => a - b);

export function toCounts(tiles) {
  const c = new Array(NUM_PLAYABLE).fill(0);
  for (const t of tiles) if (t < NUM_PLAYABLE) c[t]++;
  return c;
}

/** Parse a compact notation like "123m 456p EE CCC" for tests. Honors: E S W N C(red) F(green) P(white). */
export function parse(str) {
  const out = [];
  const honors = { E: 27, S: 28, W: 29, N: 30, C: 31, F: 32, P: 33 };
  for (const group of str.trim().split(/\s+/)) {
    if (!group) continue;
    const last = group[group.length - 1];
    if ('mps'.includes(last)) {
      const suit = 'mps'.indexOf(last);
      for (const ch of group.slice(0, -1)) out.push(tileOf(suit, Number(ch)));
    } else if (last === 'f' || last === 'g') {
      const base = last === 'f' ? 34 : 38;
      for (const ch of group.slice(0, -1)) out.push(base + Number(ch) - 1);
    } else {
      for (const ch of group) {
        if (!(ch in honors)) throw new Error(`bad tile ${ch}`);
        out.push(honors[ch]);
      }
    }
  }
  return out;
}
