// SQLite storage (Node's built-in node:sqlite, so there is nothing native to compile).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      pass_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS matches (
      id INTEGER PRIMARY KEY,
      table_name TEXT,
      rounds INTEGER,
      ranked INTEGER,
      hands INTEGER,
      started_at INTEGER,
      ended_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS match_players (
      match_id INTEGER REFERENCES matches(id),
      seat INTEGER,
      user_id INTEGER,
      name TEXT,
      score INTEGER,
      place INTEGER
    );
    CREATE TABLE IF NOT EXISTS stats (
      user_id INTEGER PRIMARY KEY REFERENCES users(id),
      matches INTEGER NOT NULL DEFAULT 0,
      firsts INTEGER NOT NULL DEFAULT 0,
      points INTEGER NOT NULL DEFAULT 0,
      hands_won INTEGER NOT NULL DEFAULT 0,
      best_hand INTEGER NOT NULL DEFAULT 0,
      best_hand_desc TEXT
    );
  `);

  const q = {
    createUser: db.prepare('INSERT INTO users (username, pass_hash, created_at) VALUES (?, ?, ?)'),
    userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
    userById: db.prepare('SELECT id, username FROM users WHERE id = ?'),
    createSession: db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)'),
    session: db.prepare('SELECT s.user_id AS id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
    purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    insertMatch: db.prepare('INSERT INTO matches (table_name, rounds, ranked, hands, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)'),
    insertPlayer: db.prepare('INSERT INTO match_players (match_id, seat, user_id, name, score, place) VALUES (?, ?, ?, ?, ?, ?)'),
    ensureStats: db.prepare('INSERT OR IGNORE INTO stats (user_id) VALUES (?)'),
    addStats: db.prepare(`UPDATE stats SET matches = matches + 1, firsts = firsts + ?, points = points + ?, hands_won = hands_won + ?,
      best_hand_desc = CASE WHEN ? > best_hand THEN ? ELSE best_hand_desc END,
      best_hand = MAX(best_hand, ?) WHERE user_id = ?`),
    myStats: db.prepare('SELECT * FROM stats WHERE user_id = ?'),
    recent: db.prepare(`SELECT m.id, m.table_name, m.ended_at, m.ranked, mp.score, mp.place FROM match_players mp
      JOIN matches m ON m.id = mp.match_id WHERE mp.user_id = ? ORDER BY m.id DESC LIMIT 10`),
  };

  const ORDER = {
    points: 'st.points DESC, st.firsts DESC',
    wins: 'st.firsts DESC, st.points DESC',
    best: 'st.best_hand DESC, st.points DESC',
    average: 'CAST(st.points AS REAL) / st.matches DESC, st.matches DESC',
  };

  return {
    raw: db,
    createUser: (username, hash) => Number(q.createUser.run(username, hash, Date.now()).lastInsertRowid),
    userByName: (name) => q.userByName.get(name),
    userById: (id) => q.userById.get(id),
    createSession: (token, userId, ttlMs) => q.createSession.run(token, userId, Date.now() + ttlMs),
    sessionUser: (token) => (token ? q.session.get(token, Date.now()) : undefined),
    deleteSession: (token) => q.deleteSession.run(token),
    purgeSessions: () => q.purgeSessions.run(Date.now()),

    /** players: [{seat, userId|null, name, score, place, handsWon, bestHand, bestHandDesc}] */
    recordMatch({ tableName, rounds, ranked, hands, startedAt, players }) {
      db.exec('BEGIN');
      try {
        const id = Number(q.insertMatch.run(tableName, rounds, ranked ? 1 : 0, hands, startedAt, Date.now()).lastInsertRowid);
        for (const p of players) {
          q.insertPlayer.run(id, p.seat, p.userId ?? null, p.name, p.score, p.place);
          if (ranked && p.userId) {
            q.ensureStats.run(p.userId);
            q.addStats.run(p.place === 1 && p.score > 0 ? 1 : 0, p.score, p.handsWon, p.bestHand, p.bestHandDesc ?? null, p.bestHand, p.userId);
          }
        }
        db.exec('COMMIT');
        return id;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },

    leaderboard(sort = 'points', limit = 50, minMatches = 1) {
      const order = ORDER[sort] || ORDER.points;
      return db.prepare(`SELECT u.username, st.matches, st.firsts, st.points, st.hands_won, st.best_hand, st.best_hand_desc,
          ROUND(CAST(st.points AS REAL) / st.matches, 1) AS average
        FROM stats st JOIN users u ON u.id = st.user_id
        WHERE st.matches >= ? ORDER BY ${order} LIMIT ?`).all(minMatches, limit);
    },

    profile(userId) {
      return { stats: q.myStats.get(userId) || null, recent: q.recent.all(userId) };
    },
  };
}
