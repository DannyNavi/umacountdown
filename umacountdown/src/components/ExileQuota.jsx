import { useEffect, useState } from "react";
import { EXILE_CIRCLE_IDS, fetchExileCircle, quotaRequest } from "../exile/circles";
import { clubQuotaCompletion, hasWeeklyFanBaseline, latestFanSnapshot, quotaWeek, weeklyFanProgress } from "../exile/weeklyFans";
import { formatRemaining } from "../formatRemaining";
import QuotaAdmin from "./QuotaAdmin";
import "./Club.css";
import "./ExileQuota.css";

const USERNAME_STORAGE_KEY = "exileQuotaUsername";
const fans = new Intl.NumberFormat("en-US");
const dates = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function ResetCountdown() {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  return (
    <p className="Club-lead">
      Next reset in <strong className="ExileQuota-countdown" role="timer">
        {formatRemaining(quotaWeek(now).resetAt - now)}
      </strong>
    </p>
  );
}

function QuotaPercentage({ progress }) {
  const percent = progress.target === 0
    ? 100
    : Math.min(100, Math.max(0, progress.earned / progress.target * 100));
  const label = percent.toLocaleString("en-US", { maximumFractionDigits: 1 });

  return (
    <div
      className="ExileQuota-percentage"
      role="progressbar"
      aria-label="Weekly quota completed"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      style={{ "--quota-progress": `${percent}%` }}
    >
      <span>{label}%</span>
    </div>
  );
}

function matchingMembers(circles, username, week) {
  const trainerId = username.replace(/\s/g, "");
  const matches = new Map();
  for (const { circle, members } of circles) {
    for (const member of members) {
      const nameMatches = member.trainer_name?.trim().toLowerCase() === username;
      const idMatches = String(member.viewer_id) === trainerId;
      if (!nameMatches && !idMatches) continue;

      // A transfer can leave the same trainer in multiple monthly club histories.
      const snapshot = latestFanSnapshot(member, week.today);
      const existing = matches.get(member.viewer_id);
      const updated = Date.parse(member.last_updated) || 0;
      if (!existing || (snapshot?.date ?? 0) > (existing.snapshot?.date ?? 0)
        || (snapshot?.date === existing.snapshot?.date && updated > existing.updated)) {
        matches.set(member.viewer_id, { member, circle, snapshot, updated });
      }
    }
  }
  return [...matches.values()];
}

async function lookup(username, week) {
  const quotas = await quotaRequest("/api/exile/quotas");
  const circles = await Promise.all(
    EXILE_CIRCLE_IDS.map((id) => fetchExileCircle(id, week.currentMonth))
  );
  const matches = matchingMembers(circles, username, week);
  const previousMonths = new Map();
  const results = await Promise.all(matches.map(async ({ member, circle }) => {
    const clubMembers = circles.find((data) => data.circle.circle_id === circle.circle_id).members;
    const target = quotas[circle.circle_id];
    let previousMembers = [];
    // A baseline substitute must not suppress the historical lookup.
    const needsHistory = clubMembers.some((trainer) =>
      !hasWeeklyFanBaseline(trainer, week)
      || !weeklyFanProgress(trainer, null, circle.name, week, target));
    if (needsHistory && week.baselineMonth.getUTCMonth() !== week.currentMonth.getUTCMonth()) {
      if (!previousMonths.has(circle.circle_id)) {
        previousMonths.set(circle.circle_id, fetchExileCircle(circle.circle_id, week.baselineMonth));
      }
      const previous = await previousMonths.get(circle.circle_id);
      previousMembers = previous.members;
    }
    const ranked = clubMembers.map((trainer) => ({
      member: trainer,
      progress: weeklyFanProgress(
        trainer,
        previousMembers.find(({ viewer_id }) => viewer_id === trainer.viewer_id),
        circle.name,
        week,
        target,
      ),
    })).filter((row) => row.progress !== null).sort((a, b) =>
      b.progress.earned - a.progress.earned
      || (a.member.trainer_name ?? "").localeCompare(b.member.trainer_name ?? ""));
    const progress = ranked.find((row) => row.member.viewer_id === member.viewer_id)?.progress ?? null;
    const completion = clubQuotaCompletion(ranked.map((row) => row.progress));
    return { member, club: circle.name, progress, topTrainers: ranked.slice(0, 5), completion };
  }));
  return results;
}

