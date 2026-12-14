"""
Tower Control - Flask backend

  GET  /api/airports             list of airports (for the home page)
  GET  /api/airports/<icao>      full airport map (runways, taxiways, gates)
  POST /api/auth/register        create account   {username, password}
  POST /api/auth/login           log in           {username, password}
  POST /api/auth/logout
  GET  /api/auth/me              who is logged in
  POST /api/scores               save a score (login required)
  GET  /api/scores?airport=KLAX  leaderboard
  GET  /api/scores/me            your best scores

Run:  python app.py   ->  http://localhost:5001
"""

import json
import os
import re
from datetime import datetime, timedelta, timezone

from dotenv import load_dotenv
from flask import Flask, abort, jsonify, request, send_from_directory
from flask_bcrypt import Bcrypt
from flask_jwt_extended import (
    JWTManager,
    create_access_token,
    get_jwt_identity,
    jwt_required,
    set_access_cookies,
    unset_jwt_cookies,
    verify_jwt_in_request,
)
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import func

load_dotenv()

HERE = os.path.dirname(os.path.abspath(__file__))
AIRPORT_DIR = os.path.join(HERE, "airports")
FRONTEND_DIST = os.path.join(HERE, "..", "frontend", "dist")

def database_url():
    """SQLite on your computer; PostgreSQL on Render when DATABASE_URL is set."""
    url = os.environ.get("DATABASE_URL", "sqlite:///tower.db")
    for prefix in ("postgres://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+psycopg2://" + url[len(prefix):]
    return url


app = Flask(__name__, static_folder=None)
app.config.update(
    SQLALCHEMY_DATABASE_URI=database_url(),
    JWT_SECRET_KEY=os.environ.get("JWT_SECRET_KEY", "dev-only-change-me-please-32-chars-min"),
    JWT_TOKEN_LOCATION=["cookies"],
    JWT_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "0") == "1",
    JWT_COOKIE_SAMESITE="Lax",
    JWT_COOKIE_CSRF_PROTECT=False,  # same-site cookie + JSON API; keep simple for the class project
    JWT_ACCESS_TOKEN_EXPIRES=timedelta(days=7),
)

db = SQLAlchemy(app)
bcrypt = Bcrypt(app)
jwt = JWTManager(app)


# ---------------------------------------------------------------- models

class User(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(32), unique=True, nullable=False)
    password_hash = db.Column(db.String(128), nullable=False)
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(timezone.utc))
    scores = db.relationship("Score", backref="user", lazy=True)

    def to_dict(self):
        return {"id": self.id, "username": self.username}


class Score(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("user.id"), nullable=False)
    airport = db.Column(db.String(4), nullable=False, index=True)
    score = db.Column(db.Integer, nullable=False)
    departures = db.Column(db.Integer, default=0)
    arrivals = db.Column(db.Integer, default=0)
    duration_s = db.Column(db.Integer, default=0)
    end_reason = db.Column(db.String(200))
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(timezone.utc))

    def to_dict(self):
        return {
            "id": self.id,
            "username": self.user.username,
            "airport": self.airport,
            "score": self.score,
            "departures": self.departures,
            "arrivals": self.arrivals,
            "durationS": self.duration_s,
            "endReason": self.end_reason,
            "createdAt": self.created_at.isoformat(),
        }


with app.app_context():
    db.create_all()


# ---------------------------------------------------------------- airports

AIRPORTS = {}
for fname in sorted(os.listdir(AIRPORT_DIR)):
    if fname.endswith(".json"):
        with open(os.path.join(AIRPORT_DIR, fname)) as f:
            data = json.load(f)
        AIRPORTS[data["icao"]] = data

ORDER = {"Easy": 0, "Medium": 1, "Hard": 2}


@app.get("/api/airports")
def list_airports():
    best = dict(
        db.session.query(Score.airport, func.max(Score.score)).group_by(Score.airport).all()
    )
    out = []
    for icao, a in AIRPORTS.items():
        out.append({
            "icao": icao,
            "iata": a["iata"],
            "name": a["name"],
            "city": a["city"],
            "difficulty": a["difficulty"],
            "description": a["description"],
            "runways": [
                {"id": r["id"], "width": r["width"], "a": [r["ends"][0]["x"], r["ends"][0]["y"]], "b": [r["ends"][1]["x"], r["ends"][1]["y"]]}
                for r in a["runways"]
            ],
            "gates": len(a["gates"]),
            "bounds": a["bounds"],
            "topScore": best.get(icao),
        })
    out.sort(key=lambda x: ORDER.get(x["difficulty"], 9))
    return jsonify(out)


@app.get("/api/airports/<icao>")
def get_airport(icao):
    a = AIRPORTS.get(icao.upper())
    if not a:
        return jsonify({"error": "Unknown airport"}), 404
    return jsonify(a)


# ---------------------------------------------------------------- auth

USERNAME_RE = re.compile(r"^[A-Za-z0-9_]{3,20}$")


