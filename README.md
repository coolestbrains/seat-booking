# seat-booking

To book limited seats from a list of seats available.

SeatHold is an Angular 19 + Node.js/Express + SQLite app: 500 seats, each user can hold one,
and a hold that isn't confirmed within 5 minutes is released. See [docs/README.md](docs/README.md)
and [docs/design.md](docs/design.md) for details.

---

## Running on a brand-new computer

You only need **Git** and **Node.js**. There is no database server to install: SQLite is a
file the app creates for you.

### 1. Install Node.js

Install the **LTS** version (22.x recommended; 18.19 is the minimum) from <https://nodejs.org>.

| OS | How |
|----|-----|
| Windows | Download the `.msi` installer from nodejs.org and run it with the default options. Or: `winget install OpenJS.NodeJS.LTS` |
| macOS | Download the `.pkg` from nodejs.org, or `brew install node@22` |
| Linux (Ubuntu/Debian) | `curl -fsSL https://deb.nodesource.com/setup_22.x \| sudo -E bash -` then `sudo apt-get install -y nodejs` |

Close and reopen your terminal, then check:

```sh
node -v   # should print v18.19 or newer (v22.x recommended)
npm -v
```

### 2. Install Git and get the code

Install Git from <https://git-scm.com/downloads> (Windows/macOS) or `sudo apt-get install -y git` (Linux). Then:

```sh
git clone https://github.com/coolestbrains/seat-booking.git
cd seat-booking
```

No Git? On the GitHub page click **Code → Download ZIP**, unzip it, and open a terminal in that folder.

### 3. Start the app

| OS | Command |
|----|---------|
| Windows | Double-click **`start.bat`**, or run `.\start.bat` in a terminal |
| macOS / Linux | `sh start.sh` |

The **first run** takes a few minutes: it runs `npm install` for the server and the client,
then builds the Angular app. Later runs start in seconds. When it's ready, the terminal shows:

```
  Seat booking running at http://localhost:3000
```

and your browser opens **http://localhost:3000**. Press `Ctrl+C` in the terminal to stop it.

### 4. Sign in

| Role | Username | Password |
|------|----------|----------|
| Admin | `admin` | `admin123` |
| User | `user` | `user123` |

Booking starts **closed**. Sign in as admin and click **Open booking** so users can hold seats.
See [docs/README.md](docs/README.md#try-it) for a full walkthrough.

---

## Manual setup (without the launcher)

This is what `start.bat` / `start.sh` do for you:

```sh
cd server && npm install && cd ..
cd client && npm install && npx ng build && cd ..
node server/server.js
```

Then open http://localhost:3000.

**Dev mode with hot reload:** run `npm start` in `server/` and `npm start` in `client/` in two
terminals, then open http://localhost:4200 (API calls are proxied to port 3000).

## Settings

Set these environment variables before starting:

| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` | `3000` | Port the server listens on |
| `HOLD_SECONDS` | `300` | How long a seat stays held before it's released |
| `DB_FILE` | `server/data/seats.db` | Where the SQLite database is stored |

Example: `HOLD_SECONDS=30 sh start.sh` (macOS/Linux), `$env:HOLD_SECONDS=30; .\start.bat` (PowerShell).

To wipe all data, stop the app and delete the `server/data/` folder. It is re-created and
re-seeded on the next start.

## Troubleshooting

| Problem | Fix |
|---------|-----|
| `Node.js is not installed` / `node is not recognized` | Install Node.js (step 1), then **open a new terminal** so it picks up the new PATH. |
| `Node.js 18.19 or newer is required` | Upgrade Node.js to the current LTS. |
| `npm install` fails on **better-sqlite3** (errors about `node-gyp`, Python or a C++ compiler) | No prebuilt binary exists for your Node version. Easiest fix: switch to Node 22 LTS. Otherwise install build tools: **Windows** — Visual Studio Build Tools with "Desktop development with C++" (`winget install Microsoft.VisualStudio.2022.BuildTools`); **macOS** — `xcode-select --install`; **Linux** — `sudo apt-get install -y build-essential python3`. Then delete `server/node_modules` and start again. |
| Install failed halfway, now it won't start | Delete `server/node_modules` and `client/node_modules`, then start again. The launcher only installs when `node_modules` is missing. |
| `Port 3000 is already in use` | The app is already running, or another program uses the port. Stop it, or start with a different port, e.g. `PORT=3001 sh start.sh`. |
| `./start.sh: Permission denied` | Run it as `sh start.sh`, or make it executable once with `chmod +x start.sh`. |
| UI changes don't show up | Run `start.bat rebuild` / `sh start.sh rebuild` to force an Angular rebuild. |
| Behind a corporate proxy, `npm install` hangs | `npm config set proxy http://proxy:port` and `npm config set https-proxy http://proxy:port`. |

## Tests

```sh
cd server
npm run crowd-test
```

Runs 600 simulated users against 500 seats plus expiry checks, on port 3999 with a temporary
database (your real data is not touched).
