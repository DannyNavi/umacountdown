import { Hono } from "hono";
import { cors } from "hono/cors";
import { applyBannerDates, applyBannerDatesToList, buildBannerDateMap } from "./bannerDates.js";
import {
  applyChaosBracket,
  applyManualBracket,
  beginQualifyingRound,
  clearRoundClock,
  createDefaultEvent,
  generateBracketTree,
  generateMatchupCommentary,
  isRoundExpired,
  loadEventsStore,
  rebalanceNextRound,
  resetOshiEvent,
  resolveExpiredRound,
  resolveMatchupWinner,
  saveEventsStore,
  updateEventsStore,
} from "./oshiWars/logic.js";
import {
  isAllowedVoter,
  normalizeVoterId,
} from "./oshiWars/voters.js";
import {
  lookupPracticePartner,
  parsePracticeLookup,
  practiceCacheTtlSeconds,
} from "./partnerLookup.js";
import { getVisitStats, recordVisit } from "./visits.js";
import { addPin, parsePinInput, readPins, removePin } from "./exilePins.js";
import { readQuotas, validQuotas } from "./exileQuotas.js";
export { OshiWarsStore } from "./oshiWars/OshiWarsStore.js";

const app = new Hono();

let cachedBannerList = null;
let cachedBannerDetails = new Map();

const CACHE_TIME = 1000 * 60 * 60;

let bannerListExpires = 0;
let bannerDetailsExpires = new Map();

app.use("*", cors());

app.get("/kv-test", async (c) => {
  await c.env.OSHI_WARS_KV.put("test", "Hello KV!");

  const value = await c.env.OSHI_WARS_KV.get("test");

  return c.text(value ?? "missing");
});

async function getBannerList() {
  const now = Date.now();

  if (cachedBannerList && now < bannerListExpires) {
    return cachedBannerList;
  }

  try {
    const response = await fetch("https://umapyoi.net/api/v1/gacha");

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();

    cachedBannerList = data;
    bannerListExpires = now + CACHE_TIME;

    return data;
  } catch (err) {
    if (cachedBannerList) {
      console.log("Using cached banner list.");
      return cachedBannerList;
    }

    throw err;
  }
}

async function getBannerDateMap() {
  try {
    const timeline = await readUmaResourceJson("banner_timeline");
    return buildBannerDateMap(timeline);
  } catch (err) {
    console.error("Failed to load uma.moe banner timeline:", err);
    return new Map();
  }
}

app.get("/api/v1/gacha", async (c) => {
  try {
    const data = await getBannerList();
    const dateMap = await getBannerDateMap();
    if (!dateMap.size) {
      return c.json({ error: "uma.moe timeline unavailable" }, 503);
    }
    const globalizedBanners = applyBannerDatesToList(data, dateMap).sort(
      (a, b) => a.start_date - b.start_date
    );

    const uniqueWindows = [...new Set(globalizedBanners.map((b) => b.start_date))];

    const page = parseInt(c.req.query("page") ?? "0", 10);
    const limit = parseInt(c.req.query("limit") ?? "1", 10);

    if (c.req.query("page") !== undefined) {
      const startIndex = page * limit;
      const endIndex = startIndex + limit;

      return c.json({
        currentPage: page,
        totalPages: uniqueWindows.length,
        totalBanners: globalizedBanners.length,
        banners: globalizedBanners.slice(startIndex, endIndex),
      });
    }

    return c.json(globalizedBanners);
  } catch (err) {
    console.error("Endpoint mapping error:", err);

    return c.json(
      {
        error: "Failed to compile the accelerated global timeline layout.",
      },
      500
    );
  }
});

app.get("/api/v1/gacha/:id", async (c) => {
  try {
    const id = c.req.param("id");

    const response = await fetch(`https://umapyoi.net/api/v1/gacha/${id}`);

    if (!response.ok) {
      throw new Error("Upstream API error");
    }

    const banner = await response.json();
    const dateMap = await getBannerDateMap();

    return c.json(applyBannerDates(banner, dateMap));
  } catch (err) {
    console.error(err);

    return c.json(
      {
        error: "Failed to load individual banner details",
      },
      500
    );
  }
});

