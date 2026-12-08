const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { exec } = require('child_process');
const express = require('express');
const { openDb, hashPassword, verifyPassword } = require('./db');

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const PORT = Number(process.env.PORT || 3000);
const HOLD_MS = Number(process.env.HOLD_SECONDS || 300) * 1000; // 5 minutes
const SESSION_MS = 12 * 60 * 60 * 1000;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'seats.db');
const CLIENT_DIR = path.join(__dirname, '..', 'client', 'dist', 'client', 'browser');

const db = openDb(DB_FILE);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ---------------------------------------------------------------------------
// Prepared statements
// ---------------------------------------------------------------------------
const q = {
  userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
  insertUser: db.prepare('INSERT INTO users (username, password_hash, salt, role, created_at) VALUES (?, ?, ?, ?, ?)'),
  insertSession: db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
  purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  sessionUser: db.prepare(`
    SELECT u.id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > ?`),

  allSeats: db.prepare('SELECT * FROM seats ORDER BY id'),
  allSeatsAdmin: db.prepare(`
    SELECT s.*, u.username FROM seats s LEFT JOIN users u ON u.id = s.user_id ORDER BY s.id`),
  seatById: db.prepare('SELECT * FROM seats WHERE id = ?'),
  seatByUser: db.prepare('SELECT * FROM seats WHERE user_id = ?'),
  expiredSeats: db.prepare(`SELECT * FROM seats WHERE status = 'held' AND expires_at <= ?`),

  hold: db.prepare(`
    UPDATE seats SET status = 'held', user_id = ?, held_at = ?, expires_at = ?, confirmed_at = NULL
    WHERE id = ? AND status = 'available'`),
  confirm: db.prepare(`
    UPDATE seats SET status = 'confirmed', confirmed_at = ?, expires_at = NULL
    WHERE id = ? AND user_id = ? AND status = 'held' AND expires_at > ?`),
  releaseOwn: db.prepare(`
    UPDATE seats SET status = 'available', user_id = NULL, held_at = NULL, expires_at = NULL, confirmed_at = NULL
    WHERE id = ? AND user_id = ? AND status = 'held'`),
  releaseAny: db.prepare(`
    UPDATE seats SET status = 'available', user_id = NULL, held_at = NULL, expires_at = NULL, confirmed_at = NULL
    WHERE id = ?`),
  releaseExpired: db.prepare(`
    UPDATE seats SET status = 'available', user_id = NULL, held_at = NULL, expires_at = NULL, confirmed_at = NULL
    WHERE status = 'held' AND expires_at <= ?`),
  resetAll: db.prepare(`
    UPDATE seats SET status = 'available', user_id = NULL, held_at = NULL, expires_at = NULL, confirmed_at = NULL
    WHERE status <> 'available'`),

  logEvent: db.prepare('INSERT INTO seat_events (seat_id, user_id, action, at) VALUES (?, ?, ?, ?)'),
  recentEvents: db.prepare(`
    SELECT e.id, e.action, e.at, s.label, u.username FROM seat_events e
    JOIN seats s ON s.id = e.seat_id LEFT JOIN users u ON u.id = e.user_id
    ORDER BY e.id DESC LIMIT 60`),
  counts: db.prepare('SELECT status, COUNT(*) AS c FROM seats GROUP BY status'),
  userCount: db.prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'user'`),

  getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
  setSetting: db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`),
};

// ---------------------------------------------------------------------------
// Booking event: users can only hold and confirm seats while it is open.
// ---------------------------------------------------------------------------
function getBooking() {
  return {
    open: q.getSetting.get('booking_open')?.value === '1',
    name: q.getSetting.get('event_name')?.value || '',
    changedAt: Number(q.getSetting.get('booking_changed_at')?.value || 0) || null,
  };
}

const setBookingTx = db.transaction((open, name, now) => {
  q.setSetting.run('booking_open', open ? '1' : '0');
  if (name !== undefined) q.setSetting.run('event_name', name);
  q.setSetting.run('booking_changed_at', String(now));
  return getBooking();
});

