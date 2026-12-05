# Tower Control: Air Traffic Control Game (CSE 108 Final Project)

A top-down 2D air traffic control game played in the browser. You are the tower at
**LAX**, **JFK**, or **London Heathrow**, using their real runway and taxiway layouts.

- **Departures:** approve pushback → taxi to a runway → (cross other runways) → line up → cleared for takeoff
- **Arrivals:** assign a runway → cleared to land → (go around if needed) → taxi to gate
- **Hold position / continue** for any aircraft on the ground
- Conflict warnings, runway incursions, go-arounds, TCAS, collisions, delay penalties
- Accounts, saved scores, and a leaderboard for each airport

| Part | Tech |
|---|---|
| Frontend | React (Vite), HTML canvas for the radar |
| Backend | Flask REST API |
| Database | SQLite with Flask-SQLAlchemy (users, scores) |
| Login | JWT in HttpOnly cookies (Flask-JWT-Extended) + bcrypt password hashing |
| Hosting | Render (see below) |

## What you need

- **Python 3.10+**: `python --version` (Mac: `python3 --version`)
- **Node.js 20.19+**: `node -v` (download the LTS version from https://nodejs.org)
- **VS Code**

## Run it (two terminals in VS Code)

**Terminal 1: backend**

```bash
cd backend
python -m venv venv
```

- Windows: `venv\Scripts\activate`
- Mac/Linux: `source venv/bin/activate`

```bash
pip install -r requirements.txt
python app.py
```

Leave it running (http://127.0.0.1:5001).

**Terminal 2: frontend**

```bash
cd frontend
npm install
npm run dev
```

Open **http://localhost:5173**.

Next time: activate the venv and run `python app.py`, then `npm run dev`.

## Controls

| Action | How |
|---|---|
| Select an aircraft | Click it on the radar or click its flight strip |
| Give an instruction | Buttons in the panel at the bottom |
| Pan / zoom | Drag / mouse wheel, or the + − buttons |
| Next aircraft that needs you | `N` |
| Hold / continue selected aircraft | `H` |
| Pause | `Space` |
| Speed | `1`, `2`, `4` or the 1× 2× 4× buttons |
| Airport / airspace view | `A` / `S` |
| Radio voice | 🔈 button (uses the browser's built-in speech) |

## Rules and scoring

- +100 for each departure handed off and each arrival parked at a gate
- −50 for each go-around, −25 for each TCAS climb, −10 every 20 s after a plane has waited over 2 minutes
- Arrivals that aren't **cleared to land** 2 km from the runway go around
- Pilots stop behind traffic ahead of them, but **not** for traffic crossing their path. A red ring means
  a predicted conflict: hold one of them!
- Landing traffic goes around if the runway is occupied. If you put that plane there, it's a **runway incursion** (incident).
- **Ground collision or mid-air collision = game over. 3 incidents = game over.**

## Demo script (about 5 minutes)

1. **Home page:** show the three airports and the leaderboard. Sign up / log in (shows auth).
2. Pick **LAX** → **Rush hour** (starts busy so the demo doesn't wait for traffic).
3. Push back a departure, taxi it to **25R** (the radio shows the real taxiway names), clear it for takeoff.
4. Assign an arrival to **25L**, clear it to land, then taxi it to a gate. It has to **hold short of 25R**: show the
   red hold-short bar and the "Cross runway" instruction. This is LAX's real layout.
5. Show a conflict: two planes crossing → red ring → **Hold position** on one.
6. Turn on the radio voice for a few seconds, and switch to **Airspace** view.
7. Let the game end (or crash two planes for fun). The score saves automatically, then open the **leaderboard**.

## Project structure

```
backend/
  app.py                Flask API: airports, auth, scores (+ serves the built frontend in production)
  airports/*.json       Game maps generated from real airport data
frontend/src/
  game/engine.js        Simulation: aircraft states, clearances, routing, conflicts, scoring
  game/airport.js       Runways, taxiway network, shortest-path taxi routing (Dijkstra)
  game/renderer.js      Canvas radar drawing
  game/geom.js          Geometry helpers (paths, headings)
  game/data.js          Airlines, aircraft types
  pages/Play.jsx        Game screen (strips, command panel, radio, radar)
  pages/Home.jsx        Airport selection + leaderboard
  pages/AuthPage.jsx    Log in / sign up
tools/build_airports.py Converts the real airport data into backend/airports/*.json
```

To rebuild the maps (optional): `python tools/build_airports.py`. It downloads the source data the first time.

## Deploy to Render

`render.yaml` is included. On https://render.com: **New → Blueprint** → pick your GitHub repo.
It builds the React app, then runs Flask with gunicorn, and Flask serves the built frontend.

Notes:
- If the build can't find `npm`, run `npm run build` in `frontend/` locally, commit `frontend/dist`,
  and change the build command to just `pip install -r backend/requirements.txt`.
- The free plan's disk is temporary, so SQLite scores reset when the service restarts. That's fine for a demo.
  To keep scores, create a Render PostgreSQL database, add `psycopg2-binary` to `backend/requirements.txt`,
  and set the `DATABASE_URL` environment variable.

## Credits

- Airport layouts (taxiways, gates, runway thresholds): FlightGear TerraSync ground networks,
  https://github.com/terrasync/main (GPL-2.0, FlightGear contributors)
- Runway widths: OurAirports, https://ourairports.com/data/ (public domain)