def current_user():
    try:
        verify_jwt_in_request(optional=True)
    except Exception:
        return None
    uid = get_jwt_identity()
    return db.session.get(User, int(uid)) if uid else None


def login_response(user, status=200):
    resp = jsonify({"user": user.to_dict()})
    set_access_cookies(resp, create_access_token(identity=str(user.id)))
    return resp, status


@app.post("/api/auth/register")
def register():
    body = request.get_json(silent=True) or {}
    username = (body.get("username") or "").strip()
    password = body.get("password") or ""
    if not USERNAME_RE.match(username):
        return jsonify({"error": "Username must be 3-20 letters, numbers or _."}), 400
    if len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters."}), 400
    if User.query.filter(func.lower(User.username) == username.lower()).first():
        return jsonify({"error": "That username is taken."}), 409
    user = User(username=username, password_hash=bcrypt.generate_password_hash(password).decode())
    db.session.add(user)
    db.session.commit()
    return login_response(user, 201)


@app.post("/api/auth/login")
def login():
    body = request.get_json(silent=True) or {}
    user = User.query.filter(func.lower(User.username) == (body.get("username") or "").strip().lower()).first()
    if not user or not bcrypt.check_password_hash(user.password_hash, body.get("password") or ""):
        return jsonify({"error": "Wrong username or password."}), 401
    return login_response(user)


@app.post("/api/auth/logout")
def logout():
    resp = jsonify({"ok": True})
    unset_jwt_cookies(resp)
    return resp


@app.get("/api/auth/me")
def me():
    user = current_user()
    return jsonify({"user": user.to_dict() if user else None})


# ---------------------------------------------------------------- scores

@app.post("/api/scores")
@jwt_required()
def save_score():
    user = db.session.get(User, int(get_jwt_identity()))
    if not user:
        return jsonify({"error": "Please log in again."}), 401
    body = request.get_json(silent=True) or {}
    airport = (body.get("airport") or "").upper()
    if airport not in AIRPORTS:
        return jsonify({"error": "Unknown airport"}), 400
    try:
        s = Score(
            user_id=user.id,
            airport=airport,
            score=int(body.get("score", 0)),
            departures=int(body.get("departures", 0)),
            arrivals=int(body.get("arrivals", 0)),
            duration_s=int(body.get("durationS", 0)),
            end_reason=str(body.get("endReason", ""))[:200],
        )
    except (TypeError, ValueError):
        return jsonify({"error": "Bad score data"}), 400
    db.session.add(s)
    db.session.commit()
    # The leaderboard shows each player once, with their best score at this airport
    best = db.session.query(func.max(Score.score)).filter(Score.user_id == user.id, Score.airport == airport).scalar()
    better_players = (
        db.session.query(Score.user_id)
        .filter(Score.airport == airport, Score.score > best, Score.user_id != user.id)
        .distinct().count()
    )
    return jsonify({"score": s.to_dict(), "rank": better_players + 1, "best": best, "newBest": s.score >= best}), 201


@app.get("/api/scores")
def leaderboard():
    airport = (request.args.get("airport") or "").upper()
    q = Score.query
    if airport:
        q = q.filter(Score.airport == airport)
    rows = q.order_by(Score.score.desc(), Score.created_at.asc()).all()
    # Keep only each player's best score (the first one we see, since rows are sorted high to low)
    top, seen = [], set()
    for r in rows:
        if (r.user_id, r.airport) in seen:
            continue
        seen.add((r.user_id, r.airport))
        top.append(r)
        if len(top) == 10:
            break
    return jsonify([r.to_dict() for r in top])


@app.get("/api/scores/me")
@jwt_required()
def my_scores():
    uid = int(get_jwt_identity())
    rows = (
        db.session.query(Score.airport, func.max(Score.score), func.count(Score.id))
        .filter(Score.user_id == uid).group_by(Score.airport).all()
    )
    return jsonify({a: {"best": b, "games": c} for a, b, c in rows})


@app.errorhandler(401)
def unauthorized(_):
    return jsonify({"error": "Please log in."}), 401


@jwt.unauthorized_loader
def missing_token(_reason):
    return jsonify({"error": "Please log in."}), 401


@jwt.expired_token_loader
def expired_token(_h, _p):
    return jsonify({"error": "Session expired. Please log in again."}), 401


# ---------------------------------------------------------------- frontend (production)

@app.get("/", defaults={"path": ""})
@app.get("/<path:path>")
def frontend(path):
    if path.startswith("api/"):
        abort(404)
    if not os.path.isdir(FRONTEND_DIST):
        return "Frontend not built. In development, open http://localhost:5173", 404
    full = os.path.join(FRONTEND_DIST, path)
    if path and os.path.isfile(full):
        return send_from_directory(FRONTEND_DIST, path)
    return send_from_directory(FRONTEND_DIST, "index.html")


if __name__ == "__main__":
    app.run(port=5001, debug=True)