import { createClient } from "@supabase/supabase-js";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { createInterface } from "node:readline";

const DEFAULT_BATCH_SIZE = Number(process.env.METADATA_BATCH_SIZE || 20);
const DEFAULT_CONCURRENCY = Number(process.env.METADATA_CONCURRENCY || 5);
const DEFAULT_MAX_ITEMS = Number(process.env.METADATA_MAX_ITEMS || 300);
const DATASET_BASE = process.env.IMDB_DATASETS_BASE_URL || "https://datasets.imdbws.com";
const BASICS_DATASET = `${DATASET_BASE}/title.basics.tsv.gz`;
const RATINGS_DATASET = `${DATASET_BASE}/title.ratings.tsv.gz`;
const DEBUG_WATCH_PROVIDERS = String(process.env.METADATA_DEBUG_WATCH_PROVIDERS || "").trim() === "1";

/** Cron Netlify: `scheduled-metadata-daily.mjs` (no importar `@netlify/functions` aquí: rompe el bundle de Cloudflare Pages). */

/** Netlify exige un `handler` por archivo en `netlify/functions/`; el cron HTTP está en `scheduled-metadata-daily.mjs`. */
export async function handler() {
  return {
    statusCode: 404,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      ok: false,
      error: "Cron diario: función scheduled-metadata-daily. Metadata vía admin-backfill-metadata o CLI.",
    }),
  };
}

