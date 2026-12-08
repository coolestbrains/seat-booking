# Seat Hold & Confirm: Design

## 1. Goal

Open **500 seats** to a large crowd. Any signed-in user can **hold** a seat and must
**confirm** it within **5 minutes**. If they don't, the hold expires and the seat goes back
to the pool for someone else.

### Business rules (invariants)

| # | Rule | Where it is enforced |
|---|------|----------------------|
| R1 | A seat belongs to at most one user. | `seats.user_id` is a single column. Updates use `WHERE status='available'` (compare-and-set). |
| R2 | A user has at most one seat at a time (held **or** confirmed). | Partial `UNIQUE` index on `seats(user_id) WHERE user_id IS NOT NULL`, plus a check before the update. |
| R3 | A hold that isn't confirmed within 5 minutes is released. | `expires_at` column. A background sweeper runs every second, and every write releases expired holds first. |
| R4 | Only the user holding a seat can confirm it, and only before it expires. | `UPDATE â€¦ WHERE id=? AND user_id=? AND status='held' AND expires_at > now`. |

R1 and R2 are guaranteed **by the database**, not only by application code. Even if two
requests run at exactly the same moment, SQLite rejects the second one.

> Reading of "each user can hold only one seat at a point of time": a user who has already
> confirmed a seat cannot hold a second one. Without this, one user could collect seats by
> holding and confirming one at a time. An admin can release a confirmed seat if needed.

## 2. Architecture

```
â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”   REST (JSON)      â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
â”‚ Angular 19 SPA           â”‚ â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â–¶ â”‚ Node.js + Express         â”‚
â”‚  â€¢ Login                 â”‚                    â”‚  â€¢ /api/auth/*            â”‚
â”‚  â€¢ Seat map (user)       â”‚ â—€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ â”‚  â€¢ /api/seats/*           â”‚
â”‚  â€¢ Admin dashboard       â”‚  Server-Sent Eventsâ”‚  â€¢ /api/admin/*           â”‚
â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜  (live seat deltas)â”‚  â€¢ expiry sweeper (1 s)   â”‚
                                                â”‚  â€¢ serves built SPA       â”‚
                                                â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                                                              â”‚ better-sqlite3
                                                      â”Œâ”€â”€â”€â”€â”€â”€â”€â–¼â”€â”€â”€â”€â”€â”€â”€â”€â”
                                                      â”‚ SQLite (WAL)   â”‚
                                                      â”‚ data/seats.db  â”‚
                                                      â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
```

* **One process, one port (3000).** Express serves the API and the built Angular app, so
  there's nothing else to install and no CORS to configure.
* **Local DB:** SQLite through `better-sqlite3`, a file at `server/data/seats.db`. It is
  created and seeded automatically on first run.
* **Live updates:** Server-Sent Events (`/api/events`). Every change (hold, confirm,
  release, expiry, admin action) pushes a small delta to all connected browsers, so the
  crowd sees seats change colour right away without polling.

### Why this is safe under concurrency

`better-sqlite3` is synchronous, and Node runs JavaScript on a single thread, so each
`db.transaction()` runs to completion before the next request's transaction starts.
Together with the compare-and-set `UPDATE â€¦ WHERE status='available'` and the unique
index, this means:

* 1,000 users clicking seat A01 at once â†’ exactly 1 gets `200`; the rest get `409 Seat
  is no longer available`.
* One user clicking two seats at once in two tabs â†’ one hold succeeds; the other gets
  `409 You already have a seat`.

## 3. Data model

```sql
users    (id PK, username UNIQUE, password_hash, salt, role CHECK('admin','user'), created_at)
sessions (token PK, user_id FK, created_at, expires_at)
seats    (id PK 1..500, label UNIQUE e.g. 'A01', row_label, seat_number,
          status CHECK('available','held','confirmed'),
          user_id FK NULL, held_at NULL, expires_at NULL, confirmed_at NULL)
seat_events (id PK, seat_id, user_id, action, at)   -- audit trail for the admin

CREATE UNIQUE INDEX ux_seats_one_per_user ON seats(user_id) WHERE user_id IS NOT NULL;
CREATE INDEX ix_seats_expiry ON seats(status, expires_at);
```

Layout: 20 rows (Aâ€“T) Ã— 25 seats = 500 seats.

Seat lifecycle:

```
            hold (user, seat free, user has no seat)
 available â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â–¶ held â”€â”€confirm (owner, before expiry)â”€â”€â–¶ confirmed
     â–²                                              â”‚                                           â”‚
     â””â”€â”€â”€â”€ release (owner) / expiry (5 min) / admin â”˜                                           â”‚
     â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ admin release â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
```