const CIRCLE_LIST_PARAMS = ["page", "limit", "sort_by", "sort_dir", "query", "name"];

app.get("/api/v4/circles/list", async (c) => {
  const apiKey = getUmaApiKey(c.env);
  if (!apiKey) {
    return c.json(
      { error: "uma.moe API key not configured. Set key in server/.env or server/.dev.vars" },
      503
    );
  }

  const params = new URLSearchParams();
  for (const key of CIRCLE_LIST_PARAMS) {
    const value = c.req.query(key);
    if (value != null && value !== "") params.set(key, value);
  }
  if (!params.has("page")) params.set("page", "0");
  if (!params.has("limit")) params.set("limit", "100");
  if (!params.has("sort_by")) params.set("sort_by", "rank");
  if (!params.has("sort_dir")) params.set("sort_dir", "asc");

  const response = await fetch(
    `https://uma.moe/api/v4/circles/list?${params}`,
    {
      headers: {
        "X-API-Key": apiKey,
      },
    }
  );

  const body = await response.json().catch(() => ({}));
  return c.json(body, response.status);
});

app.get("/api/v4/circles", async (c) => {
  const apiKey = getUmaApiKey(c.env);
  const circleId = c.req.query("circle_id");

  if (!apiKey) {
    return c.json(
      { error: "uma.moe API key not configured. Set key in server/.env or server/.dev.vars" },
      503
    );
  }
  if (!circleId) {
    return c.json({ error: "circle_id is required" }, 400);
  }

  const params = new URLSearchParams({ circle_id: circleId });
  for (const key of ["year", "month"]) {
    const value = c.req.query(key);
    if (value) params.set(key, value);
  }

  const response = await fetch(
    `https://uma.moe/api/v4/circles?${params}`,
    {
      headers: {
        "X-API-Key": apiKey,
      },
    }
  );

  const body = await response.json().catch(() => ({}));
  return c.json(body, response.status);
});

const UMA_RESOURCE_ORIGIN = "https://uma.moe/resources/current";
const UMA_RESOURCE_NAMES = new Set(["factors", "skills", "banner_timeline", "affinity", "race_to_saddle_mapping"]);
let umaResourceCache = new Map();

async function readUmaResourceJson(name) {
  const cached = umaResourceCache.get(name);
  if (cached && Date.now() < cached.expires) return cached.body;

  const res = await fetch(`${UMA_RESOURCE_ORIGIN}/${name}.json.gz`, {
    headers: { Accept: "application/json, application/gzip, */*" },
  });
  if (!res.ok) {
    throw new Error(`uma.moe resource ${name} returned ${res.status}`);
  }

  const bytes = new Uint8Array(await res.arrayBuffer());
  const gzipped = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  let text;
  if (gzipped) {
    const stream = new Response(bytes).body.pipeThrough(
      new DecompressionStream("gzip")
    );
    text = await new Response(stream).text();
  } else {
    text = new TextDecoder().decode(bytes);
  }

  const body = JSON.parse(text);
  umaResourceCache.set(name, { body, expires: Date.now() + CACHE_TIME });
  return body;
}

