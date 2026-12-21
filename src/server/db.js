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
    CREATE TABLE IF NOT EXISTS access_codes (
      code TEXT PRIMARY KEY,
      days INTEGER NOT NULL,
      note TEXT,
      created_at INTEGER NOT NULL,
      created_by INTEGER,
      used_by INTEGER REFERENCES users(id),
      used_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS access_log (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      at INTEGER NOT NULL,
      days INTEGER NOT NULL,
      how TEXT NOT NULL,
      by_user INTEGER
    );
  `);
  // Member details and paid-until date, added to databases created before memberships.
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  for (const [name, type] of [['full_name', 'TEXT'], ['phone', 'TEXT'], ['email', 'TEXT'], ['access_until', 'INTEGER NOT NULL DEFAULT 0'], ['last_seen', 'INTEGER'], ['must_change_password', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!cols.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
  }

  const q = {
    createUser: db.prepare('INSERT INTO users (username, pass_hash, created_at, full_name, phone, email) VALUES (?, ?, ?, ?, ?, ?)'),
    userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
    userById: db.prepare('SELECT id, username FROM users WHERE id = ?'),
    createSession: db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)'),
    session: db.prepare('SELECT s.user_id AS id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?'),
    accessUntil: db.prepare('SELECT access_until FROM users WHERE id = ?'),
    setAccess: db.prepare('UPDATE users SET access_until = ? WHERE id = ?'),
    logAccess: db.prepare('INSERT INTO access_log (user_id, at, days, how, by_user) VALUES (?, ?, ?, ?, ?)'),
    insertCode: db.prepare('INSERT INTO access_codes (code, days, note, created_at, created_by) VALUES (?, ?, ?, ?, ?)'),
    getCode: db.prepare('SELECT * FROM access_codes WHERE code = ?'),
    useCode: db.prepare('UPDATE access_codes SET used_by = ?, used_at = ? WHERE code = ? AND used_by IS NULL'),
    touch: db.prepare('UPDATE users SET last_seen = ? WHERE id = ?'),
    members: db.prepare(`SELECT u.id, u.username, u.full_name, u.phone, u.email, u.created_at, u.access_until, u.last_seen,
        COALESCE(st.matches, 0) AS ranked_games
      FROM users u LEFT JOIN stats st ON st.user_id = u.id ORDER BY u.created_at DESC`),
    codes: db.prepare(`SELECT c.code, c.days, c.note, c.created_at, c.used_at, u.username AS used_by_name, u.full_name AS used_by_full
      FROM access_codes c LEFT JOIN users u ON u.id = c.used_by ORDER BY c.created_at DESC LIMIT 200`),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
    deleteUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?'),
    setPassword: db.prepare('UPDATE users SET pass_hash = ?, must_change_password = ? WHERE id = ?'),
    passInfo: db.prepare('SELECT pass_hash, must_change_password FROM users WHERE id = ?'),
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
    createUser: (username, hash, info = {}) => Number(q.createUser.run(username, hash, Date.now(), info.fullName ?? null, info.phone ?? null, info.email ?? null).lastInsertRowid),
    userByName: (name) => q.userByName.get(name),
    userById: (id) => q.userById.get(id),
    createSession: (token, userId, ttlMs) => q.createSession.run(token, userId, Date.now() + ttlMs),
    sessionUser: (token) => (token ? q.session.get(token, Date.now()) : undefined),
    deleteSession: (token) => q.deleteSession.run(token),
    /** Sign the user out everywhere except (optionally) the given session. */
    deleteUserSessions: (userId, keepToken = '') => q.deleteUserSessions.run(userId, keepToken),
    setPassword: (userId, hash, mustChange) => q.setPassword.run(hash, mustChange ? 1 : 0, userId),
    passInfo: (userId) => q.passInfo.get(userId),
    purgeSessions: () => q.purgeSessions.run(Date.now()),

    // ---------- memberships ----------
    accessUntil: (userId) => q.accessUntil.get(userId)?.access_until ?? 0,
    hasAccess: (userId) => (q.accessUntil.get(userId)?.access_until ?? 0) > Date.now(),
    touch: (userId) => q.touch.run(Date.now(), userId),
    /** Add (or with negative days, remove) membership time. Adds on top of time already left. */
    extendAccess(userId, days, how, byUser = null) {
      const now = Date.now();
      const current = q.accessUntil.get(userId)?.access_until ?? 0;
      const base = days > 0 ? Math.max(current, now) : current;
      const until = Math.max(0, base + days * 86400000);
      q.setAccess.run(until, userId);
      q.logAccess.run(userId, now, days, how, byUser);
      return until;
    },
    endAccess(userId, byUser) {
      q.setAccess.run(0, userId);
      q.logAccess.run(userId, Date.now(), 0, 'ended', byUser);
    },
    createCode: (code, days, note, byUser) => q.insertCode.run(code, days, note ?? null, Date.now(), byUser ?? null),
    getCode: (code) => q.getCode.get(code),
    /** Redeem a single-use code. Returns the new paid-until time, or null if it was already used. */
    redeemCode(code, userId) {
      db.exec('BEGIN');
      try {
        const c = q.getCode.get(code);
        if (!c || c.used_by != null) { db.exec('ROLLBACK'); return null; }
        q.useCode.run(userId, Date.now(), code);
        const until = this.extendAccess(userId, c.days, `code ${code}`);
        db.exec('COMMIT');
        return until;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    members: () => q.members.all(),
    codes: () => q.codes.all(),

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
