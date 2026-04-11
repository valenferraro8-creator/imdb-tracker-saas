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

function isPlaceholderName(name) {
  return /^IMDb\s+tt\d{7,9}$/i.test(String(name || "").trim());
}

function isValidReleaseYear(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1800 && n <= 2100;
}

function releaseYearKey(value) {
  if (!isValidReleaseYear(value)) return null;
  return Math.floor(Number(value));
}

async function getTargetTitles(db) {
  const listRes = await db
    .from("list_items")
    .select(
      "list_id,rank,title:titles(id,name,release_year,imdb_id,title_type,tmdb_id,poster_path,backdrop_path,vote_average,vote_count,overview,overview_i18n,trailer_key,watch_providers_ar)"
    )
    .in("list_id", ["imdb_top_250_movies", "imdb_top_100_series"]);
  if (listRes.error) throw listRes.error;

  const byId = new Map();
  for (const row of listRes.data || []) {
    const t = row?.title;
    if (!t?.id || !t?.imdb_id) continue;
    const yearMissingOrInvalid = !isValidReleaseYear(t.release_year);
    const incomplete =
      yearMissingOrInvalid ||
      isPlaceholderName(t.name) ||
      !String(t.poster_path || "").trim() ||
      !String(t.overview || "").trim() ||
      !normalizeTmdbId(t.tmdb_id);
    if (!incomplete) continue;
    byId.set(t.id, {
      ...t,
      list_id: row.list_id,
      rank: Number.isFinite(Number(row.rank)) ? Number(row.rank) : null,
    });
  }
  return [...byId.values()].sort((a, b) => Number(b.rank || 0) - Number(a.rank || 0));
}

