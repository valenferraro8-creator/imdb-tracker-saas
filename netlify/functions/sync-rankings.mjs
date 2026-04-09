import { schedule } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import * as cheerio from "cheerio";
import { fileURLToPath } from "node:url";
import { runMetadataBackfill } from "./backfill-title-metadata.mjs";

const LISTS = [
  {
    id: "imdb_top_250_movies",
    url: "https://www.imdb.com/chart/top/",
    titleType: "movie",
    limit: 250,
  },
  {
    id: "imdb_top_100_series",
    url: "https://www.imdb.com/chart/toptv/",
    titleType: "series",
    limit: 100,
  },
];

const TMDB_FIND_BASE = "https://api.themoviedb.org/3/find";

export const handler = schedule("0 5 * * *", async () => {
  try {
    const summary = await runSync();
    return response(200, { ok: true, summary });
  } catch (error) {
    return response(500, { ok: false, error: String(error?.message || error) });
  }
});

function response(statusCode, payload) {
  return {
    statusCode,
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json; charset=utf-8" },
  };
}

async function fetchImdbList(url, limit) {
  const res = await fetch(url, {
    headers: {
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36",
      accept: "text/html",
      "accept-language": "en-US,en;q=0.9",
      "cache-control": "no-cache",
    },
  });
  if (!res.ok) throw new Error(`IMDb request failed (${res.status}) for ${url}`);
  const html = await res.text();
  const $ = cheerio.load(html);
  const fromJsonLd = parseFromJsonLd($, limit);
  if (fromJsonLd.length) return fromJsonLd;

  const fromNextData = parseFromNextData($, limit);
  if (fromNextData.length) return fromNextData;

  const fromRegex = parseFromLinkRegex(html, limit);
  if (fromRegex.length) return fromRegex;

  throw new Error(`Could not parse IMDb list at ${url}. HTML length=${html.length}`);
}

function extractImdbId(url) {
  const m = url.match(/tt\d{7,9}/);
  return m ? m[0] : null;
}

function cleanTitle(name) {
  return String(name).replace(/\s+\(\d{4}\)\s*$/, "").trim();
}

function extractYear(name) {
  const m = String(name).match(/\((\d{4})\)\s*$/);
  return m ? Number(m[1]) : null;
}

function parseFromJsonLd($, limit) {
  const scripts = $('script[type="application/ld+json"]')
    .map((_, el) => $(el).html())
    .get()
    .filter(Boolean);

  for (const raw of scripts) {
    try {
      const parsed = JSON.parse(raw);
      const entries = Array.isArray(parsed?.itemListElement) ? parsed.itemListElement : null;
      if (!entries) continue;
      const list = entries
        .map((entry, idx) => {
          const item = entry?.item || {};
          const rank = Number(entry?.position || idx + 1);
          const imdbId = extractImdbId(item?.url || "");
          const year = extractYear(item?.name || "");
          const name = cleanTitle(item?.name || "");
          if (!imdbId || !name) return null;
          return { rank, imdb_id: imdbId, name, release_year: year };
        })
        .filter(Boolean)
        .sort((a, b) => a.rank - b.rank)
        .slice(0, limit);
      if (list.length) return list;
    } catch {
      // keep trying next script
    }
  }
  return [];
}

function parseFromNextData($, limit) {
  const raw = $("#__NEXT_DATA__").html();
  if (!raw) return [];

  try {
    const parsed = JSON.parse(raw);
    const out = [];
    const seen = new Set();

    walkJson(parsed, (node) => {
      if (!node || typeof node !== "object") return;

      const imdbId = extractImdbId(node.id || node.imdbId || node.const || node.href || "");
      if (!imdbId || seen.has(imdbId)) return;

      const titleText =
        node?.titleText?.text ||
        node?.title?.titleText?.text ||
        node?.name ||
        node?.title ||
        null;
      const releaseYear =
        node?.releaseYear?.year ??
        node?.title?.releaseYear?.year ??
        node?.year ??
        null;

      if (!titleText) return;
      seen.add(imdbId);
      out.push({
        rank: out.length + 1,
        imdb_id: imdbId,
        name: cleanTitle(String(titleText)),
        release_year: Number(releaseYear) || null,
      });
    });

    return out.slice(0, limit);
  } catch {
    return [];
  }
}

