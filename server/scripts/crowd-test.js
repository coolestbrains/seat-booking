/*
 * Crowd/concurrency test. Starts its own server on port 3999 with a temporary
 * database and a 3-second hold, then hammers it with many simulated users.
 *   npm run crowd-test
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');

const PORT = 3999;
const BASE = `http://localhost:${PORT}`;
const HOLD_SECONDS = 10; // long enough that no hold expires during the race in test 2
const USERS = 600;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seat-crowd-'));
const DB_FILE = path.join(tmpDir, 'test.db');

let failures = 0;
const check = (cond, msg) => {
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) failures++;
};

async function api(method, url, token, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function inBatches(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

function dbInvariants() {
  const d = new Database(DB_FILE, { readonly: true, fileMustExist: true });
  const dupUsers = d.prepare('SELECT user_id FROM seats WHERE user_id IS NOT NULL GROUP BY user_id HAVING COUNT(*) > 1').all();
  const bad = d.prepare(`SELECT COUNT(*) c FROM seats WHERE (status = 'available') <> (user_id IS NULL)`).get().c;
  d.close();
  return { dupUsers: dupUsers.length, bad };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB_FILE, HOLD_SECONDS: String(HOLD_SECONDS), OPEN_BROWSER: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => d.toString().includes('running at') && resolve());
    server.on('exit', (code) => reject(new Error(`server exited (${code})`)));
  });

  try {
    const admin = (await api('POST', '/api/auth/login', null, { username: 'admin', password: 'admin123' })).body.token;
    const demo = await api('POST', '/api/auth/login', null, { username: 'user', password: 'user123' });
    check(!!admin && demo.status === 200, 'demo accounts admin/admin123 and user/user123 can sign in');
    check((await api('GET', '/api/admin/overview', demo.body.token)).status === 403, 'normal user is refused admin endpoints');

    // Booking event gate: closed by default, only admins can open it.
    check((await api('POST', '/api/seats/1/hold', demo.body.token)).status === 403, 'holding is refused while booking is closed');
    check((await api('POST', '/api/admin/booking', demo.body.token, { open: true })).status === 403, 'normal user cannot open booking');
    const opened = await api('POST', '/api/admin/booking', admin, { open: true, name: 'Crowd test' });
    check(opened.status === 200 && opened.body.booking.open === true, 'admin opens booking');
    const held = await api('POST', '/api/seats/1/hold', demo.body.token);
    check(held.status === 200, 'holding works once booking is open');
    await api('POST', '/api/admin/booking', admin, { open: false });
    check((await api('POST', '/api/seats/1/confirm', demo.body.token)).status === 403, 'confirming is refused after booking closes');
    check((await api('POST', '/api/seats/1/release', demo.body.token)).status === 200, 'a user can still release their hold while closed');
    await api('POST', '/api/admin/booking', admin, { open: true });

    console.log(`\nRegistering ${USERS} users...`);
    const tokens = await inBatches([...Array(USERS).keys()], 50, async (i) =>
      (await api('POST', '/api/auth/register', null, { username: `crowd${i}`, password: 'secret1' })).body.token);
    check(tokens.every(Boolean), `${USERS} users registered`);

    // 1) Everyone grabs the same seat at the same moment.
    console.log('\nTest 1: all users hold seat #1 at once');
    let res = await Promise.all(tokens.map((t) => api('POST', '/api/seats/1/hold', t)));
    check(res.filter((r) => r.status === 200).length === 1, `exactly 1 of ${USERS} got seat #1 (got ${res.filter((r) => r.status === 200).length})`);
    check(res.filter((r) => r.status === 409).length === USERS - 1, 'all others got 409');
    await api('POST', '/api/admin/reset', admin);

    // 2) Everyone tries to grab some seat; 600 users compete for 500 seats.
    console.log('\nTest 2: all users race for 500 seats');
    // Like a real browser: look at the map, try a random free seat, repeat until
    // you get one or nothing is left.
    const t0 = Date.now();
    let requests = 0;
    const won = await Promise.all(tokens.map(async (t) => {
      for (;;) {
        const free = (await api('GET', '/api/seats', t)).body.seats.filter((s) => s.status === 'available');
        if (!free.length) return false;
        for (let k = 0; k < 5; k++) {
          requests++;
          const r = await api('POST', `/api/seats/${free[Math.floor(Math.random() * free.length)].id}/hold`, t);
          if (r.status === 200) return true;
          if (r.status !== 409) throw new Error(`unexpected ${r.status}`);
        }
      }
    }));
    console.log(`  (${requests} hold requests in ${Date.now() - t0} ms)`);
    const ov = (await api('GET', '/api/admin/overview', admin)).body;
    const owners = ov.seats.filter((s) => s.userId).map((s) => s.userId);
    check(won.filter(Boolean).length === 500, `500 users won a seat (got ${won.filter(Boolean).length})`);
    check(ov.counts.held === 500, 'all 500 seats are held');
    check(new Set(owners).size === owners.length, 'no user owns more than one seat');
    const inv = dbInvariants();
    check(inv.dupUsers === 0 && inv.bad === 0, 'database invariants hold (one seat per user, consistent status)');
    await api('POST', '/api/admin/reset', admin);

    // 3) One user, many tabs.
    console.log('\nTest 3: one user fires 10 holds on different seats at once');
    res = await Promise.all([...Array(10).keys()].map((i) => api('POST', `/api/seats/${100 + i}/hold`, tokens[0])));
    check(res.filter((r) => r.status === 200).length === 1, 'exactly 1 hold succeeded');
    await api('POST', '/api/admin/reset', admin);

    // 4) Expiry.
    console.log(`\nTest 4: hold expiry after ${HOLD_SECONDS}s`);
    for (let i = 0; i < 10; i++) await api('POST', `/api/seats/${200 + i}/hold`, tokens[i]);
    for (let i = 0; i < 5; i++) {
      const r = await api('POST', `/api/seats/${200 + i}/confirm`, tokens[i]);
      if (r.status !== 200) check(false, `confirm ${200 + i} -> ${r.status}`);
    }
    await sleep(HOLD_SECONDS * 1000 + 1500);
    const ov2 = (await api('GET', '/api/admin/overview', admin)).body;
    const st = (id) => ov2.seats.find((s) => s.id === id).status;
    check([200, 201, 202, 203, 204].every((id) => st(id) === 'confirmed'), 'confirmed seats survive expiry');
    check([205, 206, 207, 208, 209].every((id) => st(id) === 'available'), 'unconfirmed holds were released');
    res = await api('POST', '/api/seats/205/confirm', tokens[5]);
    check(res.status === 409, 'confirming after expiry is rejected');
    res = await api('POST', '/api/seats/205/hold', tokens[6]);
    check(res.status === 200, 'an expired seat can be held by someone else');
    res = await api('POST', '/api/seats/300/hold', tokens[0]);
    check(res.status === 409, 'a user with a confirmed seat cannot hold another');
  } finally {
    server.kill();
    await sleep(300);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed.');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
