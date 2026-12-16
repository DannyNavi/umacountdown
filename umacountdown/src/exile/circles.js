import { hasWeeklyFanBaseline, weeklyFanProgress } from "./weeklyFans";

export const EXILE_CLUBS = [
  { id: 795535395, name: "The Agency", slug: "the-agency" },
  { id: 288603646, name: "UmaChain", slug: "umachain" },
  { id: 294758991, name: "Feature Act", slug: "feature-act" },
];
export const EXILE_CIRCLE_IDS = EXILE_CLUBS.map((club) => club.id);

export async function loadClubProgress(data, week, target) {
  const { circle, members } = data;
  let previousMembers = [];
  const needsHistory = members.some((trainer) =>
    !hasWeeklyFanBaseline(trainer, week)
    || !weeklyFanProgress(trainer, null, circle.name, week, target));
  if (needsHistory && week.baselineMonth.getUTCMonth() !== week.currentMonth.getUTCMonth()) {
    const previous = await fetchExileCircle(circle.circle_id, week.baselineMonth);
    previousMembers = previous.members;
  }
  return members.map((member) => ({
    member,
    progress: weeklyFanProgress(
      member,
      previousMembers.find(({ viewer_id }) => viewer_id === member.viewer_id),
      circle.name,
      week,
      target,
    ),
  })).sort((a, b) =>
    (b.progress?.earned ?? -1) - (a.progress?.earned ?? -1)
    || (a.member.trainer_name ?? "").localeCompare(b.member.trainer_name ?? ""));
}

export async function quotaRequest(path, options) {
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Request failed.");
  return body;
}

export async function fetchExileCircle(id, month) {
  const params = new URLSearchParams({ circle_id: id });
  if (month) {
    params.set("year", month.getUTCFullYear());
    params.set("month", month.getUTCMonth() + 1);
  }
  const response = await fetch(`/api/v4/circles?${params}`);
  if (!response.ok) throw new Error(`Could not load club ${id}`);
  const data = await response.json();
  if (!data.circle?.name || !Array.isArray(data.members)) {
    throw new Error(`Invalid club data for ${id}`);
  }
  const club = EXILE_CLUBS.find((item) => item.id === Number(id));
  return { ...data, circle: { ...data.circle, name: club?.name ?? data.circle.name } };
}
