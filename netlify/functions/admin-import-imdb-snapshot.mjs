import { createClient } from "@supabase/supabase-js";
import { backfillMissingReleaseYearsForLists } from "./backfill-release-years.mjs";
import { isCloudflarePagesRuntime } from "./runtime-detect.mjs";
import { authenticateAdmin } from "./admin-auth.mjs";

function json(statusCode, payload) {
  return {
    statusCode,
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json; charset=utf-8" },
  };
}

function parseSnapshotBody(event) {
  let payload = {};
  try {
    payload = event.body ? JSON.parse(event.body) : {};
  } catch {
    throw new Error("Invalid JSON body");
  }
  return payload && typeof payload === "object" ? payload : {};
}

function normalizeImdbId(value) {
  const id = String(value || "").trim();
  return /^tt\d{7,9}$/.test(id) ? id : null;
}

function toInt(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : null;
}

/** Año de estreno válido; evita 0 por Number(null) y datos corruptos. */
function toReleaseYear(value) {
  const y = toInt(value);
  return y != null && y > 1800 && y < 2100 ? y : null;
}

function normalizeTmdbId(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function deriveReleaseYearFromTmdb(row, pick) {
  const current = toReleaseYear(row?.release_year);
  if (current != null) return current;
  const raw = row?.title_type === "series" ? pick?.first_air_date : pick?.release_date;
  const year = Number(String(raw || "").slice(0, 4));
  return Number.isFinite(year) && year > 1800 ? year : null;
}

function normalizeRows(rawRows, { fallbackTitleType, maxItems }) {
  const arr = Array.isArray(rawRows) ? rawRows : [];
  const normalized = arr
    .map((row, idx) => {
      const imdbId = normalizeImdbId(row?.imdb_id || row?.imdbId || row?.id);
      if (!imdbId) return null;
      const rank = toInt(row?.rank) || idx + 1;
      const name = String(row?.name || row?.title || row?.fullTitle || "").trim() || imdbId;
      const releaseYear = toInt(row?.release_year || row?.releaseYear || row?.year);
      const titleType = String(row?.title_type || row?.titleType || fallbackTitleType || "").trim().toLowerCase();
      return {
        imdb_id: imdbId,
        rank,
        name,
        release_year: releaseYear,
        title_type: titleType === "series" ? "series" : "movie",
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.rank - b.rank);

  const deduped = [];
  const seen = new Set();
  for (const row of normalized) {
    if (seen.has(row.imdb_id)) continue;
    seen.add(row.imdb_id);
    deduped.push(row);
    if (deduped.length >= maxItems) break;
  }
  return deduped.map((row, idx) => ({ ...row, rank: idx + 1 }));
}

function getRowsFromPayload(payload, listId) {
  if (listId === "imdb_top_250_movies") {
    const rows = payload.imdb_top_250_movies || payload.movies || payload.top250movies || payload.top_movies;
    return normalizeRows(rows, { fallbackTitleType: "movie", maxItems: 250 });
  }
  const rows =
    payload.imdb_top_250_series ||
    payload.imdb_top_100_series ||
    payload.series ||
    payload.top100series ||
    payload.top_tv ||
    payload.tv;
  return normalizeRows(rows, { fallbackTitleType: "series", maxItems: 250 });
}

async function enrichRowsWithTmdb(rows) {
  const tmdbApiKey = String(process.env.TMDB_API_KEY || "").trim();
  if (!tmdbApiKey || !Array.isArray(rows) || !rows.length) return rows;

  async function fetchTmdbBestMatch(row) {
    const type = row.title_type === "series" ? "tv" : "movie";
    const findUrl = `https://api.themoviedb.org/3/find/${encodeURIComponent(row.imdb_id)}?api_key=${encodeURIComponent(
      tmdbApiKey
    )}&external_source=imdb_id`;
    const searchParams = new URLSearchParams({
      api_key: tmdbApiKey,
      query: row.name || "",
    });
    if (row.release_year) {
      if (type === "movie") searchParams.set("year", String(row.release_year));
      else searchParams.set("first_air_date_year", String(row.release_year));
    }
    const searchUrl = `https://api.themoviedb.org/3/search/${type}?${searchParams.toString()}`;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const findRes = await fetch(findUrl);
        if (findRes.ok) {
          const data = await findRes.json().catch(() => ({}));
          const pick =
            row.title_type === "series"
              ? (Array.isArray(data.tv_results) ? data.tv_results[0] : null)
              : (Array.isArray(data.movie_results) ? data.movie_results[0] : null);
          if (pick) return pick;
        }
      } catch {
        // continue retry/search fallback
      }
      try {
        const searchRes = await fetch(searchUrl);
        if (searchRes.ok) {
          const data = await searchRes.json().catch(() => ({}));
          const first = Array.isArray(data.results) ? data.results[0] : null;
          if (first) return first;
        }
      } catch {
        // retry below
      }
      await new Promise((r) => setTimeout(r, 280 * (attempt + 1)));
    }
    return null;
  }

  const out = [];
  for (let i = 0; i < rows.length; i += 5) {
    const chunk = rows.slice(i, i + 5);
    const resolved = await Promise.all(
      chunk.map(async (row) => {
        try {
          const pick = await fetchTmdbBestMatch(row);
          if (!pick) return row;
          const derivedYear = deriveReleaseYearFromTmdb(row, pick);
          const fallbackYear = toReleaseYear(row.release_year);
          return {
            ...row,
            tmdb_id: pick.id ?? null,
            release_year: derivedYear ?? fallbackYear ?? null,
            poster_path: pick.poster_path || null,
            backdrop_path: pick.backdrop_path || null,
            vote_average: pick.vote_average ?? null,
            vote_count: pick.vote_count ?? null,
          };
        } catch {
          return row;
        }
      })
    );
    out.push(...resolved);
    await new Promise((r) => setTimeout(r, 130));
  }
  return out;
}

async function startSyncRun(db, listId) {
  const res = await db
    .from("sync_runs")
    .insert({ list_id: listId, source: "imdb_manual_snapshot", status: "ok", started_at: new Date().toISOString() })
    .select("id")
    .single();
  if (res.error) {
    if (String(res.error.message || "").includes("sync_runs")) return null;
    throw res.error;
  }
  return res.data.id;
}

async function finishSyncRun(db, id, payload) {
  if (!id) return;
  const updateRes = await db
    .from("sync_runs")
    .update({
      source: payload.source,
      status: payload.status,
      found_count: payload.foundCount,
      imported_count: payload.importedCount,
      error_message: payload.errorMessage ?? null,
      finished_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (updateRes.error && !String(updateRes.error.message || "").includes("sync_runs")) throw updateRes.error;
}

async function applyListFromRows(db, listId, rows) {
  const now = new Date().toISOString();
  /**
   * En Cloudflare (~500 TMDB calls + esperas) suele dar timeout. Listas grandes (≥200 filas) también en Netlify.
   * Opt-in: IMPORT_SNAPSHOT_ENRICH_TMDB=1. Opt-out total: IMPORT_SNAPSHOT_SKIP_TMDB=1.
   */
  const onEdge = isCloudflarePagesRuntime();
  const optInEnrich = String(process.env.IMPORT_SNAPSHOT_ENRICH_TMDB || "").trim() === "1";
  const optOutEnrich = String(process.env.IMPORT_SNAPSHOT_SKIP_TMDB || "").trim() === "1";
  const big = rows.length >= 200;
  const enrichedRows =
    optOutEnrich || ((onEdge || big) && !optInEnrich) ? rows : await enrichRowsWithTmdb(rows);
  const imdbIds = enrichedRows.map((r) => r.imdb_id);
  const existingRes = await db
    .from("titles")
    .select("id,imdb_id,release_year,tmdb_id,poster_path,backdrop_path,vote_average,vote_count")
    .in("imdb_id", imdbIds);
  if (existingRes.error) throw existingRes.error;
  const existingByImdb = new Map((existingRes.data || []).map((x) => [x.imdb_id, x]));

  const titleRows = enrichedRows.map((x) => {
    const existing = existingByImdb.get(x.imdb_id);
    const mergedYear = toReleaseYear(x.release_year) ?? toReleaseYear(existing?.release_year) ?? null;
    return {
      ...(existing?.id ? { id: existing.id } : {}),
      imdb_id: x.imdb_id,
      title_type: x.title_type,
      name: x.name,
      release_year: mergedYear,
      tmdb_id: normalizeTmdbId(x.tmdb_id) ?? normalizeTmdbId(existing?.tmdb_id),
      poster_path: x.poster_path ?? existing?.poster_path ?? null,
      backdrop_path: x.backdrop_path ?? existing?.backdrop_path ?? null,
      vote_average: x.vote_average ?? existing?.vote_average ?? null,
      vote_count: x.vote_count ?? existing?.vote_count ?? null,
      updated_at: now,
    };
  });
  const upsert = await db.from("titles").upsert(titleRows, { onConflict: "imdb_id" }).select("id,imdb_id");
  if (upsert.error) throw upsert.error;
  const byImdb = new Map((upsert.data || []).map((r) => [r.imdb_id, r.id]));

  const listRows = enrichedRows
    .map((row) => ({
      list_id: listId,
      title_id: byImdb.get(row.imdb_id),
      rank: row.rank,
      updated_at: now,
    }))
    .filter((x) => x.title_id);

  const del = await db.from("list_items").delete().eq("list_id", listId);
  if (del.error) throw del.error;
  const ins = await db.from("list_items").insert(listRows);
  if (ins.error) throw ins.error;

  return {
    syncedTitleIds: listRows.map((x) => x.title_id),
    newTitleIds: enrichedRows
      .filter((row) => !existingByImdb.get(row.imdb_id))
      .map((row) => byImdb.get(row.imdb_id))
      .filter(Boolean),
    imported: listRows.length,
  };
}

export async function handler(event) {
  if (event.httpMethod !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) return json(500, { ok: false, error: "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY" });

  const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const auth = await authenticateAdmin(event, db);
  if (!auth.ok) {
    return json(403, {
      ok: false,
      error: "Forbidden",
      reason: auth.reason,
      ...(auth.detail ? { detail: auth.detail } : {}),
    });
  }

  try {
    const payload = parseSnapshotBody(event);
    const moviesRows = getRowsFromPayload(payload, "imdb_top_250_movies");
    const seriesRows = getRowsFromPayload(payload, "imdb_top_100_series");
    if (moviesRows.length < 200) throw new Error(`Movies snapshot too short: ${moviesRows.length}`);
    if (seriesRows.length < 80) throw new Error(`Series snapshot too short: ${seriesRows.length}`);

    const summary = [];
    const syncedIds = new Set();
    const newIds = new Set();

    for (const [listId, rows] of [
      ["imdb_top_250_movies", moviesRows],
      ["imdb_top_100_series", seriesRows],
    ]) {
      const syncRunId = await startSyncRun(db, listId);
      try {
        const result = await applyListFromRows(db, listId, rows);
        for (const id of result.syncedTitleIds) syncedIds.add(id);
        for (const id of result.newTitleIds) newIds.add(id);
        await finishSyncRun(db, syncRunId, {
          status: "ok",
          source: "imdb_manual_snapshot",
          foundCount: rows.length,
          importedCount: result.imported,
        });
        summary.push({ listId, found: rows.length, imported: result.imported, source: "imdb_manual_snapshot" });
      } catch (error) {
        await finishSyncRun(db, syncRunId, {
          status: "error",
          source: "imdb_manual_snapshot",
          foundCount: rows.length,
          importedCount: 0,
          errorMessage: String(error?.message || error),
        });
        throw error;
      }
    }

    const tmdbApiKey = String(process.env.TMDB_API_KEY || "").trim();
    const onEdge = isCloudflarePagesRuntime();
    const skipYearBackfill = String(process.env.IMPORT_SNAPSHOT_SKIP_RELEASE_YEAR_BACKFILL || "").trim() === "1";
    const forceYearBackfill = String(process.env.IMPORT_SNAPSHOT_BACKFILL_RELEASE_YEARS || "").trim() === "1";
    /** En edge, solo con IMPORT_SNAPSHOT_BACKFILL_RELEASE_YEARS=1 (muchas llamadas TMDB → timeout). */
    const runYearBackfill =
      tmdbApiKey.length && !skipYearBackfill && (forceYearBackfill || !onEdge);
    const releaseYearBackfill = runYearBackfill
      ? await backfillMissingReleaseYearsForLists(db, ["imdb_top_250_movies", "imdb_top_100_series"], tmdbApiKey)
      : { titles_in_lists: 0, need_fix: 0, updated: 0, failed: 0 };

    return json(200, {
      ok: true,
      summary: {
        lists: summary,
        synced_title_ids: [...syncedIds],
        synced_titles: syncedIds.size,
        new_titles: newIds.size,
        release_year_backfill: releaseYearBackfill,
      },
    });
  } catch (error) {
    return json(500, { ok: false, error: String(error?.message || error) });
  }
}