app.get("/api/v4/resources/:name", async (c) => {
  const name = c.req.param("name");
  if (!UMA_RESOURCE_NAMES.has(name)) {
    return c.json({ error: "Unknown uma.moe resource" }, 404);
  }
  try {
    const body = await readUmaResourceJson(name);
    c.header("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
    // Parent Share needs pair scores only; avoid transferring the much larger
    // three-character table used by the full lineage planner.
    return c.json(name === "affinity" ? { chars: body.chars, aff2: body.aff2 } : body);
  } catch (err) {
    return c.json(
      { error: err?.message || `Failed to load ${name}` },
      502
    );
  }
});

function getUmaApiKey(env) {
  return env?.key || env?.UMA_API_KEY || "";
}

function practiceCacheKey(requestUrl, partnerId, kind) {
  const url = new URL(requestUrl);
  url.search = "";
  // v8: flush any poisoned partner cache entries; browser no longer stores these.
  url.searchParams.set("v", "8");
  url.searchParams.set("id", partnerId);
  url.searchParams.set("type", kind);
  return new Request(url.toString(), { method: "GET" });
}

async function matchPracticeCache(cacheKey) {
  try {
    if (typeof caches === "undefined" || !caches.default) return null;
    return await caches.default.match(cacheKey);
  } catch {
    return null;
  }
}

async function deletePracticeCache(cacheKey) {
  try {
    if (typeof caches === "undefined" || !caches.default) return false;
    return await caches.default.delete(cacheKey);
  } catch {
    return false;
  }
}

function putPracticeCache(c, cacheKey, response) {
  try {
    if (typeof caches === "undefined" || !caches.default) return;
    const put = caches.default.put(cacheKey, response.clone());
    if (c.executionCtx?.waitUntil) c.executionCtx.waitUntil(put);
  } catch {
    // Cache API is Cloudflare-only; ignore on Node.
  }
}

app.get("/api/v4/practice", async (c) => {
  const apiKey = getUmaApiKey(c.env);
  const parsed = parsePracticeLookup(c.req.query("id"), c.req.query("type"));
  const refresh =
    c.req.query("refresh") === "1" ||
    c.req.query("refresh") === "true" ||
    c.req.query("nocache") === "1";

  if (!apiKey) {
    return c.json(
      { error: "uma.moe API key not configured. Set key in server/.env or server/.dev.vars" },
      503
    );
  }
  if (parsed.error) {
    return c.json({ error: parsed.error }, 400);
  }

  const { partnerId, kind } = parsed;
  const cacheKey = practiceCacheKey(c.req.url, partnerId, kind);
  if (refresh) {
    await deletePracticeCache(cacheKey);
  } else {
    const cached = await matchPracticeCache(cacheKey);
    if (cached) {
      const headers = new Headers(cached.headers);
      headers.set("X-Cache", "HIT");
      headers.set("Cache-Control", "private, no-store");
      return new Response(cached.body, { status: cached.status, headers });
    }
  }

  try {
    const browserProof =
      c.req.header("X-Browser-Proof") ||
      c.req.query("browser_proof") ||
      c.env?.UMA_BROWSER_PROOF ||
      c.env?.uma_browser_proof ||
      null;
    const result = await lookupPracticePartner(apiKey, partnerId, {
      kind,
      browserProof: browserProof ? String(browserProof).trim() : null,
    });
    const response = c.json(result.body, result.status);
    if (result.ok && result.status === 200) {
      // Edge Cache API keeps a short TTL copy. Do not let browsers (Opera GX)
      // HTTP-cache these — wrong IDs were showing a prior character.
      const edge = response.clone();
      edge.headers.set(
        "Cache-Control",
        `public, max-age=${practiceCacheTtlSeconds(kind)}`
      );
      edge.headers.set("X-Cache", refresh ? "BYPASS" : "MISS");
      putPracticeCache(c, cacheKey, edge);
      response.headers.set("Cache-Control", "private, no-store");
      response.headers.set("X-Cache", refresh ? "BYPASS" : "MISS");
    } else {
      response.headers.set("Cache-Control", "no-store");
    }
    return response;
  } catch (err) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    return c.json(
      {
        error: timedOut
          ? "Lookup timed out"
          : err?.message || "Failed to look up practice partner",
      },
      timedOut ? 504 : 502
    );
  }
});

// ----------------- OSHI WARS API -----------------

function getOshiAdminToken(env) {
  return env?.OSHI_ADMIN_TOKEN || "";
}

function requireOshiAdmin(c) {
  const expected = getOshiAdminToken(c.env);
  if (!expected) {
    return c.json({ error: "Admin auth not configured on server" }, 503);
  }
  const auth = c.req.header("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (token !== expected) {
    return c.json({ error: "Admin authentication required" }, 401);
  }
  return null;
}

