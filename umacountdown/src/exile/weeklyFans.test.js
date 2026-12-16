import assert from "node:assert/strict";
import test from "node:test";
import { clubQuotaCompletion, hasWeeklyFanBaseline, quotaWeek, weeklyFanProgress } from "./weeklyFans.js";

test("club completion excludes zero and missing progress and caps each member at 100 percent", () => {
  assert.deepEqual(clubQuotaCompletion([
    { earned: 15_000_000, target: 30_000_000 },
    { earned: 60_000_000, target: 30_000_000 },
    { earned: 0, target: 30_000_000 },
    null,
  ]), { percent: 75, count: 2 });
  assert.deepEqual(clubQuotaCompletion([{ earned: 0, target: 30_000_000 }]), { percent: null, count: 0 });
  assert.deepEqual(clubQuotaCompletion([{ earned: 1, target: 0 }]), { percent: 100, count: 1 });
});

test("the report keeps the closing week through Monday JST and switches on Tuesday", () => {
  const beforeReset = quotaWeek(Date.parse("2026-11-09T14:59:59Z"));
  const afterReset = quotaWeek(Date.parse("2026-11-09T15:00:00Z"));
  assert.equal(beforeReset.start, Date.UTC(2026, 10, 2));
  assert.equal(beforeReset.end, Date.UTC(2026, 10, 9));
  assert.equal(beforeReset.resetAt, Date.parse("2026-11-09T15:00:00Z"));
  assert.equal(afterReset.start, Date.UTC(2026, 10, 9));
  assert.equal(afterReset.resetAt, Date.parse("2026-11-16T15:00:00Z"));
});

test("weekly progress uses the Monday baseline and each club's target", () => {
  const week = quotaWeek(Date.parse("2026-11-10T00:00:00Z"));
  const daily_fans = [];
  daily_fans[0] = 75_000_000;
  daily_fans[8] = 100_000_000;
  daily_fans[9] = 115_000_000;
  daily_fans[10] = 123_000_000; // Outside the requested window.
  const member = { year: 2026, month: 11, daily_fans };

  assert.deepEqual(weeklyFanProgress(member, null, "The Agency", week), {
    target: 30_000_000, earned: 15_000_000, remaining: 15_000_000,
  });
  assert.deepEqual(weeklyFanProgress(member, null, "Feature Act", week), {
    target: 20_000_000, earned: 15_000_000, remaining: 5_000_000,
  });
  assert.deepEqual(weeklyFanProgress(member, null, "The Agency", week, 40_000_000), {
    target: 40_000_000, earned: 15_000_000, remaining: 25_000_000,
  });
  assert.equal(weeklyFanProgress(member, null, "The Agency", week, 0).target, 0);
});

test("DannyN's Monday report shows 46,616,864 fans and a met quota", () => {
  const week = quotaWeek(Date.parse("2026-11-08T17:10:25Z"));
  const member = {
    year: 2026,
    month: 11,
    daily_fans: [1_078_122_976, 1_083_321_626, 1_088_171_672, 1_095_029_029,
      1_098_540_679, 1_109_741_582, 1_124_292_673, 1_129_308_768, 1_129_938_490],
  };

  assert.deepEqual(weeklyFanProgress(member, null, "Exile III", week), {
    target: 22_000_000, earned: 46_616_864, remaining: 0,
  });
});

test("a week that crosses a month boundary can use the prior month's history", () => {
  const week = quotaWeek(Date.parse("2026-10-02T06:00:00Z"));
  const daily_fans = [];
  daily_fans[27] = 100_000_000; // Monday, September 28 in JST.
  const previous = { year: 2026, month: 9, daily_fans };
  const member = { year: 2026, month: 10, daily_fans: [113_000_000, 120_000_000] };

  assert.equal(week.baselineMonth.getUTCMonth(), 8);
  assert.equal(week.currentMonth.getUTCMonth(), 9);
  assert.equal(hasWeeklyFanBaseline(member, week), false);
  assert.equal(weeklyFanProgress(member, null, "UmaChain", week), null);
  assert.deepEqual(weeklyFanProgress(member, previous, "UmaChain", week), {
    target: 30_000_000, earned: 20_000_000, remaining: 10_000_000,
  });
});

test("AttackingYoshi uses the approved December 8 snapshot for the missing December 7 baseline", () => {
  const week = quotaWeek(Date.parse("2026-12-10T20:00:00Z"));
  const member = { viewer_id: 837799311425, year: 2026, month: 12, daily_fans: [
    -765810304, -770092868, -771140947, -772073391, -772342905,
    -780728763, 0, 791096469, 794369690, 795438940, 802537703,
  ] };
  assert.equal(week.start, Date.UTC(2026, 11, 7));
  assert.equal(hasWeeklyFanBaseline(member, week), false);
  assert.deepEqual(weeklyFanProgress(member, null, "The Agency", week), {
    target: 30_000_000, earned: 11_441_234, remaining: 18_558_766,
  });
  assert.equal(weeklyFanProgress({ ...member, viewer_id: 123 }, null, "The Agency", week), null);
  const nextWeek = { ...week, start: Date.UTC(2026, 11, 14), today: Date.UTC(2026, 11, 16) };
  const laterMember = { ...member, daily_fans: [...member.daily_fans] };
  laterMember.daily_fans[15] = 810_000_000;
  assert.equal(weeklyFanProgress(laterMember, null, "The Agency", nextWeek), null);
});

test("valid signed baselines and historical baselines take priority over the substitute", () => {
  const week = quotaWeek(Date.parse("2026-12-10T20:00:00Z"));
  const daily_fans = [];
  daily_fans[6] = -780_000_000;
  daily_fans[9] = 795_000_000;
  const member = { viewer_id: "837799311425", year: 2026, month: 12, daily_fans };
  const previous = { ...member, daily_fans: [] };
  previous.daily_fans[6] = 770_000_000;
  assert.equal(hasWeeklyFanBaseline(member, week), true);
  assert.equal(weeklyFanProgress(member, previous, "The Agency", week).earned, 15_000_000);
  const missing = { ...member, daily_fans: [...daily_fans] };
  missing.daily_fans[6] = 0;
  assert.equal(hasWeeklyFanBaseline(missing, week), false);
  assert.equal(weeklyFanProgress(missing, previous, "The Agency", week).earned, 25_000_000);
});

test("missing baselines, latest totals and invalid reporting windows remain unavailable", () => {
  const week = quotaWeek(Date.parse("2026-12-10T20:00:00Z"));
  const member = { year: 2026, month: 12, daily_fans: [] };
  assert.equal(weeklyFanProgress(member, null, "The Agency", week), null);
  member.daily_fans[5] = 780_000_000; // Before the December 7 baseline.
  assert.equal(weeklyFanProgress(member, null, "The Agency", week), null);
  member.daily_fans[6] = -800_000_000;
  member.daily_fans[9] = 795_000_000;
  assert.equal(weeklyFanProgress(member, null, "The Agency", week), null);
});