export async function runMetadataBackfill(options = {}) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const omdbApiKey = process.env.OMDB_API_KEY || "";
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
  }

  const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const batchSize = Number(options.batchSize || DEFAULT_BATCH_SIZE);
  const concurrency = Number(options.concurrency || DEFAULT_CONCURRENCY);
  const maxItems = Number(options.maxItems || DEFAULT_MAX_ITEMS);
  const forceFullRefresh = Boolean(options.forceFullRefresh);
  const titleIds = Array.isArray(options.titleIds)
    ? [...new Set(options.titleIds.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0))]
    : [];

  let titlesQuery = db
    .from("titles")
    .select("id,imdb_id,title_type,name,title_i18n,release_year,tmdb_id,vote_average,vote_count,overview,overview_i18n,genres,runtime_minutes,seasons_count,episodes_count,series_status,trailer_key,watch_providers_ar")
    .not("imdb_id", "is", null)
    .order("updated_at", { ascending: true });
  if (titleIds.length) {
    titlesQuery = titlesQuery.in("id", titleIds);
  } else {
    titlesQuery = titlesQuery.limit(maxItems);
  }
  if (!forceFullRefresh && !titleIds.length) {
    titlesQuery = titlesQuery.or("vote_average.is.null,runtime_minutes.is.null,genres.is.null,overview.is.null,overview_i18n.is.null,seasons_count.is.null,episodes_count.is.null,series_status.is.null,trailer_key.is.null,watch_providers_ar.is.null,title_i18n.is.null");
  }
  const titlesRes = await titlesQuery;

  if (titlesRes.error) throw titlesRes.error;
  const titles = titlesRes.data || [];
  const imdbIds = new Set(titles.map((t) => t.imdb_id).filter((id) => String(id || "").startsWith("tt")));

  /**
   * Targeted backfills (titleIds) must not stream multi‑GB IMDb datasets — Cloudflare Workers
   * time out. Use OMDB/TMDB in enrichSingleTitle only. Cron / full runs still load datasets.
   */
  const shouldLoadImdbDatasets =
    titleIds.length === 0 || options.useImdbDataset === true;

  let basicsMap = new Map();
  let ratingsMap = new Map();
  if (shouldLoadImdbDatasets) {
    basicsMap = await loadImdbBasicsForIds(imdbIds);
    ratingsMap = await loadImdbRatingsForIds(imdbIds);
  }

  const summary = {
    scanned: titles.length,
    updated: 0,
    unchanged: 0,
    errors: 0,
    sources: { imdb_dataset: 0, omdb: 0, translated: 0, none: 0 },
    failures: [],
  };

  for (let i = 0; i < titles.length; i += batchSize) {
    const batch = titles.slice(i, i + batchSize);
    for (let j = 0; j < batch.length; j += concurrency) {
      const chunk = batch.slice(j, j + concurrency);
      const results = await Promise.all(chunk.map((title) => enrichSingleTitle({ title, omdbApiKey })));
      for (const result of results) {
        if (result.status === "updated") {
          summary.updated += 1;
          summary.sources[result.source] += 1;
        } else if (result.status === "unchanged") {
          summary.unchanged += 1;
          summary.sources.none += 1;
        } else {
          summary.errors += 1;
          summary.failures.push({ imdb_id: result.imdb_id, error: result.error });
        }
      }
    }
  }
  return summary;

  async function enrichSingleTitle({ title, omdbApiKey }) {
    try {
      const existingI18n = normalizeOverviewI18n(title.overview_i18n, title.overview);
      const imdbDatasetMeta = mergeImdbDatasetMetadata({
        basics: basicsMap.get(title.imdb_id),
        ratings: ratingsMap.get(title.imdb_id),
      });
      const omdbMeta = omdbApiKey && !existingI18n.en
        ? await fetchOmdbOverview(title.imdb_id, omdbApiKey)
        : null;
      const overviewEn = normalizeText(existingI18n.en || omdbMeta?.overview);
      const translatedEs = !normalizeText(existingI18n.es) && overviewEn
        ? await translateEnglishToSpanish(overviewEn)
        : null;
      const i18nMeta = overviewEn
        ? {
            overview: overviewEn,
            overview_i18n: normalizeOverviewI18n(
              { en: overviewEn, es: existingI18n.es || translatedEs },
              overviewEn
            ),
          }
        : null;

      const needsSeriesMeta =
        title.title_type === "series" &&
        (
          !Number.isFinite(Number(title.seasons_count)) ||
          !Number.isFinite(Number(title.episodes_count)) ||
          !normalizeSeriesStatus(title.series_status)
        );
      const tmdbSeriesMeta = needsSeriesMeta
        ? await fetchTmdbSeriesMetadata({ tmdbId: title.tmdb_id, imdbId: title.imdb_id })
        : null;
      const needsTmdbExtras =
        forceFullRefresh ||
        !normalizeText(title.trailer_key) ||
        !hasWatchProvidersSnapshot(title.watch_providers_ar) ||
        !hasEnglishTitleI18n(title.title_i18n);
      const tmdbExtrasMeta = needsTmdbExtras
        ? await fetchTmdbExtrasMetadata({
            tmdbId: title.tmdb_id,
            imdbId: title.imdb_id,
            titleType: title.title_type,
          })
        : null;
      const merged = mergeMetadata(title, imdbDatasetMeta, omdbMeta, i18nMeta, tmdbSeriesMeta, tmdbExtrasMeta);
      const changed = hasMetadataChanges(title, merged);
      if (!changed) return { status: "unchanged", imdb_id: title.imdb_id };

      const { error } = await db
        .from("titles")
        .update({
          vote_average: merged.vote_average,
          vote_count: merged.vote_count,
          runtime_minutes: merged.runtime_minutes,
          genres: merged.genres,
          overview: merged.overview,
          overview_i18n: merged.overview_i18n,
          seasons_count: merged.seasons_count,
          episodes_count: merged.episodes_count,
          series_status: merged.series_status,
          trailer_key: merged.trailer_key,
          watch_providers_ar: merged.watch_providers_ar,
          title_i18n: merged.title_i18n,
        })
        .eq("id", title.id);
      if (error) throw error;

      return {
        status: "updated",
        imdb_id: title.imdb_id,
        source: imdbDatasetMeta ? "imdb_dataset" : omdbMeta ? "omdb" : translatedEs ? "translated" : "none",
      };
    } catch (error) {
      return { status: "error", imdb_id: title.imdb_id, error: String(error?.message || error) };
    }
  }
}

