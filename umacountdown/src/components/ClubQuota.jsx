import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { EXILE_CLUBS, fetchExileCircle, loadClubProgress, quotaRequest } from "../exile/circles";
import { quotaWeek } from "../exile/weeklyFans";
import "./Club.css";
import "./ClubQuota.css";

const fans = new Intl.NumberFormat("en-US");
const dates = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export default function ClubQuota() {
  const { clubName } = useParams();
  const normalized = clubName.toLowerCase().replace(/[\s_-]+/g, "");
  const club = EXILE_CLUBS.find((item) =>
    item.slug.replace(/-/g, "") === normalized || String(item.id) === clubName);
  const [state, setState] = useState({ loading: true });
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!club) return;
    let cancelled = false;
    async function load() {
      setState({ loading: true });
      try {
        const week = quotaWeek();
        const [data, quotas] = await Promise.all([
          fetchExileCircle(club.id, week.currentMonth),
          quotaRequest("/api/exile/quotas"),
        ]);
        const rows = await loadClubProgress(data, week, quotas[club.id]);
        if (!cancelled) setState({ rows, week, clubId: club.id });
      } catch {
        if (!cancelled) setState({ error: "Could not load club progress. Please try again." });
      }
    }
    load();
    return () => { cancelled = true; };
  }, [club, refresh]);

  return (
    <main className="Club-page">
      <div className="Club-wrap ClubQuota-wrap">
        <Link to="/exile">Quota Check</Link>
        <h1>{club ? `${club.name} quota progress` : "Club not found"}</h1>
        <nav className="ClubQuota-nav" aria-label="Club quota sheets">
          {EXILE_CLUBS.map((item) => (
            <Link key={item.id} to={`/exile/${item.slug}`} aria-current={club?.id === item.id ? "page" : undefined}>{item.name}</Link>
          ))}
        </nav>
        {club && <button type="button" onClick={() => setRefresh((value) => value + 1)}>Refresh progress</button>}
        <div role="status">
          {club && state.loading && <p>Loading club progress…</p>}
          {club && state.error && <p>{state.error}</p>}
        </div>
        {club && state.clubId === club.id && state.rows && (
          <>
            <p className="Club-lead">{dates.formatRange(state.week.start, state.week.end)} (JST)</p>
            <div className="Club-table-wrap" tabIndex={0} role="region" aria-label="Weekly quota spreadsheet">
              <table className="Club-table ClubQuota-table">
                <thead><tr><th>#</th><th>Trainer</th><th>Trainer ID</th><th>Weekly fans</th><th>Quota</th><th>Remaining</th><th>Completion</th><th>Status</th></tr></thead>
                <tbody>
                  {state.rows.map(({ member, progress }, index) => (
                    <tr key={member.viewer_id}>
                      <td>{index + 1}</td>
                      <th scope="row">{member.trainer_name || "Unnamed trainer"}</th>
                      <td>{member.viewer_id}</td>
                      <td className="Club-num">{progress ? fans.format(progress.earned) : "—"}</td>
                      <td className="Club-num">{progress ? fans.format(progress.target) : "—"}</td>
                      <td className="Club-num">{progress ? fans.format(progress.remaining) : "—"}</td>
                      <td className="Club-num">{progress ? `${(progress.target === 0 ? 100 : Math.min(100, progress.earned / progress.target * 100)).toFixed(1)}%` : "—"}</td>
                      <td>{!progress ? "Missing fan snapshot" : progress.remaining === 0 ? "Quota met" : "In progress"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {state.rows.length === 0 && <p>No trainer data available.</p>}
          </>
        )}
      </div>
    </main>
  );
}
