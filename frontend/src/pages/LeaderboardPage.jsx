import { useSearchParams } from "react-router-dom";
import Header from "../components/Header.jsx";
import Leaderboard from "../components/Leaderboard.jsx";

export default function LeaderboardPage() {
  const [params] = useSearchParams();
  return (
    <div className="home">
      <Header />
      <section className="section narrow">
        <h1 className="page-title">Leaderboard</h1>
        <Leaderboard initial={params.get("airport") || "KLAX"} highlightId={Number(params.get("score")) || null} />
      </section>
    </div>
  );
}