app.get("/api/exile/quotas", async (c) => {
  c.header("Cache-Control", "no-store");
  return c.json(await readQuotas(c.env));
});

app.put("/api/exile/quotas", async (c) => {
  const denied = requireOshiAdmin(c);
  if (denied) return denied;
  const quotas = await c.req.json().catch(() => null);
  if (!validQuotas(quotas)) {
    return c.json({ error: "Enter a whole fan target from 0 to 1 billion for every club." }, 400);
  }
  if (!c.env?.OSHI_WARS_KV) {
    return c.json({ error: "Quota storage is unavailable." }, 503);
  }
  await c.env.OSHI_WARS_KV.put("exile_quotas", JSON.stringify(quotas));
  return c.json(quotas);
});

app.get("/api/events", async (c) => {
  const eventsStore = await loadEventsStore(c.env);
  return c.json(Object.values(eventsStore));
});

app.get("/api/events/:id", async (c) => {
  const eventId = c.req.param("id");
  const eventsStore = await loadEventsStore(c.env);
  const existing = eventsStore[eventId];
  if (!existing) {
    return c.json({ error: "Event not found" }, 404);
  }

  if (!isRoundExpired(existing)) {
    return c.json(existing);
  }

  try {
    const result = await updateEventsStore(c.env, (store) => {
      const event = store[eventId];
      if (!event) return { ok: false, status: 404, error: "Event not found" };
      resolveExpiredRound(event);
      return { ok: true, payload: event };
    });
    if (!result.ok) {
      return c.json({ error: result.error }, result.status || 404);
    }
    return c.json(result.payload);
  } catch {
    return c.json(existing);
  }
});

app.post("/api/events", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { title, subtitle, description, bannerUrl, maxTournamentSize } = body;
  const newId = `event-${Date.now()}`;

  const defaultEvt = createDefaultEvent();
  const event = {
    ...defaultEvt,
    id: newId,
    title: title || defaultEvt.title,
    subtitle: subtitle || defaultEvt.subtitle,
    description: description || defaultEvt.description,
    bannerUrl: bannerUrl || defaultEvt.bannerUrl,
    maxTournamentSize: maxTournamentSize || 16,
    stage: "qualifying",
    createdAt: new Date().toISOString(),
  };

  const eventsStore = await loadEventsStore(c.env);
  eventsStore[event.id] = event;
  await saveEventsStore(c.env, eventsStore);
  return c.json(event);
});

app.post("/api/events/:id/reset", async (c) => {
  const denied = requireOshiAdmin(c);
  if (denied) return denied;

  try {
    const fresh = await resetOshiEvent(c.env, c.req.param("id"));
    return c.json(fresh);
  } catch (err) {
    console.error("Reset failed:", err);
    return c.json({ error: err.message || "Failed to reset tournament" }, 500);
  }
});

app.post("/api/admin/login", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { username, password } = body;
  const expectedUser = c.env?.OSHI_ADMIN_USERNAME || "admin";
  const expectedPass = c.env?.OSHI_ADMIN_PASSWORD;
  const expectedToken = getOshiAdminToken(c.env);

  if (!expectedPass || !expectedToken) {
    return c.json({ error: "Admin auth not configured on server" }, 503);
  }

  if (username === expectedUser && password === expectedPass) {
    return c.json({ success: true, token: expectedToken });
  }
  return c.json({ error: "Invalid admin username or password" }, 401);
});

/** Aggregate page views — no cookies, IPs, or visitor IDs stored. */
app.post("/api/visits", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const stats = await recordVisit(c.env, body?.path);
  if (!stats) {
    return c.json({ error: "Unsupported path" }, 400);
  }
  return c.json({ ok: true });
});

app.get("/api/visits", async (c) => {
  const denied = requireOshiAdmin(c);
  if (denied) return denied;
  const stats = await getVisitStats(c.env);
  return c.json(stats);
});