## 4. API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/login` | â€“ | `{username,password}` â†’ `{token,user}` |
| POST | `/api/auth/register` | â€“ | Self sign-up for the crowd (role `user`) |
| POST | `/api/auth/logout` | user | Ends the session |
| GET | `/api/auth/me` | user | Current user plus their seat |
| GET | `/api/seats` | user | All 500 seats, the caller's seat, `serverNow`, `holdMs` |
| POST | `/api/seats/:id/hold` | user | Hold a seat (R1, R2) |
| POST | `/api/seats/:id/confirm` | user | Confirm own hold (R4) |
| POST | `/api/seats/:id/release` | user | Give up own hold |
| GET | `/api/events?token=` | user | SSE stream of seat deltas |
| GET | `/api/admin/overview` | admin | Counts, all seats with holder names, recent events |
| POST | `/api/admin/seats/:id/release` | admin | Free any seat (held or confirmed) |
| POST | `/api/admin/reset` | admin | Free all 500 seats |

Errors: `401` not signed in, `403` not admin, `404` no such seat, `409` business-rule
conflict (with a readable `error` message).

**Clock skew:** responses include `serverNow`. The client stores `offset = serverNow -
Date.now()` and counts down to `expiresAt` using server time, so a wrong laptop clock
can't stretch or shorten the 5 minutes. The server always has the final say.

## 5. Frontend (Angular 19, standalone components, signals)

```
client/src/app/
  core/   auth.service.ts      token + current user (signals, localStorage)
          auth.interceptor.ts  adds "Authorization: Bearer <token>", handles 401
          guards.ts            authGuard, adminGuard
          seat.service.ts      seat state (signal map), SSE connection, hold/confirm/release
  shared/ seat-map.component   reusable 20Ã—25 grid, colour-coded
  pages/  login                login, register, one-click demo-account buttons
          seats                user view: pick â†’ hold â†’ countdown â†’ confirm
          admin                stats, live map with holder names, release/reset, audit log
```

Seat colours: **green** available Â· **amber** held by someone Â· **blue** your hold
(with countdown) Â· **grey** confirmed by someone Â· **purple** your confirmed seat.

## 6. Demo accounts (seeded on first run)

| Role | Username | Password |
|---|---|---|
| Admin | `admin` | `admin123` |
| User | `user` | `user123` |

The login page has buttons that fill in each account. More users can register from the
login page, which is useful for trying several browsers or incognito windows at once.

## 7. Configuration (environment variables)

| Var | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `HOLD_SECONDS` | `300` | Hold duration (5 min). Set to e.g. `30` to watch an expiry quickly. |
| `DB_FILE` | `server/data/seats.db` | SQLite file |
| `OPEN_BROWSER` | `0` | `1` opens the browser after start (`start.bat` sets this) |

## 8. Running it: one click

**Windows:** double-click `start.bat`. It:
1. checks that Node.js (18.19 or later) is installed,
2. runs `npm install` for the server and client the first time only,
3. builds the Angular app if it hasn't been built (or if you run `start.bat rebuild`),
4. starts the server on http://localhost:3000 and opens your browser.

macOS/Linux: `./start.sh` does the same.

To reset all data, stop the server and delete `server/data/`.

Developer mode (hot reload): `cd server && npm start` and `cd client && npm start`
(port 4200, which proxies `/api` to port 3000).

## 9. Verification plan

`server/scripts/crowd-test.js` (run with `npm run crowd-test` in `server/`) starts a separate
server with a temporary DB and a 10-second hold, then:

1. registers 600 users and has all of them hold **the same seat** at once â†’ expects exactly 1 success;
2. has all 600 hold random seats at once â†’ checks that no seat has two owners and no user has two seats, and that 500 seats end up held;
3. has one user fire 10 parallel holds on different seats â†’ expects exactly 1 success;
4. confirms some holds, waits past the hold time â†’ checks that unconfirmed holds were freed and confirmed ones were kept;
5. checks that confirming after expiry is rejected.

Manual check: sign in as `user` in one browser and `admin` in another (or incognito).
Hold a seat as `user`, watch it turn amber live on the admin map, and confirm it or let it expire.

## 10. Scaling beyond one machine (not needed locally)

SQLite with a single Node process easily handles thousands of hold attempts per second.
For a real public launch you would:
* move to PostgreSQL (same compare-and-set `UPDATE` and partial unique index) or Redis `SET NX PX`;
* run several API instances behind a load balancer and fan out SSE through Redis pub/sub;
* add a waiting-room queue and per-user rate limiting for traffic spikes;
* run expiry as a single scheduled job (or use Redis key TTLs).
