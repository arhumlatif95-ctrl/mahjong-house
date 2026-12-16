# Mahjong House

A website for live Taiwanese 16-tile mahjong, played over WebSockets and scored with the group's house card.

- **Game engine:** dealing, flowers and replacements, sheung/pong/gong claims with the right priority, robbing a gong, draws, and a dealer/round rotation through the East to North rounds.
- **Scoring:** the whole house card, with the round minimum (20/22/24/26) enforced and a breakdown shown after each hand. See [RULES.md](RULES.md) for how each line of the card was read, and for the questions still open.
- **Accounts:** username and password (scrypt hashes, HttpOnly session cookies, rate-limited sign-in).
- **Leaderboard:** total points, games won, average per game and best hand, plus a profile page with recent games.
- **Tables:** a lobby of open tables and in-table chat. The host can fill empty seats with bots. If someone disconnects or leaves mid-game, a bot covers their seat until they return. Each turn has a timer.

## Run it

Requires Node.js 22.5 or newer (the database is Node's built-in SQLite).

```bash
npm install
npm start            # http://localhost:3000
```

Open the site in two or more browsers (or a private window) to try it with several accounts. To play solo, create a table and add three bots.

```bash
npm test             # rules, scoring and full multiplayer games over real sockets
npm run simulate     # 300 bot-only matches, checking tile counts and zero-sum scores
```

## Settings

All settings are environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 3000 | HTTP port |
| `DB_FILE` | `data/mahjong.db` | SQLite file |
| `COOKIE_SECURE` | off | Set to `1` when the site is served over HTTPS |
| `TURN_SECONDS` | 30 | Time to discard before the tile you drew is discarded for you |
| `CLAIM_SECONDS` | 10 | Time to claim a discard before you pass automatically |
| `NEXT_HAND_SECONDS` | 300 | After a hand, the next starts when every player presses Ready; this is the fallback if someone never does |
| `AWAY_SECONDS` | 15 | Grace period after a disconnect before a bot covers the seat |
| `BOT_DELAY_MS` | 1000 | How long bots take to play |
| `RANKED_WITH_BOTS` | off | Set to `1` to count games with bots on the leaderboard |

Point values are in `src/engine/rules.js`.

## Deploying

The server is a single Node process with no build step. Run it on any host that keeps a Node process running (for example a small VPS, Render, Railway or Fly.io):

1. Put it behind HTTPS and set `COOKIE_SECURE=1`. The proxy must pass WebSocket upgrades on `/ws`.
2. Keep `DB_FILE` on a persistent disk so accounts and the leaderboard survive restarts.
3. Run **one** instance. Live tables are held in memory, so a restart ends the games in progress (accounts and finished games are saved).

A `Dockerfile` is included: `docker build -t mahjong . && docker run -p 3000:3000 -v mahjong-data:/app/data mahjong`.

## Project layout

```
src/engine/   tiles.js, hand.js (shapes and waits), scoring.js, rules.js (point values),
              game.js (one hand and a full match), bot.js
src/server/   index.js (HTTP and WebSocket), tables.js (live tables, timers, bots), db.js, auth.js
public/       the browser client (no framework, no build)
test/         scoring tests and end-to-end multiplayer tests
```

## Not built yet

Spectating, private and invite-only tables, password reset, rating systems such as Elo, and running several server instances.