const toDto = (s) => ({
  id: s.id,
  label: s.label,
  row: s.row_label,
  number: s.seat_number,
  status: s.status,
  userId: s.user_id,
  expiresAt: s.expires_at,
  confirmedAt: s.confirmed_at,
});

// ---------------------------------------------------------------------------
// Seat operations. Each one is a single synchronous SQLite transaction, so it
// runs atomically. Expired holds are always released first (R3).
// ---------------------------------------------------------------------------
function releaseExpiredTx(now) {
  const expired = q.expiredSeats.all(now);
  if (expired.length) {
    q.releaseExpired.run(now);
    for (const s of expired) q.logEvent.run(s.id, s.user_id, 'expired', now);
  }
  return expired.map((s) => s.id);
}

const holdTx = db.transaction((userId, seatId, now) => {
  const changed = releaseExpiredTx(now);
  if (!getBooking().open) {
    return { changed, error: new HttpError(403, 'Booking is not open yet. Please wait for the event to open.') };
  }
  const seat = q.seatById.get(seatId);
  if (!seat) throw new HttpError(404, 'Seat not found');

  const mine = q.seatByUser.get(userId);
  if (mine) {
    if (mine.id === seatId) throw new HttpError(409, `You are already holding seat ${mine.label}.`);
    throw new HttpError(409, mine.status === 'held'
      ? `You already hold seat ${mine.label}. Confirm or release it before choosing another.`
      : `You already have a confirmed seat (${mine.label}).`);
  }

  // Compare-and-set: succeeds only if the seat is still available (R1).
  const r = q.hold.run(userId, now, now + HOLD_MS, seatId);
  if (r.changes !== 1) throw new HttpError(409, `Seat ${seat.label} is no longer available.`);
  q.logEvent.run(seatId, userId, 'held', now);
  return { changed: [...changed, seatId] };
});

const confirmTx = db.transaction((userId, seatId, now) => {
  const changed = releaseExpiredTx(now);
  const seat = q.seatById.get(seatId);
  if (!seat) throw new HttpError(404, 'Seat not found');
  if (!getBooking().open) {
    return { changed, error: new HttpError(403, 'Booking is closed, so seats cannot be confirmed right now.') };
  }
  const r = q.confirm.run(now, seatId, userId, now);
  if (r.changes !== 1) {
    // Commit the expiry release even though the confirm failed.
    return { changed, error: new HttpError(409, seat.status === 'confirmed' && seat.user_id === userId
      ? `Seat ${seat.label} is already confirmed.`
      : `Your hold on ${seat.label} has expired or does not exist. Please hold a seat again.`) };
  }
  q.logEvent.run(seatId, userId, 'confirmed', now);
  return { changed: [...changed, seatId] };
});

const releaseTx = db.transaction((userId, seatId, now) => {
  const changed = releaseExpiredTx(now);
  const r = q.releaseOwn.run(seatId, userId);
  if (r.changes !== 1) return { changed, error: new HttpError(409, 'You are not holding this seat.') };
  q.logEvent.run(seatId, userId, 'released', now);
  return { changed: [...changed, seatId] };
});

const adminReleaseTx = db.transaction((adminId, seatId, now) => {
  const seat = q.seatById.get(seatId);
  if (!seat) throw new HttpError(404, 'Seat not found');
  if (seat.status === 'available') return { changed: [] };
  q.releaseAny.run(seatId);
  q.logEvent.run(seatId, adminId, 'admin-released', now);
  return { changed: [seatId] };
});

const resetTx = db.transaction((adminId, now) => {
  const taken = db.prepare(`SELECT id FROM seats WHERE status <> 'available'`).all().map((r) => r.id);
  q.resetAll.run();
  for (const id of taken) q.logEvent.run(id, adminId, 'admin-reset', now);
  return { changed: taken };
});

// ---------------------------------------------------------------------------
// Live updates (Server-Sent Events)
// ---------------------------------------------------------------------------
const sseClients = new Set();