function mergeMetadata(base, ...sources) {
  const baseOverviewI18n = normalizeOverviewI18n(base.overview_i18n, base.overview);
  const out = {
    vote_average: toNumber(base.vote_average),
    vote_count: toInt(base.vote_count),
    runtime_minutes: toInt(base.runtime_minutes),
    seasons_count: toInt(base.seasons_count),
    episodes_count: toInt(base.episodes_count),
    series_status: normalizeSeriesStatus(base.series_status),
    trailer_key: normalizeText(base.trailer_key),
    watch_providers_ar: normalizeWatchProviders(base.watch_providers_ar),
    title_i18n: normalizeTitleI18n(base.title_i18n, base.name),
    genres: normalizeGenres(base.genres),
    overview: normalizeText(baseOverviewI18n.en || base.overview),
    overview_i18n: baseOverviewI18n,
  };

  // First source is canonical IMDb dataset: overwrite core fields for consistency.
  const [canonicalImdb, ...fillSources] = sources;
  if (canonicalImdb) {
    if (canonicalImdb.vote_average != null) out.vote_average = canonicalImdb.vote_average;
    if (canonicalImdb.vote_count != null) out.vote_count = canonicalImdb.vote_count;
    if (canonicalImdb.runtime_minutes != null) out.runtime_minutes = canonicalImdb.runtime_minutes;
    if (canonicalImdb.genres?.length) out.genres = canonicalImdb.genres;
  }

  // Fallbacks only fill missing gaps (especially overview).
  for (const source of fillSources) {
    if (!source) continue;
    if (out.vote_average == null && source.vote_average != null) out.vote_average = source.vote_average;
    if (out.vote_count == null && source.vote_count != null) out.vote_count = source.vote_count;
    if (out.runtime_minutes == null && source.runtime_minutes != null) out.runtime_minutes = source.runtime_minutes;
    if (out.seasons_count == null && source.seasons_count != null) out.seasons_count = toInt(source.seasons_count);
    if (out.episodes_count == null && source.episodes_count != null) out.episodes_count = toInt(source.episodes_count);
    if (!out.series_status && source.series_status) out.series_status = normalizeSeriesStatus(source.series_status);
    if (!out.trailer_key && source.trailer_key) out.trailer_key = normalizeText(source.trailer_key);
    if (!hasWatchProvidersSnapshot(out.watch_providers_ar) && hasWatchProvidersSnapshot(source.watch_providers_ar)) {
      out.watch_providers_ar = normalizeWatchProviders(source.watch_providers_ar);
    }
    if (source.title_i18n) {
      const nextTitleI18n = normalizeTitleI18n(source.title_i18n, base.name);
      // TMDB title_i18n is canonical for display titles:
      // keep official Spanish when available, otherwise English only.
      if (hasEnglishTitleI18n(nextTitleI18n)) {
        out.title_i18n = nextTitleI18n;
      }
    }
    if ((!out.genres || !out.genres.length) && source.genres?.length) out.genres = source.genres;
    if (source.overview_i18n && typeof source.overview_i18n === "object") {
      out.overview_i18n = {
        ...out.overview_i18n,
        ...normalizeOverviewI18n(source.overview_i18n, source.overview),
      };
    }
    if (!out.overview && source.overview) out.overview = source.overview;
  }
  if (!out.overview && out.overview_i18n.en) out.overview = out.overview_i18n.en;
  return out;
}

