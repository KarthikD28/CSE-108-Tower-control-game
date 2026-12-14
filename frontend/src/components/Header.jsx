import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../auth.jsx";

export function Logo({ onClick }) {
  return (
    <Link to="/" className="logo" onClick={onClick}>
      <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="7" fill="#0f1a2e" />
        <circle cx="16" cy="16" r="11" fill="none" stroke="#1e3a5f" strokeWidth="1.5" />
        <path d="M16 4l2 9 9 5v2l-9-2-1 6 3 2v2l-4-1-4 1v-2l3-2-1-6-9 2v-2l9-5z" fill="#38bdf8" />
      </svg>
      <span>Tower Control</span>
    </Link>
  );
}

export default function Header() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  return (
    <header className="site-header">
      <Logo />
      <nav>
        <Link to="/leaderboard">Leaderboard</Link>
        {user ? (
          <>
            <span className="user-chip">● {user.username}</span>
            <button className="btn-link" onClick={async () => { await logout(); navigate("/"); }}>Log out</button>
          </>
        ) : (
          <>
            <Link to="/login">Log in</Link>
            <Link to="/signup" className="btn btn-small">Sign up</Link>
          </>
        )}
      </nav>
    </header>
  );
}