function sseSend(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcast(seatIds) {
  if (!seatIds.length || !sseClients.size) return;
  const seats = [...new Set(seatIds)].map((id) => toDto(q.seatById.get(id)));
  const payload = { seats, serverNow: Date.now() };
  for (const res of sseClients) sseSend(res, 'seats', payload);
}

function broadcastBooking() {
  const payload = { booking: getBooking(), serverNow: Date.now() };
  for (const res of sseClients) sseSend(res, 'booking', payload);
}

// Background sweeper: frees expired holds even when nobody is clicking.
setInterval(() => {
  const now = Date.now();
  const changed = db.transaction(() => releaseExpiredTx(now))();
  broadcast(changed);
}, 1000).unref();

setInterval(() => q.purgeSessions.run(Date.now()), 60 * 60 * 1000).unref();

setInterval(() => {
  for (const res of sseClients) res.write(': ping\n\n');
}, 25000).unref();

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
const app = express();
app.use(express.json({ limit: '10kb' }));

function userFromToken(token) {
  return token ? q.sessionUser.get(token, Date.now()) : undefined;
}

function auth(req, _res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const user = userFromToken(token);
  if (!user) return next(new HttpError(401, 'Please sign in.'));
  req.user = user;
  req.token = token;
  next();
}

function adminOnly(req, _res, next) {
  if (req.user.role !== 'admin') return next(new HttpError(403, 'Admins only.'));
  next();
}

function seatIdParam(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Invalid seat id');
  return id;
}

function createSession(user) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  q.insertSession.run(token, user.id, now, now + SESSION_MS);
  return { token, user: { id: user.id, username: user.username, role: user.role } };
}

// Map SQLite constraint violations (the DB-level safety net) to 409s.
function run(fn) {
  return (req, res, next) => {
    try {
      fn(req, res);
    } catch (err) {
      if (err && err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        return next(new HttpError(409, 'That seat or user already has an allocation.'));
      }
      next(err);
    }
  };
}

// Send the result of a seat operation and push the changes to all browsers.
function respond(res, result, userId) {
  broadcast(result.changed);
  if (result.error) throw result.error;
  const mine = q.seatByUser.get(userId);
  res.json({ mySeat: mine ? toDto(mine) : null, serverNow: Date.now() });
}

// --- auth ---
app.post('/api/auth/login', run((req, res) => {
  const { username, password } = req.body || {};
  const user = username && q.userByName.get(String(username).trim());
  if (!user || !password || !verifyPassword(String(password), user.salt, user.password_hash)) {
    throw new HttpError(401, 'Invalid username or password.');
  }
  res.json(createSession(user));
}));

app.post('/api/auth/register', run((req, res) => {
  const username = String((req.body || {}).username || '').trim();
  const password = String((req.body || {}).password || '');
  if (!/^[a-zA-Z0-9_.-]{3,30}$/.test(username)) {
    throw new HttpError(400, 'Username must be 3–30 characters: letters, digits, _ . -');
  }
  if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters.');
  if (q.userByName.get(username)) throw new HttpError(409, 'That username is taken.');
  const { hash, salt } = hashPassword(password);
  const info = q.insertUser.run(username, hash, salt, 'user', Date.now());
  res.status(201).json(createSession({ id: Number(info.lastInsertRowid), username, role: 'user' }));
}));

app.post('/api/auth/logout', auth, run((req, res) => {
  q.deleteSession.run(req.token);
  res.json({ ok: true });
}));

app.get('/api/auth/me', auth, run((req, res) => {
  const mine = q.seatByUser.get(req.user.id);
  res.json({ user: req.user, mySeat: mine ? toDto(mine) : null, booking: getBooking(), serverNow: Date.now() });
}));

// --- seats ---
app.get('/api/seats', auth, run((req, res) => {
  const mine = q.seatByUser.get(req.user.id);
  res.json({
    seats: q.allSeats.all().map(toDto),
    mySeat: mine ? toDto(mine) : null,
    holdMs: HOLD_MS,
    booking: getBooking(),
    serverNow: Date.now(),
  });
}));

app.post('/api/seats/:id/hold', auth, run((req, res) => {
  respond(res, holdTx(req.user.id, seatIdParam(req), Date.now()), req.user.id);
}));