function hasMetadataChanges(before, after) {
  return (
    toNumber(before.vote_average) !== toNumber(after.vote_average) ||
    toInt(before.vote_count) !== toInt(after.vote_count) ||
    toInt(before.runtime_minutes) !== toInt(after.runtime_minutes) ||
    toInt(before.seasons_count) !== toInt(after.seasons_count) ||
    toInt(before.episodes_count) !== toInt(after.episodes_count) ||
    normalizeSeriesStatus(before.series_status) !== normalizeSeriesStatus(after.series_status) ||
    normalizeText(before.trailer_key) !== normalizeText(after.trailer_key) ||
    JSON.stringify(normalizeWatchProviders(before.watch_providers_ar)) !== JSON.stringify(normalizeWatchProviders(after.watch_providers_ar)) ||
    JSON.stringify(normalizeTitleI18n(before.title_i18n)) !== JSON.stringify(normalizeTitleI18n(after.title_i18n)) ||
    JSON.stringify(normalizeGenres(before.genres)) !== JSON.stringify(normalizeGenres(after.genres)) ||
    normalizeText(before.overview) !== normalizeText(after.overview) ||
    JSON.stringify(normalizeOverviewI18n(before.overview_i18n, before.overview)) !== JSON.stringify(normalizeOverviewI18n(after.overview_i18n, after.overview))
  );
}

function mergeImdbDatasetMetadata({ basics, ratings }) {
  if (!basics && !ratings) return null;
  return {
    vote_average: toNumber(ratings?.vote_average),
    vote_count: toInt(ratings?.vote_count),
    runtime_minutes: toInt(basics?.runtime_minutes),
    genres: normalizeGenres(basics?.genres),
    overview: null,
  };
}

async function fetchOmdbOverview(imdbId, omdbApiKey) {
  try {
    const res = await fetch(
      `https://www.omdbapi.com/?apikey=${encodeURIComponent(omdbApiKey)}&i=${encodeURIComponent(imdbId)}&plot=full&r=json`
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.Response !== "True") return null;
    const english = normalizeText(data.Plot);
    const spanish = english ? await translateEnglishToSpanish(english) : null;
    const seasonsRaw = Number.parseInt(String(data.totalSeasons || ""), 10);
    const episodesRaw = Number.parseInt(String(data.totalEpisodes || ""), 10);
    return {
      overview: english,
      seasons_count: Number.isFinite(seasonsRaw) ? seasonsRaw : null,
      episodes_count: Number.isFinite(episodesRaw) ? episodesRaw : null,
      series_status: normalizeSeriesStatus(data.Status),
      overview_i18n: normalizeOverviewI18n(
        {
          en: english,
          es: spanish,
        },
        english
      ),
    };
  } catch {
    return null;
  }
}

async function fetchTmdbSeriesMetadata({ tmdbId, imdbId }) {
  const tmdbApiKey = process.env.TMDB_API_KEY;
  if (!tmdbApiKey) return null;
  try {
    let resolvedTmdbId = tmdbId ? Number(tmdbId) : null;
    if (!resolvedTmdbId && String(imdbId || "").startsWith("tt")) {
      const findRes = await fetch(
        `https://api.themoviedb.org/3/find/${encodeURIComponent(imdbId)}?api_key=${tmdbApiKey}&external_source=imdb_id`
      );
      if (findRes.ok) {
        const findData = await findRes.json();
        resolvedTmdbId = findData?.tv_results?.[0]?.id || null;
      }
    }
    if (!resolvedTmdbId) return null;
    const detailRes = await fetch(`https://api.themoviedb.org/3/tv/${resolvedTmdbId}?api_key=${tmdbApiKey}`);
    if (!detailRes.ok) return null;
    const d = await detailRes.json();
    return {
      seasons_count: toInt(d.number_of_seasons),
      episodes_count: toInt(d.number_of_episodes),
      series_status: normalizeSeriesStatus(d.status),
    };
  } catch {
    return null;
  }
}