export default function ExileQuota() {
  const [username, setUsername] = useState(() => {
    try {
      return localStorage.getItem(USERNAME_STORAGE_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    const name = username.trim();
    if (!name || loading) return;

    try {
      localStorage.setItem(USERNAME_STORAGE_KEY, name);
    } catch {
      // The lookup still works when browser storage is unavailable.
    }

    const week = quotaWeek();
    setLoading(true);
    setResult(null);
    setError("");
    try {
      setResult({ name, week, matches: await lookup(name.toLowerCase(), week) });
    } catch {
      setError("Club fan data is temporarily unavailable. Try again in a moment.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="Club-page">
      <div className="Club-wrap ExileQuota-wrap">
        <div className="ExileQuota-admin-bar">
          <QuotaAdmin onSaved={() => setResult(null)} onLoginChange={setIsAdmin} />
        </div>
        <h1>Quota Check</h1>
        <ResetCountdown />

        <form className="ExileQuota-form" onSubmit={handleSubmit}>
          <label htmlFor="exile-username">Username or trainer ID</label>
          <div className="ExileQuota-fields">
            <input
              id="exile-username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              required
            />
            <button type="submit" disabled={loading || !username.trim()}>Check quota</button>
          </div>
        </form>

        <div aria-live="polite">
          {loading && <p className="Club-status">Checking fan totals…</p>}
          {error && <p className="Club-status Club-status--error">{error}</p>}
          {result && (
            <>
              {result.matches.length === 0 ? (
                <p className="Club-status">No member found with that username or trainer ID.</p>
              ) : (
                <>
                  <p className="Club-lead">{dates.formatRange(result.week.start, result.week.end)} (JST)</p>
                  {result.matches.map(({ member, club, progress, topTrainers, completion }) => (
                    <section key={member.viewer_id}>
                    <div className="Club-combined ExileQuota-result">
                      <div className="ExileQuota-details">
                      <h2>{member.trainer_name} · {club}</h2>
                      {result.matches.length > 1 && <p>Trainer ID {member.viewer_id}</p>}
                      {progress ? (
                        <>
                          <strong className="ExileQuota-remaining">
                            {progress.remaining > 0
                              ? `${fans.format(progress.remaining)} fans remaining`
                              : "Weekly quota met"}
                          </strong>
                          <p>{fans.format(progress.earned)} of {fans.format(progress.target)} fans earned this week</p>
                        </>
                      ) : (
                        <p>Weekly progress is unavailable because a fan snapshot is missing.</p>
                      )}
                      </div>
                      {progress && <QuotaPercentage progress={progress} />}
                    </div>
                    {isAdmin && (
                      <div className="Club-combined">
                        <h2>{club} quota completion</h2>
                        {completion.percent === null ? (
                          <p>No members with weekly progress yet.</p>
                        ) : (
                          <>
                            <strong>{completion.percent.toLocaleString("en-US", { maximumFractionDigits: 1 })}%</strong>
                            <p>Average across {completion.count} members with weekly progress. Each member counts up to 100%.</p>
                          </>
                        )}
                      </div>
                    )}
                    <div className="ExileQuota-leaderboard">
                      <h2>Top 5 trainers · {club}</h2>
                      <p className="Club-lead">Fans earned this week</p>
                      {topTrainers.length > 0 ? (
                        <ol>
                          {topTrainers.map((row) => (
                            <li key={row.member.viewer_id}>
                              <span>{row.member.trainer_name || `Trainer ${row.member.viewer_id}`}</span>
                              <strong>{fans.format(row.progress.earned)}</strong>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p>Weekly fan data is unavailable.</p>
                      )}
                    </div>
                    </section>
                  ))}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}
