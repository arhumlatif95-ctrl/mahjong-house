// Plays full bot-only matches and checks invariants. Usage: node scripts/simulate.js [matches]
import { Match } from '../src/engine/game.js';
import { botAction } from '../src/engine/bot.js';

const N = Number(process.argv[2] || 200);
const stats = { hands: 0, wins: 0, draws: 0, tsumo: 0, ron: 0, flowers: 0, robgong: 0, totals: [], items: {} };

function checkTiles(h) {
  let n = 0;
  for (const p of h.players) {
    n += p.concealed.length + p.flowers.length + p.discards.filter((d) => !d.claimed).length;
    for (const m of p.melds) n += m.type === 'gong' ? 4 : 3;
  }
  // claimed discards live in melds; robbed-gong tile sits in winner's hand
  n += h.remaining;
  if (h.pendingAddedGong) n++;
  if (n !== 144) throw new Error(`tile count ${n} on hand ${h.handNumber} seed ${h.seed}`);
}

for (let m = 0; m < N; m++) {
  const match = new Match({ rounds: 1, seed: 1000 + m });
  while (!match.over) {
    const h = match.startHand();
    let steps = 0;
    while (h.phase !== 'ended') {
      if (++steps > 2000) throw new Error('stuck');
      let acted = false;
      for (let s = 0; s < 4; s++) {
        const a = botAction(h, s);
        if (a) { h.act(s, a); acted = true; break; }
      }
      if (!acted) throw new Error(`no one can act, phase ${h.phase}`);
      if (h.phase !== 'ended') checkTiles(h);
      for (const p of h.players) {
        const size = p.concealed.length + p.melds.length * 3;
        if (size !== 16 && size !== 17) throw new Error(`hand size ${size}`);
      }
    }
    stats.hands++;
    if (h.result.type === 'win') {
      stats.wins++;
      stats[h.result.method]++;
      stats.totals.push(h.result.score.total);
      for (const it of h.result.score.items) stats.items[it.key] = (stats.items[it.key] || 0) + 1;
      if (h.result.score.total < h.minimum && h.result.method !== 'flowers') throw new Error('win below minimum');
    } else stats.draws++;
    match.finishHand();
    if (match.scores.reduce((a, b) => a + b, 0) !== 0) throw new Error('scores not zero-sum');
  }
}
stats.totals.sort((a, b) => a - b);
const t = stats.totals;
console.log(JSON.stringify({ matches: N, hands: stats.hands, wins: stats.wins, draws: stats.draws, tsumo: stats.tsumo, ron: stats.ron, flowers: stats.flowers, robgong: stats.robgong,
  medianScore: t[Math.floor(t.length / 2)], maxScore: t.at(-1) }, null, 0));
console.log(Object.entries(stats.items).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(' '));
