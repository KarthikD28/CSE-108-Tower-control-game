import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Game } from "../game/engine.js";
import { render, pickAircraft, screenToWorld, worldToScreen } from "../game/renderer.js";
import { api, useAuth } from "../auth.jsx";
import { Logo } from "../components/Header.jsx";

const SPEEDS = [1, 2, 4];
const fmtTime = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

// Which controller position handles each aircraft state
const GROUND_STATES = ["ready", "pushback", "pushed", "taxi", "vacated", "taxiin", "atgate"];
const DEPARTURE_STATES = ["holdshort", "lineup", "linedup", "takeoff", "departing"];
const ARRIVAL_STATES = ["inbound", "holding", "approach", "final", "goaround", "exiting"];

// Aircraft that need instructions first (longest wait on top), then the rest
const byPriority = (a, b) => (b.needsAction - a.needsAction) || (b.wait - a.wait);

function groupFlights(list) {
  const pick = (states) => list.filter((a) => states.includes(a.state)).sort(byPriority);
  return {
    ground: pick(GROUND_STATES),
    departure: pick(DEPARTURE_STATES),
    arrival: pick(ARRIVAL_STATES),
  };
}

export default function Play() {
  const { icao } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [airportData, setAirportData] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [phase, setPhase] = useState("brief"); // brief | playing | over
  const [snap, setSnap] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [speed, setSpeed] = useState(1);
  const [paused, setPaused] = useState(false);
  const [log, setLog] = useState([]);
  const [showHelp, setShowHelp] = useState(false);
  const [result, setResult] = useState(null);
  const [toast, setToast] = useState(null);

  const gameRef = useRef(null);
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const camRef = useRef({ cx: 0, cy: 0, scale: 0.2, w: 800, h: 600, dpr: 1 });
  const uiRef = useRef({ selectedId: null, speed: 1, paused: false });
  const logRef = useRef(null);

  uiRef.current.selectedId = selectedId;
  uiRef.current.speed = speed;
  uiRef.current.paused = paused || phase !== "playing";

  // ---- load the airport
  useEffect(() => {
    api(`/api/airports/${icao}`).then(setAirportData).catch((e) => setLoadError(e.message));
  }, [icao]);

  const fitView = useCallback((what = "airport") => {
    const g = gameRef.current;
    const cam = camRef.current;
    if (!g) return;
    if (what === "airspace") {
      cam.cx = 0; cam.cy = 0;
      cam.scale = Math.min(cam.w, cam.h) / 56000;
      return;
    }
    const [x0, y0, x1, y1] = g.airport.bounds;
    cam.cx = (x0 + x1) / 2;
    cam.cy = (y0 + y1) / 2;
    cam.scale = Math.min(cam.w / ((x1 - x0) * 1.22), cam.h / ((y1 - y0) * 1.3));
  }, []);

  // ---- start a game
  const start = useCallback((mode) => {
    const g = new Game(airportData, { mode });
    gameRef.current = g;
    window.__game = g; // handy for debugging in the browser console
    setLog([]);
    setSelectedId(null);
    setResult(null);
    g.on((ev) => {
      if (ev.type === "radio") {
        setLog((l) => [...l.slice(-80), ev]);
      } else if (ev.type === "gameover") {
        setPhase("over");
      } else if (ev.type === "strike") {
        setToast({ text: ev.text, kind: "danger", id: Math.random() });
      } else if (ev.type === "score" && ev.points >= 100) {
        setToast({ text: `+${ev.points} ${ev.callsign} ${ev.reason}`, kind: "good", id: Math.random() });
      }
    });
    fitView("airport");
    setSnap(g.snapshot());
    setPhase("playing");
    setPaused(false);
  }, [airportData, fitView]);

  // ---- canvas sizing
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(() => {
      const r = wrap.getBoundingClientRect();
      const cam = camRef.current;
      const first = cam.w === 800 && cam.h === 600;
      cam.w = r.width; cam.h = r.height; cam.dpr = window.devicePixelRatio || 1;
      const c = canvasRef.current;
      c.width = Math.round(r.width * cam.dpr);
      c.height = Math.round(r.height * cam.dpr);
      if (first && gameRef.current) fitView("airport");
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [airportData, fitView]);

  // ---- main loop
  useEffect(() => {
    if (!airportData) return;
    let raf, last = performance.now(), lastSnap = 0;
    const loop = (now) => {
      const g = gameRef.current;
      const realDt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (g && !uiRef.current.paused && !g.over) {
        let simDt = realDt * uiRef.current.speed;
        while (simDt > 0) {
          const step = Math.min(0.05, simDt);
          g.update(step);
          simDt -= step;
        }
      }
      const ctx = canvasRef.current?.getContext("2d");
      if (ctx && g) render(ctx, g, camRef.current, uiRef.current);
      if (g && now - lastSnap > 150) {
        lastSnap = now;
        setSnap(g.snapshot());
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [airportData]);

  // Before the game starts, show the airport behind the briefing
  useEffect(() => {
    if (airportData && !gameRef.current) {
      const g = new Game(airportData, { mode: "normal" });
      gameRef.current = g;
      g.aircraft = g.aircraft.filter((a) => a.state === "parked");
      requestAnimationFrame(() => fitView("airport"));
    }
  }, [airportData, fitView]);

  // ---- save score when the game ends
  useEffect(() => {
    if (phase !== "over") return;
    const g = gameRef.current;
    const payload = {
      airport: icao.toUpperCase(),
      score: g.score,
      departures: g.stats.departures,
      arrivals: g.stats.arrivals,
      durationS: Math.round(g.time),
      endReason: g.overReason,
    };
    if (!user) { setResult({ saved: false, ...payload }); return; }
    api("/api/scores", { method: "POST", body: payload })
      .then((d) => setResult({ saved: true, rank: d.rank, id: d.score.id, ...payload }))
      .catch((e) => setResult({ saved: false, error: e.message, ...payload }));
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- toasts
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  // ---- radio log autoscroll
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [log]);

  // ---- mouse: pan, zoom, select
  const drag = useRef(null);
  const onPointerDown = (e) => {
    drag.current = { x: e.clientX, y: e.clientY, cx: camRef.current.cx, cy: camRef.current.cy, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
    if (d.moved) {
      const cam = camRef.current;
      cam.cx = d.cx - dx / cam.scale;
      cam.cy = d.cy + dy / cam.scale;
    }
  };
  const onPointerUp = (e) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved || !gameRef.current || phase !== "playing") return;
    const rect = canvasRef.current.getBoundingClientRect();
    const ac = pickAircraft(gameRef.current, camRef.current, e.clientX - rect.left, e.clientY - rect.top);
    setSelectedId(ac && ac.state !== "parked" ? ac.id : null);
  };
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const onWheel = (e) => {
      e.preventDefault();
      const cam = camRef.current;
      const rect = c.getBoundingClientRect();
      const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
      const [wx, wy] = screenToWorld(cam, sx, sy);
      cam.scale = Math.min(3, Math.max(0.006, cam.scale * Math.exp(-e.deltaY * 0.0015)));
      cam.cx = wx - (sx - cam.w / 2) / cam.scale;
      cam.cy = wy + (sy - cam.h / 2) / cam.scale;
    };
    c.addEventListener("wheel", onWheel, { passive: false });
    return () => c.removeEventListener("wheel", onWheel);
  }, [airportData]);

  const zoom = (f) => { camRef.current.scale = Math.min(3, Math.max(0.006, camRef.current.scale * f)); };

  const centerOn = (id) => {
    const ac = gameRef.current?.aircraft.find((a) => a.id === id);
    if (!ac) return;
    const cam = camRef.current;
    const [sx, sy] = worldToScreen(cam, ac.x, ac.y);
    if (sx < 60 || sy < 60 || sx > cam.w - 60 || sy > cam.h - 260) {
      cam.cx = ac.x;
      cam.cy = ac.y - (cam.h * 0.12) / cam.scale; // keep it above the command panel
    }
  };

  const select = (id) => { setSelectedId(id); centerOn(id); };

  const issue = (cmd, arg) => {
    const g = gameRef.current;
    if (!g || selectedId == null) return;
    g.command(selectedId, cmd, arg);
    setSnap(g.snapshot());
  };

  // ---- keyboard shortcuts
  useEffect(() => {
    const onKey = (e) => {
      if (phase !== "playing" || e.target.tagName === "INPUT") return;
      const g = gameRef.current;
      if (e.code === "Space") { e.preventDefault(); setPaused((p) => !p); }
      else if (e.key === "1") setSpeed(1);
      else if (e.key === "2") setSpeed(2);
      else if (e.key === "3" || e.key === "4") setSpeed(4);
      else if (e.key === "Escape") setSelectedId(null);
      else if (e.key.toLowerCase() === "n" && g) {
        const list = g.snapshot().aircraft.filter((a) => a.needsAction).sort((a, b) => b.wait - a.wait);
        if (list.length) {
          const i = list.findIndex((a) => a.id === selectedId);
          select(list[(i + 1) % list.length].id);
        }
      } else if (e.key.toLowerCase() === "h" && g && selectedId != null) {
        const ac = g.aircraft.find((a) => a.id === selectedId);
        const cmds = ac ? g.commandsFor(ac) : [];
        const c = cmds.find((x) => x.id === "hold" || x.id === "continue");
        if (c) issue(c.id);
      } else if (e.key.toLowerCase() === "a") fitView("airport");
      else if (e.key.toLowerCase() === "s") fitView("airspace");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }); // re-bind every render so handlers see fresh state

  if (loadError) {
    return (
      <div className="center-screen">
        <h2>Couldn't load this airport</h2>
        <p className="muted">{loadError}</p>
        <Link to="/" className="btn">Back to airports</Link>
      </div>
    );
  }

  const g = gameRef.current;
  const selAc = g && selectedId != null ? g.aircraft.find((a) => a.id === selectedId) : null;
  const selSnap = snap?.aircraft.find((a) => a.id === selectedId);
  const commands = selAc && phase === "playing" ? g.commandsFor(selAc) : [];
  const groups = groupFlights(snap?.aircraft || []);

  return (
    <div className="play">
      {/* Top bar */}
      <header className="topbar">
        <div className="tb-left">
          <Logo />
          {airportData && (
            <div className="tb-airport">
              <span className="code">{airportData.iata}</span>
              <span className="name">{airportData.name}</span>
            </div>
          )}
        </div>
        {phase !== "brief" && snap && (
          <div className="tb-stats">
            <Stat label="Score" value={snap.score.toLocaleString()} big />
            <Stat label="Time" value={fmtTime(snap.time)} />
            <Stat label="Departed" value={snap.stats.departures} />
            <Stat label="Arrived" value={snap.stats.arrivals} />
            <div className="stat">
              <span className="label">Incidents</span>
              <span className="strikes">
                {Array.from({ length: snap.maxStrikes }).map((_, i) => (
                  <i key={i} className={i < snap.strikes ? "on" : ""} />
                ))}
              </span>
            </div>
          </div>
        )}
        <div className="tb-right">
          {phase === "playing" && (
            <div className="speed">
              <button className={paused ? "active" : ""} onClick={() => setPaused((p) => !p)} title="Pause (Space)">
                {paused ? "▶" : "❚❚"}
              </button>
              {SPEEDS.map((s) => (
                <button key={s} className={!paused && speed === s ? "active" : ""} onClick={() => { setSpeed(s); setPaused(false); }}>
                  {s}×
                </button>
              ))}
            </div>
          )}
          <button className="icon-btn" onClick={() => setShowHelp(true)} title="Help">?</button>
          <button className="icon-btn" onClick={() => navigate("/")} title="Quit">✕</button>
        </div>
      </header>

      <div className="play-body">
        {/* Flight strips */}
        <aside className="strips">
          <StripSection title="Ground" hint="Pushback, taxi to runway, taxi to gate" flights={groups.ground} selectedId={selectedId} onSelect={select} />
          <StripSection title="Departure" hint="Line up and takeoff" flights={groups.departure} selectedId={selectedId} onSelect={select} />
          <StripSection title="Arrival" hint="Assign runway, clear to land" flights={groups.arrival} selectedId={selectedId} onSelect={select} />
        </aside>

        {/* Radar */}
        <main className="radar" ref={wrapRef}>
          <canvas
            ref={canvasRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          />
          <div className="map-controls">
            <button onClick={() => zoom(1.3)} title="Zoom in">+</button>
            <button onClick={() => zoom(1 / 1.3)} title="Zoom out">−</button>
            <button onClick={() => fitView("airport")} title="Airport view (A)">Airport</button>
            <button onClick={() => fitView("airspace")} title="Airspace view (S)">Airspace</button>
          </div>
          <div className="legend">
            <span><i className="dot dep" /> Departure</span>
            <span><i className="dot arr" /> Arrival</span>
            <span><i className="bar" /> Holding short</span>
          </div>

          {paused && phase === "playing" && <div className="paused-banner">PAUSED · press Space</div>}
          {toast && <div key={toast.id} className={`toast ${toast.kind}`}>{toast.text}</div>}

          {/* Command panel */}
          {selAc && selSnap && phase === "playing" && (
            <div className={`command-panel ${selSnap.kind}`}>
              <div className="cp-head">
                <div>
                  <div className="cp-callsign">{selSnap.callsign} <span className="cp-type">{selSnap.type}</span></div>
                  <div className="cp-sub">{selSnap.airline} · {selSnap.typeName}</div>
                </div>
                <button className="cp-close" onClick={() => setSelectedId(null)}>✕</button>
              </div>
              <div className="cp-status">{selSnap.status}</div>
              <div className="cp-commands">
                {commands.length === 0 && <p className="muted small">No instructions needed right now.</p>}
                {commands.map((c) =>
                  c.options ? (
                    <div key={c.id + c.label} className={`cp-group ${c.secondary ? "secondary" : ""}`}>
                      <span className="cp-label">{c.label}</span>
                      <div className="cp-options">
                        {c.options.map((o) => (
                          <button
                            key={o}
                            className={`rwy ${selSnap.runway === o ? "current" : ""}`}
                            onMouseEnter={() => { uiRef.current.runwayHighlight = g.airport.ends.get(o)?.runway.id; }}
                            onMouseLeave={() => { uiRef.current.runwayHighlight = null; }}
                            onClick={() => { uiRef.current.runwayHighlight = null; issue(c.id, o); }}
                          >
                            {o}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <button
                      key={c.id + c.label}
                      className={`cmd ${c.primary ? "primary" : ""} ${c.danger ? "danger" : ""} ${c.secondary ? "secondary" : ""}`}
                      onClick={() => issue(c.id, c.arg)}
                    >
                      {c.label}
                    </button>
                  )
                )}
              </div>
            </div>
          )}

          {/* Briefing */}
          {phase === "brief" && airportData && (
            <div className="overlay">
              <div className="modal brief">
                <p className="eyebrow">{airportData.city}</p>
                <h2>{airportData.name} Tower</h2>
                <p className="muted">{airportData.description}</p>
                <HelpContent />
                <div className="modal-actions">
                  <button className="btn" onClick={() => start("normal")}>Start shift</button>
                  <button className="btn btn-ghost" onClick={() => start("rush")}>Rush hour (busy start)</button>
                </div>
              </div>
            </div>
          )}

          {showHelp && (
            <div className="overlay" onClick={() => setShowHelp(false)}>
              <div className="modal" onClick={(e) => e.stopPropagation()}>
                <h2>How to play</h2>
                <HelpContent />
                <div className="modal-actions"><button className="btn" onClick={() => setShowHelp(false)}>Got it</button></div>
              </div>
            </div>
          )}

          {phase === "over" && snap && (
            <div className="overlay">
              <div className="modal over">
                <p className="eyebrow danger">Shift over</p>
                <h2>{snap.overReason}</h2>
                <div className="final-stats">
                  <div><span>{snap.score.toLocaleString()}</span>Score</div>
                  <div><span>{snap.stats.departures}</span>Departures</div>
                  <div><span>{snap.stats.arrivals}</span>Arrivals</div>
                  <div><span>{fmtTime(snap.time)}</span>On duty</div>
                </div>
                {result?.saved && <p className="good">Score saved. You're #{result.rank} at {airportData.iata}!</p>}
                {result && !result.saved && !user && (
                  <p className="muted"><Link to={`/login?next=/play/${icao}`}>Log in</Link> to save scores to the leaderboard.</p>
                )}
                {result?.error && <p className="form-error">{result.error}</p>}
                <div className="modal-actions">
                  <button className="btn" onClick={() => window.location.reload()}>Play again</button>
                  <Link className="btn btn-ghost" to={`/leaderboard?airport=${icao}${result?.id ? `&score=${result.id}` : ""}`}>Leaderboard</Link>
                  <Link className="btn btn-ghost" to="/">Change airport</Link>
                </div>
              </div>
            </div>
          )}
        </main>

        {/* Radio */}
        <aside className="radio">
          <h3>Radio</h3>
          <div className="radio-log" ref={logRef}>
            {log.map((m, i) => (
              <div key={i} className={`msg ${m.kind}`} onClick={() => {
                const ac = m.callsign && gameRef.current?.aircraft.find((a) => a.callsign === m.callsign);
                if (ac) select(ac.id);
              }}>
                <span className="t">{fmtTime(m.t)}</span>
                <span className="from">{m.kind === "atc" ? "TWR" : m.from}</span>
                <span className="text">{m.text}</span>
              </div>
            ))}
          </div>
          <div className="keys">
            <span><kbd>N</kbd> next aircraft</span>
            <span><kbd>H</kbd> hold / continue</span>
            <span><kbd>Space</kbd> pause</span>
            <span><kbd>A</kbd>/<kbd>S</kbd> airport / airspace</span>
          </div>
        </aside>
      </div>
    </div>
  );
}

function Stat({ label, value, big }) {
  return (
    <div className={`stat ${big ? "big" : ""}`}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
    </div>
  );
}

function StripSection({ title, hint, flights, selectedId, onSelect }) {
  const waiting = flights.filter((a) => a.needsAction).length;
  return (
    <section className="strip-section">
      <h3>
        <span>{title}</span>
        <span className="section-counts">
          {waiting > 0 && <span className="count needs">{waiting} waiting</span>}
          <span className="count">{flights.length}</span>
        </span>
      </h3>
      <p className="section-hint">{hint}</p>
      {flights.length === 0 && <p className="muted small pad">No traffic.</p>}
      {flights.map((a) => (
        <Strip key={a.id} a={a} selected={a.id === selectedId} onClick={() => onSelect(a.id)} />
      ))}
    </section>
  );
}

function Strip({ a, selected, onClick }) {
  const waitCls = a.needsAction ? (a.wait > 120 ? "late" : a.wait > 60 ? "warn" : "") : "";
  return (
    <button className={`strip ${a.kind} ${selected ? "selected" : ""} ${a.conflict ? "conflict" : ""}`} onClick={onClick}>
      <div className="strip-row">
        <span className="cs">{a.callsign}</span>
        <span className="ty">{a.type}</span>
        {a.needsAction && a.wait > 5 && <span className={`wait ${waitCls}`}>{fmtTime(a.wait)}</span>}
      </div>
      <div className="strip-status">{a.conflict && <b>⚠ </b>}{a.status}</div>
    </button>
  );
}

function HelpContent() {
  return (
    <div className="help">
      <div>
        <h4><i className="dot dep" /> Departures</h4>
        <ol>
          <li><b>Approve pushback</b> when they call ready at the gate.</li>
          <li><b>Taxi to runway</b>. They stop at the red hold-short line.</li>
          <li><b>Cross runway</b> if their route crosses another runway.</li>
          <li><b>Cleared for takeoff</b> when the runway is clear.</li>
        </ol>
      </div>
      <div>
        <h4><i className="dot arr" /> Arrivals</h4>
        <ol>
          <li><b>Assign a runway</b>. They fly the approach on their own.</li>
          <li><b>Cleared to land</b> before 2 km out, or they go around.</li>
          <li>After landing: <b>Taxi to gate</b> (and cross runways if needed).</li>
        </ol>
      </div>
      <div className="help-wide">
        <h4>Stay safe</h4>
        <p>
          Planes stop behind traffic ahead, but <b>not</b> for traffic crossing their path. When you see a red
          conflict ring, select one of them and <b>Hold position</b>. Never clear a plane onto a runway with
          someone landing or taking off. Collisions end the game. Three incidents and you're relieved.
          Click a plane or a flight strip to give instructions. Drag to pan, scroll to zoom.
        </p>
      </div>
    </div>
  );
}