app.get("/api/v4/exile/pins", async (c) => {
  try {
    const pins = await readPins(c.env);
    return c.json({ pins }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return c.json({ error: "The atlas could not be read." }, 500);
  }
});

app.post("/api/v4/exile/pins", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = parsePinInput(body);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, 400);
  }

  try {
    const pin = await addPin(c.env, parsed.value);
    return c.json({ pin }, 201);
  } catch (error) {
    if (error?.code === "ATLAS_FULL") {
      return c.json(
        { error: "The atlas is full for now. Five hundred homes are already marked." },
        409
      );
    }
    return c.json({ error: "The pin could not be saved." }, 500);
  }
});

app.delete("/api/v4/exile/pins/:id", async (c) => {
  try {
    const pin = await removePin(c.env, c.req.param("id"));
    return c.json({ pin }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error?.code === "NOT_FOUND") {
      return c.json({ error: "That pin could not be found." }, 404);
    }
    return c.json({ error: "The pin could not be removed." }, 500);
  }
});

app.post("/api/events/:id/start-qualifying", async (c) => {
  const denied = requireOshiAdmin(c);
  if (denied) return denied;

  const body = await c.req.json().catch(() => ({}));
  const hours = Number(body.durationHours) || 24;
  const eventId = c.req.param("id");

  try {
    const result = await updateEventsStore(c.env, (eventsStore) => {
      const event = eventsStore[eventId];
      if (!event) return { ok: false, status: 404, error: "Event not found" };
      beginQualifyingRound(event, hours);
      return { ok: true, payload: event };
    });

    if (!result.ok) {
      return c.json({ error: result.error }, result.status || 400);
    }
    return c.json(result.payload);
  } catch (err) {
    return c.json(
      { error: err.message || "Failed to start qualifying" },
      409
    );
  }
});

app.post("/api/events/:id/characters", async (c) => {
  const eventsStore = await loadEventsStore(c.env);
  const event = eventsStore[c.req.param("id")];
  if (!event) return c.json({ error: "Event not found" }, 404);

  const body = await c.req.json().catch(() => ({}));
  const { name, series, avatarUrl, bio, quote, category } = body;
  if (!name || !series) {
    return c.json({ error: "Name and series are required" }, 400);
  }

  const newChar = {
    id: `char-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    name,
    series,
    avatarUrl:
      avatarUrl ||
      "https://images.unsplash.com/photo-1534447677768-be436bb09401?w=600&auto=format&fit=crop&q=80",
    bio: bio || "Contender in the Oshi Wars tournament.",
    quote: quote || "",
    category: category || "General",
    qualifyingScore: 10,
    qualifyingVotesCount: 1,
    averageRating: 10.0,
  };

  event.characters.push(newChar);
  await saveEventsStore(c.env, eventsStore);
  return c.json(newChar);
});

app.post("/api/events/:id/submit-ballot", async (c) => {
  const eventsStore = await loadEventsStore(c.env);
  const event = eventsStore[c.req.param("id")];
  if (!event) return c.json({ error: "Event not found" }, 404);

  const body = await c.req.json().catch(() => ({}));
  const { voterId, rankings } = body;
  const cleanVoterId = normalizeVoterId(voterId);

  if (!cleanVoterId) {
    return c.json({ error: "Voter ID is required" }, 400);
  }

  if (!isAllowedVoter(cleanVoterId)) {
    return c.json({ error: "Voter ID is not on the allowed list" }, 403);
  }

  if (!rankings || !Array.isArray(rankings) || rankings.length === 0) {
    return c.json({ error: "At least one character ranking is required" }, 400);
  }

  event.ballots = event.ballots || [];

  const alreadyVoted = event.ballots.some(
    (b) => b.voterId.toLowerCase() === cleanVoterId.toLowerCase()
  );
  if (alreadyVoted) {
    return c.json({ error: "Already voted" }, 409);
  }

  const ballotChoices = [];

  rankings.forEach(({ rank, characterId }) => {
    if (!characterId) return;
    const char = event.characters.find((ch) => ch.id === characterId);
    if (char) {
      const points = Math.max(1, 6 - rank);
      ballotChoices.push({ rank, characterId, points });
    }
  });

  const newBallot = {
    id: `ballot-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    voterId: cleanVoterId,
    timestamp: new Date().toISOString(),
    choices: ballotChoices,
  };

  event.ballots.unshift(newBallot);

  event.characters.forEach((ch) => {
    ch.qualifyingScore = 0;
    ch.qualifyingVotesCount = 0;
    ch.firstPlaceVotes = 0;
  });

  event.ballots.forEach((b) => {
    b.choices.forEach((choice) => {
      const char = event.characters.find((ch) => ch.id === choice.characterId);
      if (char) {
        char.qualifyingScore = (char.qualifyingScore || 0) + choice.points;
        char.qualifyingVotesCount = (char.qualifyingVotesCount || 0) + 1;
        if (choice.rank === 1) {
          char.firstPlaceVotes = (char.firstPlaceVotes || 0) + 1;
        }
      }
    });
  });

  event.characters.forEach((char) => {
    char.averageRating = Number(
      (
        (char.qualifyingScore || 0) / Math.max(1, char.qualifyingVotesCount || 1)
      ).toFixed(1)
    );
  });

  await saveEventsStore(c.env, eventsStore);
  return c.json({ success: true, ballot: newBallot, event });
});

