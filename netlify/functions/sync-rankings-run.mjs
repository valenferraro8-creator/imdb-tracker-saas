/**
 * Sincroniza el **orden** del chart IMDb (Top 250 cine / Top TV).
 *
 * - **Cloudflare sin pagar:** `IMDB_CHARTS_PROVIDER=bundled` usa `data/imdb-chart-snapshot.mjs` (export default, embebido
 *   en el bundle). Actualizá con `npm run snapshot:refresh` (escribe .json + .mjs) cuando quieras datos nuevos.
 * - `OMDB_API_KEY` no provee listas; solo metadatos por título.
 * - Otros: scrape HTML, `IMDB_CHARTS_API_KEY` (tv-api), o `ALLOW_TMDB_CHART_ORDER=1` + TMDB (orden TMDB).
 */
import { createClient } from "@supabase/supabase-js";
import chartSnapshot from "./data/imdb-chart-snapshot.mjs";
import { runMetadataBackfill } from "./backfill-title-metadata.mjs";
import { isCloudflarePagesRuntime } from "./runtime-detect.mjs";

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
    limit: 250,
  },
];

const TMDB_FIND_BASE = "https://api.themoviedb.org/3/find";
const IMDB_CHARTS_PROVIDER = String(process.env.IMDB_CHARTS_PROVIDER || "html").trim().toLowerCase();
const IMDB_CHARTS_BASE_URL = String(process.env.IMDB_CHARTS_BASE_URL || "https://tv-api.com/en/API").trim();
const IMDB_CHARTS_API_KEY = String(process.env.IMDB_CHARTS_API_KEY || "").trim();
const IMDB_ALLOW_REGEX_FALLBACK = String(process.env.IMDB_ALLOW_REGEX_FALLBACK || "").trim() === "1";
/** Si es 1, no intentar tv-api/imdb-api antes del HTML (útil solo para depurar). */
const IMDB_CHARTS_FORCE_HTML = String(process.env.IMDB_CHARTS_FORCE_HTML || "").trim() === "1";
/** Si es 1, no usar el snapshot embebido (ni como prioridad en CF ni en recovery). */
const IMDB_SKIP_BUNDLED_SNAPSHOT = String(process.env.IMDB_SKIP_BUNDLED_SNAPSHOT || "").trim() === "1";

const SNAPSHOT_LIST_KEYS = {
  imdb_top_250_movies: "imdb_top_250_movies",
  imdb_top_100_series: "imdb_top_100_series",
};

/** Snapshot versionado en repo; orden alineado al chart IMDb al momento del refresh. */
function loadBundledChartList(list) {
  const key = SNAPSHOT_LIST_KEYS[list.id];
  if (!key) throw new Error(`No bundled snapshot mapping for list ${list.id}`);
  const raw = chartSnapshot[key];
  if (!Array.isArray(raw) || !raw.length) throw new Error(`Bundled snapshot missing or empty: ${key}`);
  const limit = Math.min(list.limit, raw.length);
  const out = [];
  for (let i = 0; i < limit; i++) {
    const row = raw[i];
    const imdbId = String(row?.imdb_id || "").trim();
    if (!/^tt\d{7,9}$/.test(imdbId)) continue;
    out.push({
      rank: Number.isFinite(Number(row?.rank)) ? Math.floor(Number(row.rank)) : out.length + 1,
      imdb_id: imdbId,
      name: cleanTitle(String(row?.name || "")),
      release_year:
        row?.release_year != null && Number.isFinite(Number(row.release_year))
          ? Math.floor(Number(row.release_year))
          : null,
    });
  }
  if (!out.length) throw new Error(`Bundled snapshot produced no valid rows for ${key}`);
  return out.map((row, idx) => ({ ...row, rank: idx + 1 }));
}

/** Import dinámico: cheerio + parse5 pesan y pueden fallar al evaluar el bundle en Workers. */
async function cheerioLoad(html) {
  const mod = await import("cheerio");
  const load = mod?.default?.load ?? mod?.load;
  if (typeof load !== "function") throw new Error("cheerio load() unavailable");
  return load(html);
}