async function fetchTmdbExtrasMetadata({ tmdbId, imdbId, titleType }) {
  const tmdbApiKey = process.env.TMDB_API_KEY;
  if (!tmdbApiKey) return null;
  try {
    const tmdbType = titleType === "series" ? "tv" : "movie";
    const resolvedTmdbId = await resolveTmdbIdByImdb({ tmdbApiKey, tmdbType, tmdbId, imdbId });
    if (!resolvedTmdbId) return null;

    const detailUrl = `https://api.themoviedb.org/3/${tmdbType}/${resolvedTmdbId}?api_key=${tmdbApiKey}&append_to_response=videos,watch/providers&language=es-AR`;
    const detailEnUrl = `https://api.themoviedb.org/3/${tmdbType}/${resolvedTmdbId}?api_key=${tmdbApiKey}&language=en-US`;
    const providersUrl = `https://api.themoviedb.org/3/${tmdbType}/${resolvedTmdbId}/watch/providers?api_key=${tmdbApiKey}`;
    const translationsUrl = `https://api.themoviedb.org/3/${tmdbType}/${resolvedTmdbId}/translations?api_key=${tmdbApiKey}`;
    const [detailRes, detailEnRes, providersRes, translationsRes] = await Promise.all([
      fetch(detailUrl),
      fetch(detailEnUrl),
      fetch(providersUrl),
      fetch(translationsUrl),
    ]);
    if (!detailRes.ok) return null;
    const d = await detailRes.json();
    const dEn = detailEnRes.ok ? await detailEnRes.json() : null;
    const providersPayload = providersRes.ok ? await providersRes.json() : null;
    const translationsPayload = translationsRes.ok ? await translationsRes.json() : null;
    if (DEBUG_WATCH_PROVIDERS) {
      // eslint-disable-next-line no-console
      console.log(
        `[providers-debug] imdb=${imdbId} tmdbType=${tmdbType} tmdbId=${resolvedTmdbId} append.AR=`,
        JSON.stringify(d?.["watch/providers"]?.results?.AR ?? null)
      );
      // eslint-disable-next-line no-console
      console.log(
        `[providers-debug] imdb=${imdbId} tmdbType=${tmdbType} tmdbId=${resolvedTmdbId} endpoint.AR=`,
        JSON.stringify(providersPayload?.results?.AR ?? null)
      );
    }
    const providersSnapshotFromAppend = mapProvidersForCountry(d?.["watch/providers"], "AR");
    const providersSnapshotFromEndpoint = mapProvidersForCountry(providersPayload, "AR");
    const providersSnapshot = providersSnapshotFromAppend.providers.length
      ? providersSnapshotFromAppend
      : providersSnapshotFromEndpoint;
    const enName = normalizeText(dEn?.title || dEn?.name);
    const esNameRaw = normalizeText(d?.title || d?.name);
    const hasLocalizedEs = esNameRaw && !sameNormalizedText(esNameRaw, enName);
    const esFromTranslations = pickSpanishTitleFromTmdbTranslations(translationsPayload, enName);
    const esName = hasLocalizedEs ? esNameRaw : esFromTranslations;
    return {
      trailer_key: pickPreferredTrailerKey(d?.videos?.results),
      watch_providers_ar: providersSnapshot,
      title_i18n: normalizeTitleI18n({ en: enName || esName, es: esName }, enName || esName || imdbId),
    };
  } catch {
    return null;
  }
}