app.post("/api/events/:id/qualify-vote", async (c) => {
  const eventsStore = await loadEventsStore(c.env);
  const event = eventsStore[c.req.param("id")];
  if (!event) return c.json({ error: "Event not found" }, 404);

  const body = await c.req.json().catch(() => ({}));
  const { characterId, rating } = body;
  const char = event.characters.find((ch) => ch.id === characterId);
  if (!char) return c.json({ error: "Character not found" }, 404);

  const numRating = Math.min(10, Math.max(1, Number(rating) || 5));
  char.qualifyingScore += numRating;
  char.qualifyingVotesCount += 1;
  char.averageRating = Number(
    (char.qualifyingScore / char.qualifyingVotesCount).toFixed(1)
  );

  await saveEventsStore(c.env, eventsStore);
  return c.json({ success: true, character: char });
});

app.post("/api/events/:id/seed", async (c) => {
  const eventsStore = await loadEventsStore(c.env);
  const event = eventsStore[c.req.param("id")];
  if (!event) return c.json({ error: "Event not found" }, 404);

  const body = await c.req.json().catch(() => ({}));
  const targetSize = body.maxTournamentSize || event.maxTournamentSize || 32;
  event.maxTournamentSize = targetSize;

  const sorted = [...event.characters].sort((a, b) => {
    if ((b.qualifyingScore || 0) !== (a.qualifyingScore || 0)) {
      return (b.qualifyingScore || 0) - (a.qualifyingScore || 0);
    }
    if ((b.firstPlaceVotes || 0) !== (a.firstPlaceVotes || 0)) {
      return (b.firstPlaceVotes || 0) - (a.firstPlaceVotes || 0);
    }
    if ((b.qualifyingVotesCount || 0) !== (a.qualifyingVotesCount || 0)) {
      return (b.qualifyingVotesCount || 0) - (a.qualifyingVotesCount || 0);
    }
    return a.name.localeCompare(b.name);
  });

  sorted.forEach((char, index) => {
    if (index < targetSize) {
      char.seed = index + 1;
      char.isEliminated = false;
    } else {
      char.seed = undefined;
      char.isEliminated = true;
    }
  });

  const topContenders = sorted.slice(0, targetSize);
  event.matchups = generateBracketTree(event.id, topContenders, targetSize);
  event.stage = "bracket";
  event.mode = "standard";
  event.currentRound = 1;
  event.winnerId = null;
  clearRoundClock(event);

  await saveEventsStore(c.env, eventsStore);
  return c.json(event);
});

