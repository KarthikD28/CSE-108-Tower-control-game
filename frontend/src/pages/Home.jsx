import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import Header from "../components/Header.jsx";
import AirportPreview from "../components/AirportPreview.jsx";
import Leaderboard from "../components/Leaderboard.jsx";
import { api, useAuth } from "../auth.jsx";

export default function Home() {
  const [airports, setAirports] = useState(null);
  const [error, setError] = useState("");
  const { user } = useAuth();

  useEffect(() => {
    api("/api/airports").then(setAirports).catch((e) =>
      setError(e.message.includes("Failed") || e.message.includes("500") ? "Can't reach the server. Is the Flask backend running?" : e.message)
    );
  }, []);

  return (
    <div className="home">
      <Header />
      <section className="hero">
        <div className="hero-text">
          <p className="eyebrow">Air traffic control simulator</p>
          <h1>You have the tower.</h1>
          <p className="lede">
            Push back, taxi, and launch departures. Sequence arrivals, clear them to land, and get them to the gate.
            Real runway and taxiway layouts from the world's busiest airports. One mistake and it's a runway incursion.
          </p>
          {!user && (
            <p className="hint">
              <Link to="/signup">Create an account</Link> to save your scores to the leaderboard.
            </p>
          )}
        </div>
      </section>

      <section className="section">
        <h2>Choose your airport</h2>
        {error && <p className="error-box">{error}</p>}
        {!airports && !error && <p className="muted">Loading airports…</p>}
        <div className="airport-grid">
          {airports?.map((a) => (
            <Link to={`/play/${a.icao}`} key={a.icao} className="airport-card">
              <AirportPreview airport={a} />
              <div className="card-body">
                <div className="card-top">
                  <span className="code">{a.iata}</span>
                  <span className={`difficulty d-${a.difficulty.toLowerCase()}`}>{a.difficulty}</span>
                </div>
                <h3>{a.name}</h3>
                <p className="city">{a.city}</p>
                <p className="desc">{a.description}</p>
                <div className="card-stats">
                  <span><strong>{a.runways.length}</strong> runways</span>
                  <span><strong>{a.gates}</strong> gates</span>
                  <span>Top score <strong>{a.topScore != null ? a.topScore.toLocaleString() : "—"}</strong></span>
                </div>
                <span className="btn btn-block">Take control →</span>
              </div>
            </Link>
          ))}
        </div>
      </section>

      <section className="section how">
        <h2>How to play</h2>
        <div className="steps">
          <div><span>1</span><h4>Departures</h4><p>Approve pushback, taxi them to a runway, then clear them for takeoff.</p></div>
          <div><span>2</span><h4>Arrivals</h4><p>Assign a runway, clear them to land, then taxi them to a gate.</p></div>
          <div><span>3</span><h4>Keep it safe</h4><p>Hold aircraft at crossings and never clear two planes onto one runway.</p></div>
          <div><span>4</span><h4>Score</h4><p>+100 per flight handled. Go-arounds and delays cost points. Three incidents and you're out.</p></div>
        </div>
      </section>

      <section className="section">
        <h2>Leaderboard</h2>
        <Leaderboard />
      </section>

      <footer className="footer">
        Airport layouts: FlightGear TerraSync ground networks (GPL-2.0) · Runway data: OurAirports. Built for CSE 108.
      </footer>
    </div>
  );
}