app.post('/api/seats/:id/confirm', auth, run((req, res) => {
  respond(res, confirmTx(req.user.id, seatIdParam(req), Date.now()), req.user.id);
}));

app.post('/api/seats/:id/release', auth, run((req, res) => {
  respond(res, releaseTx(req.user.id, seatIdParam(req), Date.now()), req.user.id);
}));

// --- live updates (EventSource can't send headers, so the token is a query param) ---
app.get('/api/events', (req, res, next) => {
  const user = userFromToken(String(req.query.token || ''));
  if (!user) return next(new HttpError(401, 'Please sign in.'));
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write('retry: 2000\n\n');
  // A full snapshot first, so no change between page load and connect is missed.
  sseSend(res, 'snapshot', {
    seats: q.allSeats.all().map(toDto), holdMs: HOLD_MS, booking: getBooking(), serverNow: Date.now(),
  });
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
});

// --- admin ---
app.get('/api/admin/overview', auth, adminOnly, run((_req, res) => {
  const counts = { available: 0, held: 0, confirmed: 0 };
  for (const r of q.counts.all()) counts[r.status] = r.c;
  res.json({
    counts,
    users: q.userCount.get().c,
    liveConnections: sseClients.size,
    holdMs: HOLD_MS,
    booking: getBooking(),
    seats: q.allSeatsAdmin.all().map((s) => ({ ...toDto(s), username: s.username })),
    events: q.recentEvents.all(),
    serverNow: Date.now(),
  });
}));

app.post('/api/admin/seats/:id/release', auth, adminOnly, run((req, res) => {
  const result = adminReleaseTx(req.user.id, seatIdParam(req), Date.now());
  broadcast(result.changed);
  res.json({ ok: true, released: result.changed.length });
}));

// Open or close the booking event. Body: { open: boolean, name?: string }
app.post('/api/admin/booking', auth, adminOnly, run((req, res) => {
  const body = req.body || {};
  if (typeof body.open !== 'boolean') throw new HttpError(400, '"open" must be true or false.');
  let name;
  if (body.name !== undefined) {
    name = String(body.name).trim();
    if (name.length > 80) throw new HttpError(400, 'Event name must be at most 80 characters.');
  }
  const booking = setBookingTx(body.open, name, Date.now());
  broadcastBooking();
  res.json({ ok: true, booking });
}));

app.post('/api/admin/reset', auth, adminOnly, run((req, res) => {
  const result = resetTx(req.user.id, Date.now());
  broadcast(result.changed);
  res.json({ ok: true, released: result.changed.length });
}));

app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

// --- built Angular app ---
if (fs.existsSync(path.join(CLIENT_DIR, 'index.html'))) {
  app.use(express.static(CLIENT_DIR));
  app.get('*', (_req, res) => res.sendFile(path.join(CLIENT_DIR, 'index.html')));
} else {
  app.get('/', (_req, res) => res.type('text').send(
    'Angular app not built yet. Run start.bat (or "npx ng build" in client/), or use "npm start" in client/ for dev mode on port 4200.'));
}

// --- errors ---
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Internal server error' : err.message });
});

// ---------------------------------------------------------------------------
const url = `http://localhost:${PORT}`;
const server = app.listen(PORT, () => {
  console.log(`\n  Seat booking running at ${url}`);
  console.log(`  Hold time: ${HOLD_MS / 1000}s   DB: ${DB_FILE}`);
  console.log('  Demo accounts: admin / admin123   and   user / user123');
  console.log('  Press Ctrl+C to stop.\n');
  if (process.env.OPEN_BROWSER === '1') openBrowser(url);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  Port ${PORT} is already in use (is the app already running?). Opening ${url} ...`);
    if (process.env.OPEN_BROWSER === '1') openBrowser(url);
    setTimeout(() => process.exit(1), 500);
  } else {
    throw err;
  }
});

function openBrowser(target) {
  const cmd = process.platform === 'win32' ? `start "" "${target}"`
    : process.platform === 'darwin' ? `open "${target}"` : `xdg-open "${target}"`;
  exec(cmd, () => {});
}

function shutdown() {
  for (const res of sseClients) res.end();
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { app, server };