async function resolveTmdbMatch(title, tmdbApiKey) {
  const type = title.title_type === "series" ? "tv" : "movie";
  const existingTmdbId = normalizeTmdbId(title.tmdb_id);

  if (existingTmdbId) {
    const details = await fetchTmdbDetails(type, existingTmdbId, tmdbApiKey);
    if (details?.id) return details;
  }

  if (String(title.imdb_id || "").startsWith("tt")) {
    const findUrl = `https://api.themoviedb.org/3/find/${encodeURIComponent(
      title.imdb_id
    )}?api_key=${encodeURIComponent(tmdbApiKey)}&external_source=imdb_id`;
    try {
      const findRes = await fetch(findUrl);
      if (findRes.ok) {
        const data = await findRes.json().catch(() => ({}));
        const pick =
          type === "tv"
            ? (Array.isArray(data.tv_results) ? data.tv_results[0] : null)
            : (Array.isArray(data.movie_results) ? data.movie_results[0] : null);
        if (pick?.id) {
          const details = await fetchTmdbDetails(type, pick.id, tmdbApiKey);
          if (details?.id) return details;
          return pick;
        }
      }
    } catch {
      // continue to search fallback
    }
  }

  const searchParams = new URLSearchParams({ api_key: tmdbApiKey, query: String(title.name || "") });
  if (title.release_year) {
    if (type === "movie") searchParams.set("year", String(title.release_year));
    else searchParams.set("first_air_date_year", String(title.release_year));
  }
  const searchUrl = `https://api.themoviedb.org/3/search/${type}?${searchParams.toString()}`;
  try {
    const searchRes = await fetch(searchUrl);
    if (searchRes.ok) {
      const searchData = await searchRes.json().catch(() => ({}));
      const first = Array.isArray(searchData.results) ? searchData.results[0] : null;
      if (first?.id) {
        const details = await fetchTmdbDetails(type, first.id, tmdbApiKey);
        if (details?.id) return details;
        return first;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

async function fetchTmdbDetails(type, tmdbId, tmdbApiKey) {
  for (const lang of ["es-AR", "en-US"]) {
    try {
      const detailsUrl = `https://api.themoviedb.org/3/${type}/${encodeURIComponent(
        String(tmdbId)
      )}?api_key=${encodeURIComponent(tmdbApiKey)}&language=${encodeURIComponent(lang)}`;
      const detailsRes = await fetch(detailsUrl);
      if (!detailsRes.ok) continue;
      const details = await detailsRes.json().catch(() => null);
      if (details?.id) return details;
    } catch {
      // continue trying
    }
  }
  return null;
}

async function enrichBlankTitles(db, titles) {
  const tmdbApiKey = String(process.env.TMDB_API_KEY || "").trim();
  if (!tmdbApiKey || !Array.isArray(titles) || !titles.length) {
    return { processed: 0, updated: 0, failed: 0 };
  }

  let updated = 0;
  let failed = 0;

  for (let i = 0; i < titles.length; i += 4) {
    const chunk = titles.slice(i, i + 4);
    const resolved = await Promise.all(
      chunk.map(async (title) => {
        const pick = await resolveTmdbMatch(title, tmdbApiKey);
        if (!pick) return { ok: false, title };
        const type = title.title_type === "series" ? "tv" : "movie";
        const rawName = normalizeText(type === "tv" ? pick.name : pick.title);
        const rawDate = type === "tv" ? pick.first_air_date : pick.release_date;
        const y = Number(String(rawDate || "").slice(0, 4));
        const derivedYear = Number.isFinite(y) && y > 1800 ? Math.floor(y) : null;
        const releaseYear =
          derivedYear ?? (isValidReleaseYear(title.release_year) ? Math.floor(Number(title.release_year)) : null);
        return {
          ok: true,
          title,
          patch: {
            name: rawName || title.name,
            release_year: releaseYear,
            tmdb_id: normalizeTmdbId(pick.id) ?? normalizeTmdbId(title.tmdb_id),
            poster_path: normalizeText(pick.poster_path) || normalizeText(title.poster_path),
            backdrop_path: normalizeText(pick.backdrop_path) || normalizeText(title.backdrop_path),
            vote_average: numberOrNull(pick.vote_average) ?? numberOrNull(title.vote_average),
            vote_count: titleNumber(pick.vote_count) ?? titleNumber(title.vote_count),
            overview: normalizeText(pick.overview) || normalizeText(title.overview),
          },
        };
      })
    );

    for (const row of resolved) {
      if (!row.ok) {
        failed += 1;
        continue;
      }
      const patch = row.patch;
      const before = row.title;
      const changed =
        String(patch.name || "") !== String(before.name || "") ||
        releaseYearKey(patch.release_year) !== releaseYearKey(before.release_year) ||
        normalizeTmdbId(patch.tmdb_id) !== normalizeTmdbId(before.tmdb_id) ||
        String(patch.poster_path || "") !== String(before.poster_path || "") ||
        String(patch.backdrop_path || "") !== String(before.backdrop_path || "") ||
        numberOrNull(patch.vote_average) !== numberOrNull(before.vote_average) ||
        titleNumber(patch.vote_count) !== titleNumber(before.vote_count) ||
        String(patch.overview || "") !== String(before.overview || "");
      if (!changed) continue;
      const up = await db.from("titles").update(patch).eq("id", before.id);
      if (up.error) failed += 1;
      else updated += 1;
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  return { processed: titles.length, updated, failed };
}

async function countStillIncomplete(db, ids) {
  if (!ids.length) return 0;
  const chunkSize = 100;
  let incomplete = 0;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const res = await db
      .from("titles")
      .select("id,name,tmdb_id,poster_path,overview,release_year")
      .in("id", chunk);
    if (res.error) continue;
    incomplete += (res.data || []).filter((t) =>
      isPlaceholderName(t.name) ||
      !isValidReleaseYear(t.release_year) ||
      !normalizeTmdbId(t.tmdb_id) ||
      !normalizeText(t.poster_path) ||
      !normalizeText(t.overview)
    ).length;
  }
  return incomplete;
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
    const ids = titles.map((t) => t.id);
    const tmdbApiKey = String(process.env.TMDB_API_KEY || "").trim();

    /** Primero: años desde detalle TMDB (rápido y estable). Si falla el metadata luego, los años ya quedaron. */
    let releaseYearBackfill = { titles_in_lists: 0, need_fix: 0, updated: 0, failed: 0 };
    try {
      releaseYearBackfill = tmdbApiKey.length
        ? await backfillMissingReleaseYearsForLists(db, ["imdb_top_250_movies", "imdb_top_100_series"], tmdbApiKey)
        : releaseYearBackfill;
    } catch (yearErr) {
      releaseYearBackfill = {
        titles_in_lists: 0,
        need_fix: 0,
        updated: 0,
        failed: 0,
        error: String(yearErr?.message || yearErr),
      };
    }

    let tmdbRepair = { processed: 0, updated: 0, failed: 0 };
    let summary = { scanned: 0, updated: 0, unchanged: 0, errors: 0, failures: [] };
    let stillIncomplete = 0;
    let metadataPhaseError = null;

    if (titles.length) {
      try {
        tmdbRepair = await enrichBlankTitles(db, titles);
      } catch (e) {
        metadataPhaseError = String(e?.message || e);
        tmdbRepair = { processed: titles.length, updated: 0, failed: titles.length, error: metadataPhaseError };
      }
      try {
        summary = await runMetadataBackfill({
          titleIds: ids,
          forceFullRefresh: true,
          batchSize: Number(process.env.METADATA_BATCH_SIZE_AFTER_SYNC || 20),
          concurrency: Number(process.env.METADATA_CONCURRENCY_AFTER_SYNC || 5),
        });
      } catch (e) {
        const msg = String(e?.message || e);
        metadataPhaseError = metadataPhaseError ? `${metadataPhaseError}; ${msg}` : msg;
        summary = {
          scanned: ids.length,
          updated: 0,
          unchanged: 0,
          errors: 1,
          failures: [{ phase: "metadata_backfill", error: msg }],
        };
      }
      try {
        stillIncomplete = await countStillIncomplete(db, ids);
      } catch {
        stillIncomplete = 0;
      }
    }

    return json(200, {
      ok: true,
      target_titles: titles.length,
      tmdb_repair: tmdbRepair,
      summary,
      still_incomplete: stillIncomplete,
      release_year_backfill: releaseYearBackfill,
      ...(metadataPhaseError ? { warning: metadataPhaseError } : {}),
    });
  } catch (error) {
    return json(500, { ok: false, error: String(error?.message || error) });
  }
}

function normalizeText(value) {
  const text = String(value || "").trim();
  return text || null;
}

function numberOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function titleNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : null;
}

function normalizeTmdbId(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}
