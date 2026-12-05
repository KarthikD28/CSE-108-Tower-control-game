import { useEffect, useState } from "react";
import { api } from "../auth.jsx";

const NAMES = { EGLL: "Heathrow", KLAX: "LAX", KJFK: "JFK" };

export default function Leaderboard({ initial = "KLAX", highlightId = null }) {
  const [airport, setAirport] = useState(initial);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setRows(null);
    setError("");
    api(`/api/scores?airport=${airport}`).then(setRows).catch((e) => setError(e.message));
  }, [airport]);

  return (
    <div className="leaderboard">
      <div className="tabs">
        {Object.entries(NAMES).map(([icao, name]) => (
          <button key={icao} className={icao === airport ? "active" : ""} onClick={() => setAirport(icao)}>
            {name}
          </button>
        ))}
      </div>
      {error && <p className="muted">{error}</p>}
      {!rows && !error && <p className="muted">Loading…</p>}
      {rows && rows.length === 0 && <p className="muted empty">No scores yet. Be the first controller on the board.</p>}
      {rows && rows.length > 0 && (
        <table>
          <thead>
            <tr><th>#</th><th>Controller</th><th>Score</th><th>Departures</th><th>Arrivals</th><th>Time</th></tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.id} className={r.id === highlightId ? "me" : ""}>
                <td className="rank">{i + 1}</td>
                <td>{r.username}</td>
                <td className="mono strong">{r.score.toLocaleString()}</td>
                <td className="mono">{r.departures}</td>
                <td className="mono">{r.arrivals}</td>
                <td className="mono">{Math.floor(r.durationS / 60)}:{String(r.durationS % 60).padStart(2, "0")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