export async function probeWatchProvidersByImdb({ imdbId = "tt0068646", titleType = "movie" } = {}) {
  const tmdbApiKey = process.env.TMDB_API_KEY;
  if (!tmdbApiKey) {
    throw new Error("Missing TMDB_API_KEY.");
  }
  const tmdbType = titleType === "series" ? "tv" : "movie";
  const resolvedTmdbId = await resolveTmdbIdByImdb({ tmdbApiKey, tmdbType, tmdbId: null, imdbId });
  if (!resolvedTmdbId) {
    throw new Error(`Could not resolve TMDB id for ${imdbId}.`);
  }
  const detailUrl = `https://api.themoviedb.org/3/${tmdbType}/${resolvedTmdbId}?api_key=${tmdbApiKey}&append_to_response=videos,watch/providers&language=es-AR`;
  const providersUrl = `https://api.themoviedb.org/3/${tmdbType}/${resolvedTmdbId}/watch/providers?api_key=${tmdbApiKey}`;
  const [detailRes, providersRes] = await Promise.all([
    fetch(detailUrl),
    fetch(providersUrl),
  ]);
  if (!detailRes.ok) {
    throw new Error(`TMDB detail request failed (${detailRes.status}).`);
  }
  const detailPayload = await detailRes.json();
  const providersPayload = providersRes.ok ? await providersRes.json() : null;
  const appendAR = detailPayload?.["watch/providers"]?.results?.AR ?? null;
  const endpointAR = providersPayload?.results?.AR ?? null;
  const mappedFromAppend = mapProvidersForCountry(detailPayload?.["watch/providers"], "AR");
  const mappedFromEndpoint = mapProvidersForCountry(providersPayload, "AR");
  return {
    imdb_id: imdbId,
    tmdb_type: tmdbType,
    tmdb_id: resolvedTmdbId,
    append_ar_raw: appendAR,
    endpoint_ar_raw: endpointAR,
    mapped_from_append: mappedFromAppend,
    mapped_from_endpoint: mappedFromEndpoint,
  };
}

async function resolveTmdbIdByImdb({ tmdbApiKey, tmdbType, tmdbId, imdbId }) {
  let resolvedTmdbId = tmdbId ? Number(tmdbId) : null;
  if (!resolvedTmdbId && String(imdbId || "").startsWith("tt")) {
    const findRes = await fetch(
      `https://api.themoviedb.org/3/find/${encodeURIComponent(imdbId)}?api_key=${tmdbApiKey}&external_source=imdb_id`
    );
    if (findRes.ok) {
      const findData = await findRes.json();
      const key = tmdbType === "tv" ? "tv_results" : "movie_results";
      resolvedTmdbId = findData?.[key]?.[0]?.id || null;
    }
  }
  return resolvedTmdbId;
}

function pickPreferredTrailerKey(videos) {
  if (!Array.isArray(videos) || !videos.length) return null;
  const candidates = videos
    .filter((video) =>
      String(video?.site || "").toLowerCase() === "youtube" &&
      String(video?.type || "").toLowerCase() === "trailer" &&
      String(video?.key || "").trim()
    )
    .map((video) => ({
      key: String(video.key).trim(),
      score: trailerLocaleScore(video),
      official: Boolean(video.official),
      publishedAt: Date.parse(String(video.published_at || "")) || 0,
    }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (Number(b.official) !== Number(a.official)) return Number(b.official) - Number(a.official);
      return b.publishedAt - a.publishedAt;
    });
  return candidates[0]?.key || null;
}

function trailerLocaleScore(video) {
  const lang = String(video?.iso_639_1 || "").toLowerCase();
  const country = String(video?.iso_3166_1 || "").toUpperCase();
  if (lang === "es" && country === "AR") return 100;
  if (lang === "es" && country === "ES") return 90;
  if (lang === "es") return 80;
  if (lang === "en" && country === "US") return 70;
  if (lang === "en") return 60;
  return 10;
}

function mapProvidersForCountry(payload, countryCode = "AR") {
  const country = String(countryCode || "AR").toUpperCase();
  const region = payload?.results?.[country];
  if (!region || typeof region !== "object") {
    return { country, source: "none", providers: [] };
  }
  const flatrate = dedupeProviders(region.flatrate);
  if (flatrate.length) {
    return { country, source: "flatrate", providers: flatrate };
  }
  const rent = dedupeProviders(region.rent);
  const buy = dedupeProviders(region.buy);
  const rentBuy = dedupeProviders([...rent, ...buy]);
  if (rentBuy.length) {
    return { country, source: "rent_buy", providers: rentBuy };
  }
  return { country, source: "none", providers: [] };
}