/** Admin: Chaos Mode — randomly seed EVERY character; votes weight odds only. */
app.post("/api/events/:id/chaos-seed", async (c) => {
  const denied = requireOshiAdmin(c);
  if (denied) return denied;

  const eventId = c.req.param("id");

  try {
    const result = await updateEventsStore(c.env, (eventsStore) => {
      const event = eventsStore[eventId];
      if (!event) return { ok: false, status: 404, error: "Event not found" };
      try {
        applyChaosBracket(event);
      } catch (err) {
        return { ok: false, status: 400, error: err.message || "Invalid chaos bracket" };
      }
      return { ok: true, payload: event };
    });

    if (!result.ok) {
      return c.json({ error: result.error }, result.status || 400);
    }
    return c.json(result.payload);
  } catch (err) {
    return c.json({ error: err.message || "Failed to start Chaos Mode" }, 409);
  }
});

/** Admin: build a bracket from an explicit seed-ordered character ID list. */
app.post("/api/events/:id/manual-bracket", async (c) => {
  const denied = requireOshiAdmin(c);
  if (denied) return denied;

  const body = await c.req.json().catch(() => ({}));
  const { characterIds, maxTournamentSize } = body;
  const eventId = c.req.param("id");

  try {
    const result = await updateEventsStore(c.env, (eventsStore) => {
      const event = eventsStore[eventId];
      if (!event) return { ok: false, status: 404, error: "Event not found" };
      try {
        applyManualBracket(
          event,
          characterIds,
          maxTournamentSize || event.maxTournamentSize || 32
        );
      } catch (err) {
        return { ok: false, status: 400, error: err.message || "Invalid bracket" };
      }
      return { ok: true, payload: event };
    });

    if (!result.ok) {
      return c.json({ error: result.error }, result.status || 400);
    }
    return c.json(result.payload);
  } catch (err) {
    return c.json({ error: err.message || "Failed to build bracket" }, 409);
  }
});

app.post("/api/events/:id/vote-matchup", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { matchupId, characterId, voterId } = body;
  const cleanVoterId = normalizeVoterId(voterId);
  const eventId = c.req.param("id");

  if (!cleanVoterId) {
    return c.json({ error: "Voter ID is required" }, 400);
  }

  if (!isAllowedVoter(cleanVoterId)) {
    return c.json({ error: "Voter ID is not on the allowed list" }, 403);
  }

  try {
    const result = await updateEventsStore(c.env, (eventsStore) => {
      const event = eventsStore[eventId];
      if (!event) return { ok: false, status: 404, error: "Event not found" };

      resolveExpiredRound(event);

      const matchup = event.matchups.find((m) => m.id === matchupId);
      if (!matchup) return { ok: false, status: 404, error: "Matchup not found" };

      if (matchup.isCompleted) {
        return { ok: false, status: 400, error: "Matchup is already completed" };
      }

      if (
        event.roundEndTime &&
        Date.now() >= new Date(event.roundEndTime).getTime()
      ) {
        return {
          ok: false,
          status: 400,
          error: "This round's 24h voting window has ended",
        };
      }

      matchup.voters = Array.isArray(matchup.voters) ? matchup.voters : [];
      const alreadyVoted = matchup.voters.some(
        (id) => id.toLowerCase() === cleanVoterId.toLowerCase()
      );
      if (alreadyVoted) {
        return { ok: false, status: 409, error: "Already voted" };
      }

      if (characterId === matchup.character1Id) {
        matchup.votes1 += 1;
      } else if (characterId === matchup.character2Id) {
        matchup.votes2 += 1;
      } else {
        return {
          ok: false,
          status: 400,
          error: "Character is not in this matchup",
        };
      }

      matchup.voters.push(cleanVoterId);
      return { ok: true, payload: { success: true, matchup, event } };
    });

    if (!result.ok) {
      return c.json({ error: result.error }, result.status || 400);
    }
    return c.json(result.payload);
  } catch (err) {
    return c.json({ error: err.message || "Failed to vote" }, 409);
  }
});

