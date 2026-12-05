import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import Header from "../components/Header.jsx";
import { useAuth } from "../auth.jsx";

export default function AuthPage({ mode }) {
  const { login, signup } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const isLogin = mode === "login";

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (isLogin) await login(username, password);
      else await signup(username, password);
      navigate(params.get("next") || "/");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="home">
      <Header />
      <div className="auth-wrap">
        <form className="auth-card" onSubmit={submit}>
          <h1>{isLogin ? "Welcome back, controller" : "Join the tower"}</h1>
          <p className="muted">{isLogin ? "Log in to save scores to the leaderboard." : "Create an account to save your scores."}</p>
          <label>
            <span>Username</span>
            <input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoComplete="username" />
          </label>
          <label>
            <span>Password</span>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={isLogin ? "current-password" : "new-password"} />
          </label>
          {error && <p className="form-error">{error}</p>}
          <button className="btn btn-block" disabled={busy}>{busy ? "…" : isLogin ? "Log in" : "Create account"}</button>
          <p className="muted small">
            {isLogin ? <>No account? <Link to="/signup">Sign up</Link></> : <>Already have one? <Link to="/login">Log in</Link></>}
          </p>
        </form>
      </div>
    </div>
  );
}