function dedupeProviders(list) {
  if (!Array.isArray(list) || !list.length) return [];
  const seen = new Set();
  const out = [];
  for (const provider of list) {
    const id = Number(provider?.provider_id);
    const logoPath = String(provider?.logo_path || "").trim();
    if (!Number.isFinite(id) || !logoPath || seen.has(id)) continue;
    seen.add(id);
    out.push({
      provider_id: id,
      provider_name: String(provider?.provider_name || "").trim() || "Provider",
      logo_path: logoPath,
    });
  }
  return out;
}

function normalizeOverviewI18n(value, fallbackOverview = null) {
  const src = value && typeof value === "object" ? value : {};
  const en = normalizeText(src.en || fallbackOverview);
  const es = normalizeText(src.es);
  return { ...(en ? { en } : {}), ...(es ? { es } : {}) };
}

async function loadImdbBasicsForIds(targetIds) {
  const map = new Map();
  if (!targetIds.size) return map;
  await streamTsvGzip(BASICS_DATASET, (row) => {
    const imdbId = row.tconst;
    if (!targetIds.has(imdbId)) return false;
    map.set(imdbId, {
      runtime_minutes: row.runtimeMinutes && row.runtimeMinutes !== "\\N" ? toInt(row.runtimeMinutes) : null,
      genres: row.genres && row.genres !== "\\N" ? row.genres.split(",") : null,
    });
    return map.size >= targetIds.size;
  });
  return map;
}

async function loadImdbRatingsForIds(targetIds) {
  const map = new Map();
  if (!targetIds.size) return map;
  await streamTsvGzip(RATINGS_DATASET, (row) => {
    const imdbId = row.tconst;
    if (!targetIds.has(imdbId)) return false;
    map.set(imdbId, {
      vote_average: toNumber(row.averageRating),
      vote_count: toInt(row.numVotes),
    });
    return map.size >= targetIds.size;
  });
  return map;
}