async function fetchImdbList(url, limit, options = {}) {
  const strict = Boolean(options.strict);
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
  const $ = await cheerioLoad(html);
  const fromJsonLd = parseFromJsonLd($, limit);
  if (fromJsonLd.length) return fromJsonLd;

  const fromNextData = parseFromNextData($, limit);
  if (fromNextData.length) return fromNextData;

  // Regex scraping can pick unrelated IMDb ids from page chrome/links.
  // Keep it opt-in only, otherwise fail and let TMDB fallback run.
  if (!strict && IMDB_ALLOW_REGEX_FALLBACK) {
    const fromRegex = parseFromLinkRegex(html, limit);
    if (fromRegex.length) return fromRegex;
  }

  throw new Error(`Could not parse IMDb list at ${url}. HTML length=${html.length}`);
}

/** HTML scrape: JSON-LD, __NEXT_DATA__, then link order (approx. chart order on IMDb pages). */
async function fetchImdbHtmlFullRecovery(url, limit) {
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
  const $ = await cheerioLoad(html);
  const fromJsonLd = parseFromJsonLd($, limit);
  if (fromJsonLd.length) return fromJsonLd;
  const fromNextData = parseFromNextData($, limit);
  if (fromNextData.length) return fromNextData;
  const fromRegex = parseFromLinkRegex(html, limit);
  if (fromRegex.length) return fromRegex;
  throw new Error(`Could not parse IMDb list at ${url} (recovery). HTML length=${html.length}`);
}

/**
 * @returns {Promise<{ list: any[], source: string }>}
 */
async function fetchImdbListFromProvider(list, options = {}) {
  if (IMDB_CHARTS_PROVIDER === "bundled") {
    const rows = loadBundledChartList(list);
    return { list: rows, source: "imdb_bundled_snapshot" };
  }
  if (IMDB_CHARTS_PROVIDER === "imdb_api_com") {
    const rows = await fetchImdbListFromImdbApiCom(list, options);
    return { list: rows, source: "imdb_api_provider" };
  }
  /**
   * Desde IPs de hosting (p. ej. Cloudflare Workers) el HTML de imdb.com suele fallar o no traer JSON-LD.
   * Si hay IMDB_CHARTS_API_KEY (tv-api), intentar primero la API (mismo orden que el chart IMDb).
   */
  if (IMDB_CHARTS_API_KEY && !IMDB_CHARTS_FORCE_HTML) {
    try {
      const rows = await fetchImdbListFromImdbApiCom(list, options);
      return { list: rows, source: "imdb_api_provider" };
    } catch {
      // continuar
    }
  }
  /**
   * Cloudflare Pages: el scrape a imdb.com casi siempre falla; usar snapshot embebido antes del HTML.
   * (CF_PAGES no siempre llega a process.env; `[[path]].js` define PAGES_RUNTIME_PROVIDER.)
   */
  if (isCloudflarePagesRuntime() && !IMDB_SKIP_BUNDLED_SNAPSHOT) {
    try {
      const rows = loadBundledChartList(list);
      return { list: rows, source: "imdb_bundled_snapshot" };
    } catch {
      // continuar con HTML
    }
  }
  const rows = await fetchImdbList(list.url, list.limit, options);
  return { list: rows, source: "imdb_chart" };
}

