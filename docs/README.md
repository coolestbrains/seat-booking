# SeatHold: 500-seat hold & confirm

An Angular 19 + Node/Express + SQLite app. A crowd of users competes for 500 seats.
Each user can hold **one** seat, and a hold that isn't **confirmed within 5 minutes** is released.

See [design.md](design.md) for the full design.

## Run it (one click)

* **Windows:** double-click **`start.bat`** in the main `seat-booking` folder
* **macOS / Linux:** `./start.sh`

You need Node.js 18.19 or newer. The first run installs dependencies and builds the app
(a few minutes). After that it starts in seconds. The app opens at **http://localhost:3000**.

| Role | Username | Password |
|------|----------|----------|
| Admin | `admin` | `admin123` |
| User | `user` | `user123` |

The login page has buttons for both. More users can register on the login page.

### Try it
1. Sign in as **user** in one browser window and as **admin** in another (or an incognito window).
2. As admin, click **Open booking** at the top of the dashboard. You can give the event a name first.
   Booking starts closed, so until you open it users can see the map but cannot hold or confirm seats.
   Open and close update every user's page live.
3. As user, click a green seat. It is held, and a 5:00 countdown starts.
4. The admin map shows it turn amber live, with the holder's name and time left.
5. Click **Confirm seat**, or let the timer run out to see the seat released.

To see expiry quickly, start with a shorter hold. In PowerShell:
`$env:HOLD_SECONDS=30; .\start.bat`. In cmd: `set HOLD_SECONDS=30 && start.bat`.

## Other commands

| | |
|---|---|
| `start.bat rebuild` | Force an Angular rebuild |
| `cd server && npm run crowd-test` | Concurrency test: 600 simulated users vs 500 seats, plus expiry checks (uses a temporary DB) |
| `cd server && npm start` + `cd client && npm start` | Dev mode with hot reload at http://localhost:4200 |
| Delete `server/data/` | Wipe all data (re-seeded on the next start) |