/** onRow may return true to stop streaming early once all targets are found. */
async function streamTsvGzip(url, onRow) {
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0", accept: "*/*" } });
  if (!res.ok || !res.body) throw new Error(`Could not download dataset: ${url} (${res.status})`);
  const nodeStream = Readable.fromWeb(res.body);
  const rl = createInterface({
    input: nodeStream.pipe(createGunzip()),
    crlfDelay: Infinity,
  });
  let headers = null;
  for await (const line of rl) {
    if (!line) continue;
    const cols = line.split("\t");
    if (!headers) {
      headers = cols;
      continue;
    }
    const row = {};
    for (let i = 0; i < headers.length; i += 1) {
      row[headers[i]] = cols[i];
    }
    const stop = onRow(row);
    if (stop === true) {
      rl.close();
      break;
    }
  }
}

function normalizeGenres(value) {
  if (!value) return null;
  const arr = Array.isArray(value) ? value : String(value).split(",");
  const cleaned = arr.map((x) => String(x || "").trim()).filter(Boolean);
  return cleaned.length ? cleaned : null;
}

function normalizeText(value) {
  const text = String(value || "").trim();
  if (!text || text === "N/A") return null;
  return text;
}

function normalizeSeriesStatus(value) {
  const text = String(value || "").trim();
  if (!text || text === "N/A") return null;
  return text;
}

function normalizeWatchProviders(value) {
  const src = value && typeof value === "object" ? value : {};
  const country = String(src.country || "AR").toUpperCase();
  const source = String(src.source || "none");
  const providers = Array.isArray(src.providers)
    ? src.providers
        .map((provider) => ({
          provider_id: Number(provider?.provider_id),
          provider_name: String(provider?.provider_name || "").trim(),
          logo_path: String(provider?.logo_path || "").trim(),
        }))
        .filter((provider) => Number.isFinite(provider.provider_id) && provider.logo_path)
    : [];
  return { country, source, providers };
}

function hasWatchProvidersSnapshot(value) {
  if (!value || typeof value !== "object") return false;
  if (String(value.country || "").toUpperCase() !== "AR") return false;
  return Array.isArray(value.providers) && value.providers.length > 0;
}

function normalizeTitleI18n(value, fallbackTitle = null) {
  const src = value && typeof value === "object" ? value : {};
  const en = normalizeText(src.en || fallbackTitle);
  const rawEs = normalizeText(src.es);
  const es = isValidLocalizedSpanishTitle(rawEs, en) ? rawEs : null;
  return { ...(en ? { en } : {}), ...(es ? { es } : {}) };
}

function hasTitleI18n(value) {
  if (!value || typeof value !== "object") return false;
  const normalized = normalizeTitleI18n(value);
  return Boolean(normalized.en && normalized.es);
}

function hasEnglishTitleI18n(value) {
  if (!value || typeof value !== "object") return false;
  const normalized = normalizeTitleI18n(value);
  return Boolean(normalized.en);
}

function toNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

function toInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n);
}

async function translateEnglishToSpanish(text) {
  const clean = normalizeText(text);
  if (!clean) return null;
  try {
    const { default: translate } = await import("google-translate-api-x");
    const result = await translate(clean, { from: "en", to: "es" });
    return normalizeText(result?.text);
  } catch {
    return null;
  }
}

function sameNormalizedText(a, b) {
  const left = comparableText(a);
  const right = comparableText(b);
  return Boolean(left && right && left === right);
}

function comparableText(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

function isValidLocalizedSpanishTitle(candidate, enName) {
  const text = normalizeText(candidate);
  if (!text) return false;
  const normalized = comparableText(text);
  const invalidLabels = new Set([
    "es",
    "es ar",
    "es es",
    "spanish",
    "espanol",
    "español",
    "castellano",
    "latino",
    "latin spanish",
  ]);
  if (invalidLabels.has(normalized)) return false;
  if (containsNonLatinScript(text)) return false;
  if (sameNormalizedText(text, enName)) return false;
  return true;
}

function containsNonLatinScript(value) {
  return /[\u0400-\u04FF\u0600-\u06FF\u0590-\u05FF\u0900-\u097F\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/.test(String(value || ""));
}

function pickSpanishTitleFromTmdbTranslations(payload, enName) {
  const entriesRaw = Array.isArray(payload?.translations) ? payload.translations : [];
  if (!entriesRaw.length) return null;
  const preferredRegions = ["AR", "ES", "MX", "CL", "CO", "UY", "PE"];
  const normalized = entriesRaw
    .map((entry) => ({
      region: String(entry?.iso_3166_1 || "").toUpperCase(),
      lang: String(entry?.iso_639_1 || "").toLowerCase(),
      title: normalizeText(entry?.data?.title || entry?.data?.name || entry?.title || entry?.name),
    }))
    .filter((entry) =>
      entry.region &&
      entry.lang === "es" &&
      preferredRegions.includes(entry.region) &&
      isValidLocalizedSpanishTitle(entry.title, enName)
    );
  if (!normalized.length) return null;
  normalized.sort((a, b) => preferredRegions.indexOf(a.region) - preferredRegions.indexOf(b.region));
  return normalized[0]?.title || null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const probeArg = process.argv.find((arg) => arg.startsWith("--probe-imdb="));
  const probeTypeArg = process.argv.find((arg) => arg.startsWith("--probe-type="));
  if (probeArg) {
    const imdbId = String(probeArg.split("=")[1] || "tt0068646").trim();
    const titleType = String(probeTypeArg?.split("=")[1] || "movie").trim();
    probeWatchProvidersByImdb({ imdbId, titleType })
      .then((result) => {
        // eslint-disable-next-line no-console
        console.log(JSON.stringify({ ok: true, probe: result }, null, 2));
      })
      .catch((error) => {
        // eslint-disable-next-line no-console
        console.error(JSON.stringify({ ok: false, error: String(error?.message || error) }, null, 2));
        process.exitCode = 1;
      });
  } else {
    runMetadataBackfill()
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
}