function parseFromLinkRegex(html, limit) {
  const matches = [...html.matchAll(/\/title\/(tt\d{7,9})\//g)];
  const seen = new Set();
  const out = [];
  for (const m of matches) {
    const imdbId = m[1];
    if (seen.has(imdbId)) continue;
    seen.add(imdbId);
    out.push({
      rank: out.length + 1,
      imdb_id: imdbId,
      name: `IMDb ${imdbId}`,
      release_year: null,
    });
    if (out.length >= limit) break;
  }
  return out;
}

function walkJson(node, visit) {
  if (Array.isArray(node)) {
    for (const item of node) walkJson(item, visit);
    return;
  }
  if (!node || typeof node !== "object") return;
  visit(node);
  for (const value of Object.values(node)) walkJson(value, visit);
}

async function enrichWithTmdb(items, tmdbApiKey, mediaType, genreMaps) {
  const out = [];
  for (let i = 0; i < items.length; i += 10) {
    const chunk = items.slice(i, i + 10);
    const resolved = await Promise.all(chunk.map((item) => fetchTmdbData(item, tmdbApiKey, mediaType, genreMaps)));
    out.push(...resolved);
  }
  return out;
}

async function fetchTmdbData(item, tmdbApiKey, mediaType, genreMaps) {
  try {
    const url = `${TMDB_FIND_BASE}/${item.imdb_id}?api_key=${tmdbApiKey}&external_source=imdb_id`;
    const res = await fetch(url);
    if (!res.ok) return { ...item, tmdb_id: null, poster_path: null };
    const data = await res.json();
    const key = mediaType === "movie" ? "movie_results" : "tv_results";
    const first = data?.[key]?.[0];
    return {
      ...item,
      name: first?.title || first?.name || item.name,
      release_year: getTmdbYear(first, mediaType) ?? item.release_year ?? null,
      tmdb_id: first?.id ?? null,
      poster_path: first?.poster_path ?? null,
      vote_average: first?.vote_average ?? null,
      vote_count: first?.vote_count ?? null,
      overview: first?.overview ?? null,
      genres: mapGenreIdsToNames(first?.genre_ids || [], mediaType, genreMaps),
      runtime_minutes: null,
      backdrop_path: first?.backdrop_path ?? null,
    };
  } catch {
    return { ...item, tmdb_id: null, poster_path: null };
  }
}

function getTmdbYear(first, mediaType) {
  if (!first) return null;
  const dateValue = mediaType === "movie" ? first.release_date : first.first_air_date;
  if (!dateValue || typeof dateValue !== "string") return null;
  const year = Number(dateValue.slice(0, 4));
  return Number.isFinite(year) ? year : null;
}

async function upsertCatalogAndList(db, listId, titleType, items) {
  const dedupedItems = [];
  const seenImdb = new Set();
  for (const item of items) {
    if (!item?.imdb_id || seenImdb.has(item.imdb_id)) continue;
    seenImdb.add(item.imdb_id);
    dedupedItems.push(item);
  }

  const now = new Date().toISOString();
  const titleRows = dedupedItems.map((x) => ({
    imdb_id: x.imdb_id,
    title_type: titleType,
    name: x.name,
    release_year: x.release_year,
    tmdb_id: x.tmdb_id,
    poster_path: x.poster_path,
    vote_average: x.vote_average ?? null,
    vote_count: x.vote_count ?? null,
    overview: x.overview ?? null,
    genres: x.genres ?? null,
    runtime_minutes: x.runtime_minutes ?? null,
    backdrop_path: x.backdrop_path ?? null,
    updated_at: now,
  }));

  let upsertTitles = await db.from("titles").upsert(titleRows, { onConflict: "imdb_id" }).select("id,imdb_id");
  if (upsertTitles.error && isMissingColumnError(upsertTitles.error.message)) {
    const fallbackRows = dedupedItems.map((x) => ({
      imdb_id: x.imdb_id,
      title_type: titleType,
      name: x.name,
      release_year: x.release_year,
      tmdb_id: x.tmdb_id,
      poster_path: x.poster_path,
      updated_at: now,
    }));
    upsertTitles = await db.from("titles").upsert(fallbackRows, { onConflict: "imdb_id" }).select("id,imdb_id");
  }
  if (upsertTitles.error) throw upsertTitles.error;

  const byImdb = new Map((upsertTitles.data || []).map((r) => [r.imdb_id, r.id]));
  const listRows = dedupedItems
    .map((x) => ({
      list_id: listId,
      title_id: byImdb.get(x.imdb_id),
      rank: x.rank,
      updated_at: now,
    }))
    .filter((x) => x.title_id);

  const del = await db.from("list_items").delete().eq("list_id", listId);
  if (del.error) throw del.error;

  const ins = await db.from("list_items").insert(listRows);
  if (ins.error) throw ins.error;
}

function isMissingColumnError(message) {
  const m = String(message || "");
  return m.includes("column") && m.includes("schema cache");
}

export async function runSync() {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const tmdbApiKey = process.env.TMDB_API_KEY;

  if (!supabaseUrl || !serviceRoleKey || !tmdbApiKey) {
    throw new Error("Missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY or TMDB_API_KEY.");
  }

  const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const genreMaps = await loadGenreMaps(tmdbApiKey);
  const summary = [];

  for (const list of LISTS) {
    const syncRunId = await startSyncRun(db, list.id);
    const startedAt = Date.now();
    let parsed = [];
    let source = "imdb_chart";
    try {
      parsed = await fetchImdbList(list.url, list.limit);
    } catch (error) {
      source = "tmdb_top_rated_fallback";
      parsed = await fetchTmdbTopList(tmdbApiKey, list.titleType, list.limit);
      if (!parsed.length) throw error;
    }

    try {
      const needsEnrichment = !parsed.some((x) => x.tmdb_id);
      const enriched = needsEnrichment
        ? await enrichWithTmdb(parsed, tmdbApiKey, list.titleType, genreMaps)
        : mapTmdbListWithGenres(parsed, list.titleType, genreMaps);
      await upsertCatalogAndList(db, list.id, list.titleType, enriched);

      await finishSyncRun(db, syncRunId, {
        status: "ok",
        source,
        foundCount: parsed.length,
        importedCount: enriched.length,
      });
      summary.push({
        listId: list.id,
        found: parsed.length,
        imported: enriched.length,
        source,
        duration_ms: Date.now() - startedAt,
      });
    } catch (error) {
      await finishSyncRun(db, syncRunId, {
        status: "error",
        source,
        foundCount: parsed.length,
        importedCount: 0,
        errorMessage: String(error?.message || error),
      });
      throw error;
    }
  }

  if (process.env.METADATA_BACKFILL_AFTER_SYNC !== "0") {
    const metadataSummary = await runMetadataBackfill({
      maxItems: Number(process.env.METADATA_MAX_ITEMS_AFTER_SYNC || 200),
      batchSize: Number(process.env.METADATA_BATCH_SIZE_AFTER_SYNC || 20),
      concurrency: Number(process.env.METADATA_CONCURRENCY_AFTER_SYNC || 5),
    });
    summary.push({ metadata_backfill: metadataSummary });
  }

  return summary;
}

async function fetchTmdbTopList(tmdbApiKey, mediaType, limit) {
  const tmdbType = mediaType === "series" ? "tv" : "movie";
  const results = [];
  let page = 1;

  while (results.length < limit) {
    const pageRes = await fetch(
      `https://api.themoviedb.org/3/${tmdbType}/top_rated?api_key=${tmdbApiKey}&page=${page}`
    );
    if (!pageRes.ok) break;
    const pageData = await pageRes.json();
    const list = pageData?.results || [];
    if (!list.length) break;
    results.push(...list);
    if (page >= (pageData?.total_pages || 1)) break;
    page += 1;
  }

  const top = results.slice(0, limit);
  const withExternalIds = [];
  for (let i = 0; i < top.length; i += 8) {
    const batch = top.slice(i, i + 8);
    const resolved = await Promise.all(batch.map((item) => fetchTmdbExternalId(tmdbApiKey, tmdbType, item)));
    withExternalIds.push(...resolved);
  }

  return withExternalIds.map((item, idx) => ({
    rank: idx + 1,
    imdb_id: item.imdb_id || `tmdb_${tmdbType}_${item.tmdb_id}`,
    name: item.name,
    release_year: item.release_year ?? null,
    tmdb_id: item.tmdb_id,
    poster_path: item.poster_path ?? null,
    vote_average: item.vote_average ?? null,
    vote_count: item.vote_count ?? null,
    overview: item.overview ?? null,
    genre_ids: item.genre_ids ?? [],
    runtime_minutes: item.runtime_minutes ?? null,
    backdrop_path: item.backdrop_path ?? null,
  }));
}

async function fetchTmdbExternalId(tmdbApiKey, tmdbType, item) {
  const detailsRes = await fetch(
    `https://api.themoviedb.org/3/${tmdbType}/${item.id}?api_key=${tmdbApiKey}`
  );
  const detailsData = detailsRes.ok ? await detailsRes.json() : {};

  const externalRes = await fetch(
    `https://api.themoviedb.org/3/${tmdbType}/${item.id}/external_ids?api_key=${tmdbApiKey}`
  );
  const externalData = externalRes.ok ? await externalRes.json() : {};
  const rawDate = tmdbType === "movie" ? item.release_date : item.first_air_date;
  return {
    imdb_id: externalData?.imdb_id || null,
    tmdb_id: item.id,
    name: item.title || item.name || `TMDB ${item.id}`,
    release_year: rawDate ? Number(String(rawDate).slice(0, 4)) || null : null,
    poster_path: item.poster_path || null,
    vote_average: item.vote_average ?? null,
    vote_count: item.vote_count ?? null,
    overview: item.overview ?? detailsData?.overview ?? null,
    genre_ids: item.genre_ids ?? detailsData?.genres?.map((g) => g.id) ?? [],
    runtime_minutes: detailsData?.runtime ?? detailsData?.episode_run_time?.[0] ?? null,
    backdrop_path: item.backdrop_path ?? detailsData?.backdrop_path ?? null,
  };
}

async function loadGenreMaps(tmdbApiKey) {
  const [movieRes, tvRes] = await Promise.all([
    fetch(`https://api.themoviedb.org/3/genre/movie/list?api_key=${tmdbApiKey}`),
    fetch(`https://api.themoviedb.org/3/genre/tv/list?api_key=${tmdbApiKey}`),
  ]);
  const movieJson = movieRes.ok ? await movieRes.json() : { genres: [] };
  const tvJson = tvRes.ok ? await tvRes.json() : { genres: [] };

  return {
    movie: new Map((movieJson.genres || []).map((g) => [g.id, g.name])),
    series: new Map((tvJson.genres || []).map((g) => [g.id, g.name])),
  };
}

function mapGenreIdsToNames(genreIds, titleType, genreMaps) {
  const map = titleType === "movie" ? genreMaps.movie : genreMaps.series;
  const names = (genreIds || []).map((id) => map.get(id)).filter(Boolean);
  return names.length ? names : null;
}

function mapTmdbListWithGenres(items, titleType, genreMaps) {
  return items.map((item) => ({
    ...item,
    genres: mapGenreIdsToNames(item.genre_ids || [], titleType, genreMaps),
  }));
}

async function startSyncRun(db, listId) {
  const res = await db
    .from("sync_runs")
    .insert({ list_id: listId, source: "pending", status: "ok", started_at: new Date().toISOString() })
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
  if (updateRes.error && !String(updateRes.error.message || "").includes("sync_runs")) {
    throw updateRes.error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runSync()
    .then((summary) => {
      // eslint-disable-next-line no-console
      console.log(JSON.stringify({ ok: true, summary }, null, 2));
    })
    .catch((error) => {
      // eslint-disable-next-line no-console
      console.error(JSON.stringify({ ok: false, error: String(error?.message || error) }, null, 2));
      process.exitCode = 1;
    });
}
