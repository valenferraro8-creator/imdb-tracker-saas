import { createClient } from "@supabase/supabase-js";
import { runMetadataBackfill } from "./backfill-title-metadata.mjs";
import { backfillMissingReleaseYearsForLists } from "./backfill-release-years.mjs";

function json(statusCode, payload) {
  return {
    statusCode,
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json; charset=utf-8" },
  };
}

function isAdminEmail(email) {
  const configured = String(process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  const allow = configured.length ? configured : ["valenferraro8@gmail.com"];
  return allow.includes(String(email || "").trim().toLowerCase());
}

async function authenticateAdmin(event, db) {
  const rawAuth = event.headers?.authorization || event.headers?.Authorization || "";
  const token = rawAuth.startsWith("Bearer ") ? rawAuth.slice(7).trim() : "";
  if (!token) return { ok: false, reason: "missing-token" };
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user?.email) return { ok: false, reason: "invalid-token" };
  if (!isAdminEmail(data.user.email)) return { ok: false, reason: "not-admin" };
  return { ok: true };
}

function isValidReleaseYear(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1800 && n <= 2100;
}

async function getTargetTitles(db) {
  const listRes = await db
    .from("list_items")
    .select(
      "list_id,title_id,title:titles(id,name,release_year,imdb_id,title_type,tmdb_id,poster_path,backdrop_path,vote_average,vote_count,overview,overview_i18n,trailer_key,watch_providers_ar)"
    )
    .in("list_id", ["imdb_top_250_movies", "imdb_top_100_series"]);
  if (listRes.error) throw listRes.error;
  const byId = new Map();
  for (const row of listRes.data || []) {
    const t = row.title;
    if (!t?.id || !t?.imdb_id) continue;
    const yearMissingOrInvalid = !isValidReleaseYear(t.release_year);
    const incomplete =
      yearMissingOrInvalid ||
      !String(t.poster_path || "").trim() ||
      !String(t.overview || "").trim() ||
      !t.tmdb_id ||
      !String(t.trailer_key || "").trim() ||
      !t.watch_providers_ar;
    if (incomplete) byId.set(t.id, t);
  }
  return [...byId.values()];
}