app.post("/api/events/:id/advance-matchup", async (c) => {
  const denied = requireOshiAdmin(c);
  if (denied) return denied;

  const body = await c.req.json().catch(() => ({}));
  const { matchupId, winnerId: forcedWinnerId } = body;
  const eventId = c.req.param("id");

  try {
    const result = await updateEventsStore(c.env, (eventsStore) => {
      const event = eventsStore[eventId];
      if (!event) return { ok: false, status: 404, error: "Event not found" };

      resolveExpiredRound(event);

      const matchup = event.matchups.find((m) => m.id === matchupId);
      if (!matchup) return { ok: false, status: 404, error: "Matchup not found" };

      if (matchup.isCompleted) {
        return {
          ok: true,
          payload: { success: true, event, note: "Matchup already completed" },
        };
      }

      const winnerId = resolveMatchupWinner(event, matchup, forcedWinnerId || null);

      if (!winnerId) {
        return { ok: false, status: 400, error: "Cannot determine winner" };
      }

      matchup.winnerId = winnerId;
      matchup.isCompleted = true;

      const loserId =
        winnerId === matchup.character1Id
          ? matchup.character2Id
          : matchup.character1Id;
      if (loserId) {
        const loser = event.characters.find((ch) => ch.id === loserId);
        if (loser) loser.isEliminated = true;
      }

      // When the round is fully done, re-pair winners high vs low for the next round.
      // (Do not use fixed nextMatchup slots — those can force 1v2 early.)
      const currentRoundMatches = event.matchups.filter(
        (m) => m.round === event.currentRound
      );
      if (
        currentRoundMatches.length > 0 &&
        currentRoundMatches.every((m) => m.isCompleted)
      ) {
        const maxRound = Math.max(...event.matchups.map((m) => m.round));
        if (event.currentRound >= maxRound) {
          event.winnerId = winnerId;
          event.stage = "completed";
          clearRoundClock(event);
        } else {
          rebalanceNextRound(event);
        }
      }

      return { ok: true, payload: { success: true, event } };
    });

    if (!result.ok) {
      return c.json({ error: result.error }, result.status || 400);
    }
    return c.json(result.payload);
  } catch (err) {
    return c.json({ error: err.message || "Failed to advance matchup" }, 409);
  }
});

app.post("/api/events/:id/simulate-round", async (c) => {
  const denied = requireOshiAdmin(c);
  if (denied) return denied;

  const eventsStore = await loadEventsStore(c.env);
  const event = eventsStore[c.req.param("id")];
  if (!event) return c.json({ error: "Event not found" }, 404);

  const activeMatches = event.matchups.filter(
    (m) =>
      m.round === event.currentRound &&
      !m.isCompleted &&
      m.character1Id &&
      m.character2Id
  );

  activeMatches.forEach((m) => {
    const total = Math.floor(Math.random() * 350) + 150;
    const split = Math.random();
    m.votes1 += Math.floor(total * split);
    m.votes2 += Math.floor(total * (1 - split));

    const winnerId = resolveMatchupWinner(event, m, null);
    m.winnerId = winnerId;
    m.isCompleted = true;

    const loserId =
      winnerId === m.character1Id ? m.character2Id : m.character1Id;
    if (loserId) {
      const loser = event.characters.find((ch) => ch.id === loserId);
      if (loser) loser.isEliminated = true;
    }
  });

  const currentRoundMatches = event.matchups.filter(
    (m) => m.round === event.currentRound
  );
  if (
    currentRoundMatches.length > 0 &&
    currentRoundMatches.every((m) => m.isCompleted)
  ) {
    const maxRound = Math.max(...event.matchups.map((m) => m.round));
    if (event.currentRound >= maxRound) {
      const final = currentRoundMatches[0];
      event.winnerId = final?.winnerId || null;
      event.stage = "completed";
    } else {
      rebalanceNextRound(event);
    }
  }

  await saveEventsStore(c.env, eventsStore);
  return c.json(event);
});

app.post("/api/ai/matchup-commentary", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { char1, char2, roundName } = body;
  if (!char1 || !char2) {
    return c.json({ error: "Both character profiles are required" }, 400);
  }

  const result = await generateMatchupCommentary(c.env, {
    char1,
    char2,
    roundName,
  });
  return c.json(result);
});

app.get("/", (c) => {
  return c.text("Uma Countdown API is running!");
});

app.notFound((c) => {
  return c.text("Not Found", 404);
});
export default app;