async function fetchImdbListFromImdbApiCom(list, options = {}) {
  const strict = Boolean(options.strict);
  if (!IMDB_CHARTS_API_KEY) {
    throw new Error("IMDB_CHARTS_API_KEY is required for IMDB_CHARTS_PROVIDER=imdb_api_com");
  }
  const endpoint = list.titleType === "series" ? "Top250TVs" : "Top250Movies";
  const url = `${IMDB_CHARTS_BASE_URL}/${endpoint}/${encodeURIComponent(IMDB_CHARTS_API_KEY)}`;
  const res = await fetch(url, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`IMDb provider request failed (${res.status}) for ${endpoint}`);
  const payload = await res.json().catch(() => ({}));
  const errorMessage = String(payload?.errorMessage || "").trim();
  if (errorMessage) throw new Error(`IMDb provider error: ${errorMessage}`);

  const rows = Array.isArray(payload?.items) ? payload.items : [];
  const out = rows
    .map((row, idx) => {
      const imdbId = String(row?.id || row?.imDbId || row?.imdb_id || "").trim();
      const rank = Number(row?.rank || idx + 1);
      const title = String(row?.title || row?.name || row?.fullTitle || "").trim();
      const year = Number(row?.year || row?.releaseYear || 0) || null;
      if (!/^tt\d{7,9}$/.test(imdbId) || !title) return null;
      return { rank: Number.isFinite(rank) ? rank : idx + 1, imdb_id: imdbId, name: cleanTitle(title), release_year: year };
    })
    .filter(Boolean)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, list.limit);

  if (strict && !out.length) {
    throw new Error(`IMDb provider returned no valid items for ${list.id}`);
  }
  return out;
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
  const imdbIds = dedupedItems.map((x) => x.imdb_id).filter(Boolean);
  const existingRes = imdbIds.length
    ? await db
        .from("titles")
        .select("id,imdb_id,name,release_year,tmdb_id,poster_path,vote_average,vote_count,overview,genres,runtime_minutes,backdrop_path")
        .in("imdb_id", imdbIds)
    : { data: [], error: null };
  if (existingRes.error) throw existingRes.error;
  const existingByImdb = new Map((existingRes.data || []).map((r) => [r.imdb_id, r]));

  const titleRows = dedupedItems.map((x) => {
    const existing = existingByImdb.get(x.imdb_id) || {};
    return {
      imdb_id: x.imdb_id,
      title_type: titleType,
      name: x.name || existing.name || `IMDb ${x.imdb_id}`,
      release_year: x.release_year ?? existing.release_year ?? null,
      tmdb_id: normalizeTmdbId(x.tmdb_id) ?? normalizeTmdbId(existing.tmdb_id),
      poster_path: x.poster_path || existing.poster_path || null,
      vote_average: x.vote_average ?? existing.vote_average ?? null,
      vote_count: x.vote_count ?? existing.vote_count ?? null,
      overview: x.overview ?? existing.overview ?? null,
      genres: x.genres ?? existing.genres ?? null,
      runtime_minutes: x.runtime_minutes ?? existing.runtime_minutes ?? null,
      backdrop_path: x.backdrop_path ?? existing.backdrop_path ?? null,
      updated_at: now,
    };
  });

  let upsertTitles = await db.from("titles").upsert(titleRows, { onConflict: "imdb_id" }).select("id,imdb_id");
  if (upsertTitles.error && isMissingColumnError(upsertTitles.error.message)) {
    const fallbackRows = dedupedItems.map((x) => ({
      imdb_id: x.imdb_id,
      title_type: titleType,
      name: x.name || existingByImdb.get(x.imdb_id)?.name || `IMDb ${x.imdb_id}`,
      release_year: x.release_year ?? existingByImdb.get(x.imdb_id)?.release_year ?? null,
      tmdb_id: normalizeTmdbId(x.tmdb_id) ?? normalizeTmdbId(existingByImdb.get(x.imdb_id)?.tmdb_id),
      poster_path: x.poster_path || existingByImdb.get(x.imdb_id)?.poster_path || null,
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

  const allTitleIds = listRows.map((x) => x.title_id).filter(Boolean);
  const newTitleIds = dedupedItems
    .filter((x) => !existingByImdb.get(x.imdb_id)?.id)
    .map((x) => byImdb.get(x.imdb_id))
    .filter(Boolean);
  return { allTitleIds, newTitleIds };
}

function isMissingColumnError(message) {
  const m = String(message || "");
  return m.includes("column") && m.includes("schema cache");
}

export async function runSync(options = {}) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const tmdbApiKey = String(process.env.TMDB_API_KEY || "").trim();
  const skipMetadataBackfill = options.skipMetadataBackfill === true;
  /** Last resort only: TMDB top_rated order ≠ IMDb chart order. Opt-in via ALLOW_TMDB_CHART_ORDER=1 */
  const allowTmdbChartOrderFallback =
    options.allowTmdbChartOrderFallback === true ||
    String(process.env.ALLOW_TMDB_CHART_ORDER || "").trim() === "1";
  const strictImdb = options.strictImdb === true;
  const strictMinRatio = Number(options.strictMinRatio || 0.9);
  const recoveryMinRatio = Number(options.recoveryMinRatio ?? process.env.IMDB_SYNC_RECOVERY_MIN_RATIO ?? 0.72);
  const metadataMaxItems = Number(options.metadataMaxItems ?? (process.env.METADATA_MAX_ITEMS_AFTER_SYNC || 200));
  const metadataBatchSize = Number(options.metadataBatchSize ?? (process.env.METADATA_BATCH_SIZE_AFTER_SYNC || 20));
  const metadataConcurrency = Number(options.metadataConcurrency ?? (process.env.METADATA_CONCURRENCY_AFTER_SYNC || 5));
  const collectSyncedIds = Boolean(options.collectSyncedIds);

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
  }

  const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  let genreMaps = { movie: new Map(), series: new Map() };
  if (tmdbApiKey) {
    genreMaps = await loadGenreMaps(tmdbApiKey);
  }
  const summary = [];
  const syncedTitleIds = new Set();
  const newTitleIds = new Set();

  for (const list of LISTS) {
    const syncRunId = await startSyncRun(db, list.id);
    const startedAt = Date.now();
    let parsed = [];
    let source = "imdb_chart";
    try {
      const fetched = await fetchImdbListFromProvider(list, { strict: strictImdb });
      parsed = fetched.list;
      source = fetched.source;
      assertImdbListQuality(parsed, list, { strictMinRatio });
      if (strictImdb) {
        const minExpected = Math.max(1, Math.floor(list.limit * strictMinRatio));
        if (parsed.length < minExpected) {
          throw new Error(`IMDb strict mode returned too few titles for ${list.id}: ${parsed.length}/${list.limit}`);
        }
      }
    } catch (error) {
      const primaryErr = error;
      parsed = [];
      let recoveryErr = primaryErr;

      if (IMDB_CHARTS_API_KEY) {
        try {
          const rows = await fetchImdbListFromImdbApiCom(list, { strict: false });
          assertImdbListQuality(rows, list, { strictMinRatio: recoveryMinRatio });
          parsed = rows;
          source = "imdb_api_recovery";
        } catch (e) {
          recoveryErr = e;
        }
      }
      if (!parsed.length) {
        try {
          const rows = await fetchImdbHtmlFullRecovery(list.url, list.limit);
          assertImdbListQuality(rows, list, { strictMinRatio: recoveryMinRatio, allowPlaceholderNames: true });
          parsed = rows;
          source = "imdb_html_recovery";
        } catch (e) {
          recoveryErr = e;
        }
      }
      if (!parsed.length && !IMDB_SKIP_BUNDLED_SNAPSHOT) {
        try {
          const rows = loadBundledChartList(list);
          assertImdbListQuality(rows, list, { strictMinRatio: recoveryMinRatio, allowPlaceholderNames: true });
          parsed = rows;
          source = "imdb_bundled_snapshot";
        } catch (e) {
          recoveryErr = e;
        }
      }
      if (!parsed.length && allowTmdbChartOrderFallback) {
        if (!tmdbApiKey) {
          throw new Error(
            "ALLOW_TMDB_CHART_ORDER está activo pero falta TMDB_API_KEY para el fallback de orden TMDB."
          );
        }
        source = "tmdb_top_rated_fallback";
        parsed = await fetchTmdbTopList(tmdbApiKey, list.titleType, list.limit);
      }
      if (!parsed.length) {
        throw new Error(
          `IMDb sync failed for ${list.id}: ${String(primaryErr?.message || primaryErr)}. ` +
            `Recovery (IMDb chart API / HTML) also failed: ${String(recoveryErr?.message || recoveryErr)}. ` +
            `Note: OMDB_API_KEY does not provide chart lists (only per-title metadata). ` +
            `Set IMDB_CHARTS_API_KEY for tv-api-style chart API, or ALLOW_TMDB_CHART_ORDER=1 with TMDB_API_KEY as last resort (TMDB order ≠ IMDb).`
        );
      }
    }

    try {
      /** ~250 find TMDB en edge suele exceder CPU/tiempo; orden IMDb ya está en `parsed`. Opt-in: SYNC_ENRICH_TMDB=1 */
      const longList = parsed.length >= 180;
      const skipSyncEnrich = String(process.env.SYNC_SKIP_TMDB_ENRICH || "").trim() === "1";
      const forceSyncEnrich = String(process.env.SYNC_ENRICH_TMDB || "").trim() === "1";
      const needsEnrichment =
        Boolean(tmdbApiKey) &&
        !parsed.some((x) => x.tmdb_id) &&
        !skipSyncEnrich &&
        (!longList || forceSyncEnrich);
      const enriched = needsEnrichment
        ? await enrichWithTmdb(parsed, tmdbApiKey, list.titleType, genreMaps)
        : mapTmdbListWithGenres(parsed, list.titleType, genreMaps);
      const upsertStats = await upsertCatalogAndList(db, list.id, list.titleType, enriched);
      if (collectSyncedIds) {
        for (const id of upsertStats.allTitleIds || []) syncedTitleIds.add(id);
        for (const id of upsertStats.newTitleIds || []) newTitleIds.add(id);
      }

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

  if (!skipMetadataBackfill && process.env.METADATA_BACKFILL_AFTER_SYNC !== "0") {
    const metadataSummary = await runMetadataBackfill({
      maxItems: metadataMaxItems,
      batchSize: metadataBatchSize,
      concurrency: metadataConcurrency,
    });
    summary.push({ metadata_backfill: metadataSummary });
  }

  if (collectSyncedIds) {
    return {
      lists: summary,
      syncedTitleIds: [...syncedTitleIds],
      newTitleIds: [...newTitleIds],
    };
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

function normalizeTmdbId(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function assertImdbListQuality(items, list, { strictMinRatio = 0.9, allowPlaceholderNames = false } = {}) {
  const rows = Array.isArray(items) ? items : [];
  const minExpected = Math.max(1, Math.floor(Number(list?.limit || 0) * Number(strictMinRatio || 0.9)));
  if (rows.length < minExpected) {
    throw new Error(`IMDb quality check failed for ${list?.id || "list"}: too few rows (${rows.length}/${list?.limit || 0}).`);
  }

  let placeholderNames = 0;
  let invalidImdb = 0;
  const seen = new Set();
  let duplicates = 0;
  for (const row of rows) {
    const imdbId = String(row?.imdb_id || "").trim();
    const name = String(row?.name || "").trim();
    if (!/^tt\d{7,9}$/.test(imdbId)) invalidImdb += 1;
    if (!name || /^IMDb\s+tt\d{7,9}$/i.test(name)) placeholderNames += 1;
    if (imdbId) {
      if (seen.has(imdbId)) duplicates += 1;
      seen.add(imdbId);
    }
  }

  const placeholderRatio = rows.length ? placeholderNames / rows.length : 1;
  const invalidRatio = rows.length ? invalidImdb / rows.length : 1;
  const duplicateRatio = rows.length ? duplicates / rows.length : 1;
  if (invalidRatio > 0 || duplicateRatio > 0.01) {
    throw new Error(
      `IMDb quality check failed for ${list?.id || "list"}: placeholders=${placeholderNames}, invalid=${invalidImdb}, duplicates=${duplicates}, total=${rows.length}.`
    );
  }
  if (!allowPlaceholderNames && placeholderRatio > 0.05) {
    throw new Error(
      `IMDb quality check failed for ${list?.id || "list"}: placeholders=${placeholderNames}, invalid=${invalidImdb}, duplicates=${duplicates}, total=${rows.length}.`
    );
  }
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

