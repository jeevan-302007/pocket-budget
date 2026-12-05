# Student Budget Planner

Light, Apple-style budget app. Frontend: plain HTML/CSS/JS. Backend: Node.js + Express. Database: SQLite (`budget.db`, created on first run).

## Run
1. Install Node.js 18 or newer.
2. In this folder: `npm install`
3. `npm start`
4. Open http://localhost:3000 (on your phone: use your computer's IP on the same Wi-Fi, e.g. http://192.168.1.5:3000)

## Files
- `server.js` – API and database setup
- `public/index.html`, `style.css`, `app.js` – the site

## API
- `GET /api/data?month=YYYY-MM`
- `POST /api/expenses`, `POST /api/income`
- `DELETE /api/expenses/:id`, `DELETE /api/income/:id`
- `POST /api/goals`, `PUT /api/goals/:id/add`, `DELETE /api/goals/:id`
- `GET /healthz` – lightweight health check (`{ ok: true }`)
- `POST /api/sync`, `POST /api/invites`, `POST /api/invites/accept`, `GET /api/people`, `PUT /api/people/role`, `DELETE /api/people/partner`

### Deploying safely
- In your hosting dashboard (e.g. Render → Environment tab), set the `SETUP_SECRET` environment variable to a long random value. Never commit this value to git.
- Without `SETUP_SECRET` set, the server refuses to register any new owner.
- After a fresh deploy or server disk wipe, the first owner must enter that setup code in the app on their own device to register and restore sync.

### Optional: Keep Render Free Tier Awake
Render's free tier sleeps after ~15 minutes of inactivity. You can optionally point a free uptime monitor (like UptimeRobot) at `GET /healthz` every 5–10 minutes so the server stays warm.

Data lives only in `budget.db`; back it up by copying that file. There is no login, so keep it on your own machine or add authentication before hosting publicly.

## Install on your phone (PWA)
The site is an installable web app. Installing on Android (Chrome) needs HTTPS, so host it first:
1. Deploy this folder to any Node host with a persistent disk (e.g. Render, Railway, Fly.io). Start command: `npm start`. Keep `budget.db` on the persistent disk or you will lose data on redeploys.
2. Open the https:// URL on your phone.
3. Android (Chrome): menu ⋮ → Install app. iPhone (Safari): Share → Add to Home Screen.
Over plain http on your home Wi-Fi, iPhone Add to Home Screen still works; Android will only add a shortcut.
Add a login before sharing the URL publicly.
