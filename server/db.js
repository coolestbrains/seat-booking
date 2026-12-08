const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const ROWS = 'ABCDEFGHIJKLMNOPQRST'.split(''); // 20 rows
const SEATS_PER_ROW = 25;                     // 20 x 25 = 500 seats

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

function verifyPassword(password, salt, expectedHash) {
  const { hash } = hashPassword(password, salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(expectedHash, 'hex'));
}

function openDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      salt          TEXT NOT NULL,
      role          TEXT NOT NULL CHECK (role IN ('admin','user')),
      created_at    INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token      TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS seats (
      id           INTEGER PRIMARY KEY,
      label        TEXT NOT NULL UNIQUE,
      row_label    TEXT NOT NULL,
      seat_number  INTEGER NOT NULL,
      status       TEXT NOT NULL DEFAULT 'available'
                   CHECK (status IN ('available','held','confirmed')),
      user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
      held_at      INTEGER,
      expires_at   INTEGER,
      confirmed_at INTEGER,
      CHECK ((status = 'available') = (user_id IS NULL))
    );

    -- R2: a user can own at most one seat (held or confirmed), enforced by the DB itself.
    CREATE UNIQUE INDEX IF NOT EXISTS ux_seats_one_per_user ON seats(user_id) WHERE user_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS ix_seats_expiry ON seats(status, expires_at);

    CREATE TABLE IF NOT EXISTS seat_events (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      seat_id INTEGER NOT NULL,
      user_id INTEGER,
      action  TEXT NOT NULL,
      at      INTEGER NOT NULL
    );

    -- App-wide settings, e.g. whether the booking event is open.
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // Booking starts closed: an admin must open the event before users can hold or confirm.
  const seedSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  seedSetting.run('booking_open', '0');
  seedSetting.run('event_name', '');
  seedSetting.run('booking_changed_at', '0');

  // Seed the 500 seats.
  const seatCount = db.prepare('SELECT COUNT(*) AS c FROM seats').get().c;
  if (seatCount === 0) {
    const insert = db.prepare('INSERT INTO seats (id, label, row_label, seat_number) VALUES (?, ?, ?, ?)');
    db.transaction(() => {
      let id = 1;
      for (const row of ROWS) {
        for (let n = 1; n <= SEATS_PER_ROW; n++) {
          insert.run(id++, `${row}${String(n).padStart(2, '0')}`, row, n);
        }
      }
    })();
  }

  // Seed the two demo accounts.
  const seedUser = (username, password, role) => {
    if (!db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
      const { hash, salt } = hashPassword(password);
      db.prepare('INSERT INTO users (username, password_hash, salt, role, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(username, hash, salt, role, Date.now());
    }
  };
  seedUser('admin', 'admin123', 'admin');
  seedUser('user', 'user123', 'user');

  return db;
}

module.exports = { openDb, hashPassword, verifyPassword, ROWS, SEATS_PER_ROW };