async function enrichPostersAndTmdb(db, titles) {
  const tmdbApiKey = String(process.env.TMDB_API_KEY || "").trim();
  if (!tmdbApiKey || !Array.isArray(titles) || !titles.length) {
    return { processed: 0, updated: 0, failed: 0 };
  }

  /** El find a veces devuelve resultados sin first_air_date/release_date; el detalle sí. */
  async function mergeTmdbDetailIfNeeded(type, pick) {
    if (!pick?.id) return pick;
    const hasDate = type === "tv" ? pick.first_air_date : pick.release_date;
    if (hasDate) return pick;
    try {
      const detailUrl = `https://api.themoviedb.org/3/${type}/${encodeURIComponent(String(pick.id))}?api_key=${encodeURIComponent(
        tmdbApiKey
      )}`;
      const detailRes = await fetch(detailUrl);
      if (!detailRes.ok) return pick;
      const detail = await detailRes.json().catch(() => null);
      if (!detail?.id) return pick;
      return { ...pick, ...detail };
    } catch {
      return pick;
    }
  }

  async function resolveTmdbMatch(title) {
    const type = title.title_type === "series" ? "tv" : "movie";
    const existingTmdbId = titleNumber(title.tmdb_id);
    if (existingTmdbId) {
      for (const lang of ["es-AR", "en-US"]) {
        try {
          const detailsUrl = `https://api.themoviedb.org/3/${type}/${encodeURIComponent(
            String(existingTmdbId)
          )}?api_key=${encodeURIComponent(tmdbApiKey)}&language=${encodeURIComponent(lang)}`;
          const detailsRes = await fetch(detailsUrl);
          if (!detailsRes.ok) continue;
          const details = await detailsRes.json().catch(() => null);
          if (details?.id) return await mergeTmdbDetailIfNeeded(type, details);
        } catch {
          // fallback to find/search below
        }
      }
    }
    const findUrl = `https://api.themoviedb.org/3/find/${encodeURIComponent(title.imdb_id)}?api_key=${encodeURIComponent(
      tmdbApiKey
    )}&external_source=imdb_id`;
    const searchParams = new URLSearchParams({ api_key: tmdbApiKey, query: String(title.name || "") });
    if (title.release_year) {
      if (type === "movie") searchParams.set("year", String(title.release_year));
      else searchParams.set("first_air_date_year", String(title.release_year));
    }
    const searchUrl = `https://api.themoviedb.org/3/search/${type}?${searchParams.toString()}`;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const findRes = await fetch(findUrl);
        if (findRes.ok) {
          const data = await findRes.json().catch(() => ({}));
          const pick =
            type === "tv"
              ? (Array.isArray(data.tv_results) ? data.tv_results[0] : null)
              : (Array.isArray(data.movie_results) ? data.movie_results[0] : null);
          if (pick) return await mergeTmdbDetailIfNeeded(type, pick);
        }
      } catch {
        // continue to search fallback
      }
      try {
        const searchRes = await fetch(searchUrl);
        if (searchRes.ok) {
          const data = await searchRes.json().catch(() => ({}));
          const first = Array.isArray(data.results) ? data.results[0] : null;
          if (first) return await mergeTmdbDetailIfNeeded(type, first);
        }
      } catch {
        // retry below
      }
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
    return null;
  }

  let updated = 0;
  let failed = 0;
  for (let i = 0; i < titles.length; i += 5) {
    const chunk = titles.slice(i, i + 5);
    const resolved = await Promise.all(
      chunk.map(async (title) => {
        const pick = await resolveTmdbMatch(title);
        if (!pick) return { title, ok: false };
        return {
          title,
          ok: true,
          patch: {
            tmdb_id: normalizeTmdbId(pick.id) ?? normalizeTmdbId(title.tmdb_id),
            release_year: deriveReleaseYear(title, pick),
            poster_path: pick.poster_path || title.poster_path || null,
            backdrop_path: pick.backdrop_path || title.backdrop_path || null,
            vote_average: pick.vote_average ?? title.vote_average ?? null,
            vote_count: pick.vote_count ?? title.vote_count ?? null,
            overview: String(pick.overview || title.overview || "").trim() || null,
          },
        };
      })
    );
    for (const row of resolved) {
      if (!row.ok) {
        failed += 1;
        continue;
      }
      const needsUpdate =
        row.patch.tmdb_id !== titleNumber(row.title.tmdb_id) ||
        releaseYearKey(row.patch.release_year) !== releaseYearKey(row.title.release_year) ||
        String(row.patch.poster_path || "") !== String(row.title.poster_path || "") ||
        String(row.patch.backdrop_path || "") !== String(row.title.backdrop_path || "") ||
        numberOrNull(row.patch.vote_average) !== numberOrNull(row.title.vote_average) ||
        titleNumber(row.patch.vote_count) !== titleNumber(row.title.vote_count) ||
        String(row.patch.overview || "") !== String(row.title.overview || "");
      if (!needsUpdate) continue;
      const up = await db.from("titles").update(row.patch).eq("id", row.title.id);
      if (up.error) {
        failed += 1;
      } else {
        updated += 1;
      }
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  return { processed: titles.length, updated, failed };
}

export async function handler(event) {
  if (event.httpMethod !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) return json(500, { ok: false, error: "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY" });
  const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const auth = await authenticateAdmin(event, db);
  if (!auth.ok) return json(403, { ok: false, error: "Forbidden", reason: auth.reason });

  try {
    const titles = await getTargetTitles(db);
    let tmdbRepair = { processed: 0, updated: 0, failed: 0 };
    let summary = { scanned: 0, updated: 0, unchanged: 0, errors: 0, failures: [] };
    let repairedTitles = 0;
    if (titles.length) {
      tmdbRepair = await enrichPostersAndTmdb(db, titles);
      const ids = titles.map((t) => t.id);
      repairedTitles = ids.length;
      summary = await runMetadataBackfill({
        titleIds: ids,
        forceFullRefresh: true,
        batchSize: Number(process.env.METADATA_BATCH_SIZE_AFTER_SYNC || 20),
        concurrency: Number(process.env.METADATA_CONCURRENCY_AFTER_SYNC || 5),
      });
    }
    const tmdbApiKey = String(process.env.TMDB_API_KEY || "").trim();
    const releaseYearBackfill = tmdbApiKey.length
      ? await backfillMissingReleaseYearsForLists(db, ["imdb_top_250_movies", "imdb_top_100_series"], tmdbApiKey)
      : { titles_in_lists: 0, need_fix: 0, updated: 0, failed: 0 };
    return json(200, {
      ok: true,
      repaired_titles: repairedTitles,
      tmdb_repair: tmdbRepair,
      summary,
      release_year_backfill: releaseYearBackfill,
    });
  } catch (error) {
    return json(500, { ok: false, error: String(error?.message || error) });
  }
}

function numberOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function titleNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : null;
}

function normalizeTmdbId(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function releaseYearKey(value) {
  if (!isValidReleaseYear(value)) return null;
  return Math.floor(Number(value));
}

function deriveReleaseYear(title, pick) {
  if (isValidReleaseYear(title?.release_year)) {
    return Math.floor(Number(title.release_year));
  }
  const raw = title?.title_type === "series" ? pick?.first_air_date : pick?.release_date;
  const year = Number(String(raw || "").slice(0, 4));
  return Number.isFinite(year) && year > 1800 ? Math.floor(year) : null;
}

