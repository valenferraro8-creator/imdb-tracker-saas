function json(statusCode, payload) {
  return {
    statusCode,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(payload),
  };
}

function seasonIndexFromTmdb(s) {
  if (!s || typeof s !== "object") return NaN;
  const raw =
    s.season_number != null
      ? s.season_number
      : s.season != null
        ? s.season
        : s.seasonNumber != null
          ? s.seasonNumber
          : s.season_no;
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) ? n : NaN;
}

function mapTvSeasons(seasons) {
  if (!Array.isArray(seasons)) return [];
  return seasons
    .filter((s) => {
      if (!s) return false;
      const n = seasonIndexFromTmdb(s);
      return Number.isFinite(n) && n > 0;
    })
    .map((s) => {
      const sn = seasonIndexFromTmdb(s);
      return {
        season_number: sn,
        name: String(s.name || "").trim() || `Season ${sn}`,
        episode_count: Number.isFinite(Number(s.episode_count)) ? Math.max(0, Math.floor(Number(s.episode_count))) : 0,
      };
    })
    .sort((a, b) => a.season_number - b.season_number);
}

export default async (req) => {
  try {
    const tmdbApiKey = process.env.TMDB_API_KEY;
    const omdbApiKey = process.env.OMDB_API_KEY;
    const url = new URL(req.url);
    const titleType = url.searchParams.get("title_type") || "movie";
    const imdbId = url.searchParams.get("imdb_id") || "";
    let tmdbId = url.searchParams.get("tmdb_id") || "";
    const name = url.searchParams.get("name") || "";
    const releaseYear = url.searchParams.get("release_year") || "";
    const lang = (url.searchParams.get("lang") || "es").toLowerCase();
    const tmdbLang = lang.startsWith("es") ? "es-ES" : "en-US";
    const tmdbType = titleType === "series" ? "tv" : "movie";
    const fallbackTitle = {
      tmdb_id: tmdbId ? Number(tmdbId) : null,
      vote_average: null,
      vote_count: null,
      overview: null,
      genres: null,
      runtime_minutes: null,
      seasons_count: null,
      episodes_count: null,
      series_status: null,
      backdrop_path: null,
      poster_path: null,
      release_year: Number(releaseYear) || null,
      name: name || null,
      title_i18n: null,
      trailer_youtube_key: null,
      watch_providers_ar: null,
      director_name: null,
      director_profile_path: null,
      cast_top: [],
      seasons: [],
    };
    let title = fallbackTitle;
    let source = "tmdb";
    let overviewLang = null;
    let overviewI18n = {};

    if (tmdbApiKey) {
      if (!tmdbId && imdbId.startsWith("tt")) {
        const findRes = await fetch(
          `https://api.themoviedb.org/3/find/${imdbId}?api_key=${tmdbApiKey}&external_source=imdb_id`
        );
        if (findRes.ok) {
          const findData = await findRes.json();
          const key = tmdbType === "movie" ? "movie_results" : "tv_results";
          tmdbId = findData?.[key]?.[0]?.id ? String(findData[key][0].id) : "";
        }
      }

      if (!tmdbId && name) {
        const searchType = tmdbType === "movie" ? "movie" : "tv";
        const query = new URLSearchParams({
          api_key: tmdbApiKey,
          query: name,
          include_adult: "false",
        });
        if (tmdbType === "movie" && releaseYear) query.set("year", releaseYear);
        if (tmdbType === "tv" && releaseYear) query.set("first_air_date_year", releaseYear);
        const searchRes = await fetch(`https://api.themoviedb.org/3/search/${searchType}?${query.toString()}`);
        if (searchRes.ok) {
          const searchData = await searchRes.json();
          const first = searchData?.results?.[0];
          if (first?.id) tmdbId = String(first.id);
        }
      }

      if (tmdbId) {
        const detailUrl = `https://api.themoviedb.org/3/${tmdbType}/${tmdbId}?api_key=${tmdbApiKey}&language=${encodeURIComponent(tmdbLang)}&append_to_response=videos`;
        const detailEnUrl = `https://api.themoviedb.org/3/${tmdbType}/${tmdbId}?api_key=${tmdbApiKey}&language=en-US`;
        const providersUrl = `https://api.themoviedb.org/3/${tmdbType}/${tmdbId}/watch/providers?api_key=${tmdbApiKey}`;
        const translationsUrl = `https://api.themoviedb.org/3/${tmdbType}/${tmdbId}/translations?api_key=${tmdbApiKey}`;
        const creditsUrl = `https://api.themoviedb.org/3/${tmdbType}/${tmdbId}/credits?api_key=${tmdbApiKey}`;
        const [detailRes, detailEnRes, providersRes, translationsRes, creditsRes] = await Promise.all([
          fetch(detailUrl),
          fetch(detailEnUrl),
          fetch(providersUrl),
          fetch(translationsUrl),
          fetch(creditsUrl),
        ]);
        if (detailRes.ok) {
          const [d, dEn, providersPayload, translationsPayload, creditsPayload] = await Promise.all([
            detailRes.json(),
            detailEnRes.ok ? detailEnRes.json() : Promise.resolve(null),
            providersRes.ok ? providersRes.json() : Promise.resolve(null),
            translationsRes.ok ? translationsRes.json() : Promise.resolve(null),
            creditsRes.ok ? creditsRes.json() : Promise.resolve(null),
          ]);
          const { director_name, director_profile_path, cast_top } = mapTmdbCredits(creditsPayload);
          const trailerKey = extractYouTubeTrailerKey(d?.videos?.results);
          const providers = mapProvidersForCountry(providersPayload, "AR");
          const enTitle = normalizeText(dEn?.title || dEn?.name);
          const esTitleRaw = normalizeText(d?.title || d?.name);
          const hasLocalizedEs = esTitleRaw && !sameNormalizedText(esTitleRaw, enTitle);
          const esFromTranslations = pickSpanishTitleFromTmdbTranslations(translationsPayload, enTitle);
          const esTitle = hasLocalizedEs ? esTitleRaw : esFromTranslations;
          title = {
            tmdb_id: d.id ?? null,
            vote_average: d.vote_average ?? null,
            vote_count: d.vote_count ?? null,
            overview: null,
            genres: Array.isArray(d.genres) ? d.genres.map((g) => g.name).filter(Boolean) : null,
            runtime_minutes: d.runtime ?? d.episode_run_time?.[0] ?? null,
            seasons_count: d.number_of_seasons ?? null,
            episodes_count: d.number_of_episodes ?? null,
            seasons: tmdbType === "tv" ? mapTvSeasons(d.seasons) : [],
            series_status: d.status ?? null,
            backdrop_path: d.backdrop_path ?? null,
            poster_path: d.poster_path ?? null,
            release_year: Number((d.release_date || d.first_air_date || "").slice(0, 4)) || null,
            name: d.title || d.name || name || null,
            title_i18n: normalizeTitleI18n({ en: enTitle || esTitle, es: esTitle }, enTitle || esTitle || name),
            trailer_youtube_key: trailerKey,
            watch_providers_ar: providers,
            director_name,
            director_profile_path,
            cast_top,
          };
          source = "tmdb";
        }
      }
    }

    const needsImdbEnrichment =
      imdbId.startsWith("tt") &&
      (!title.vote_average || !title.runtime_minutes || !Array.isArray(title.genres) || !title.genres.length);
    if (needsImdbEnrichment) {
      const imdbMeta = await fetchImdbMetadata(imdbId);
      if (imdbMeta) {
        title = {
          ...title,
          vote_average: title.vote_average ?? imdbMeta.vote_average,
          vote_count: title.vote_count ?? imdbMeta.vote_count,
          genres: title.genres?.length ? title.genres : imdbMeta.genres,
          runtime_minutes: title.runtime_minutes ?? imdbMeta.runtime_minutes,
          overview: title.overview,
          name: title.name || imdbMeta.name,
          title_i18n: title.title_i18n || normalizeTitleI18n({ en: title.name || imdbMeta.name }, title.name || imdbMeta.name),
          release_year: title.release_year || imdbMeta.release_year,
        };
        if (source !== "tmdb") source = "imdb";
      }
    }

    if (!title.overview && omdbApiKey && imdbId.startsWith("tt")) {
      const omdbMeta = await fetchOmdbMetadata(imdbId, omdbApiKey);
      if (omdbMeta?.overview) {
        title.overview = omdbMeta.overview;
        overviewI18n = await buildOverviewI18n(omdbMeta.overview);
        overviewLang = "en";
        source = "omdb";
      }
      if (!title.seasons_count && Number.isFinite(omdbMeta?.seasons_count)) {
        title.seasons_count = omdbMeta.seasons_count;
      }
      if (!title.episodes_count && Number.isFinite(omdbMeta?.episodes_count)) {
        title.episodes_count = omdbMeta.episodes_count;
      }
      if (!title.series_status && omdbMeta?.series_status) {
        title.series_status = omdbMeta.series_status;
      }
    }

    if (!title.overview && !title.vote_average && !title.runtime_minutes && !title.genres) {
      return json(404, { ok: false, error: "No metadata found" });
    }

    if (!Object.keys(overviewI18n).length && title.overview) {
      overviewI18n = { en: title.overview };
    }
    if (!title.overview && overviewI18n.en) {
      title.overview = overviewI18n.en;
    }
    if (!title.title_i18n || typeof title.title_i18n !== "object") {
      title.title_i18n = normalizeTitleI18n({ en: title.name }, title.name);
    }
    return json(200, { ok: true, title: { ...title, overview_i18n: overviewI18n, overview_lang: overviewLang }, source });
  } catch (error) {
    return json(500, { ok: false, error: String(error?.message || error) });
  }
};

async function fetchImdbMetadata(imdbId) {
  try {
    const res = await fetch(`https://www.imdb.com/title/${imdbId}/`, {
      headers: {
        "user-agent": "Mozilla/5.0",
        "accept-language": "en-US,en;q=0.9",
      },
    });
    if (!res.ok) return null;
    const html = await res.text();
    const scripts = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    if (!scripts.length) return null;

    for (const raw of scripts) {
      const node = findImdbTitleNode(safeJsonParse(raw));
      if (!node) continue;

      const ratingValue = Number(node.aggregateRating?.ratingValue);
      const ratingCount = Number(node.aggregateRating?.ratingCount);
      const duration = parseIsoDurationToMinutes(node.duration);
      const releaseYear = Number(String(node.datePublished || "").slice(0, 4)) || null;
      const genres = Array.isArray(node.genre)
        ? node.genre.filter(Boolean)
        : typeof node.genre === "string"
          ? [node.genre]
          : null;

      return {
        vote_average: Number.isFinite(ratingValue) ? ratingValue : null,
        vote_count: Number.isFinite(ratingCount) ? ratingCount : null,
        genres,
        runtime_minutes: duration,
        name: typeof node.name === "string" ? node.name.trim() : null,
        release_year: releaseYear,
      };
    }
  } catch {
    return null;
  }
  return null;
}

async function fetchOmdbMetadata(imdbId, omdbApiKey) {
  try {
    const res = await fetch(
      `https://www.omdbapi.com/?apikey=${encodeURIComponent(omdbApiKey)}&i=${encodeURIComponent(imdbId)}&plot=full&r=json`
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.Response !== "True") return null;
    const overview = String(data.Plot || "").trim();
    const seasons = Number.parseInt(String(data.totalSeasons || ""), 10);
    const episodes = Number.parseInt(String(data.totalEpisodes || ""), 10);
    return {
      overview: overview && overview !== "N/A" ? overview : null,
      seasons_count: Number.isFinite(seasons) ? seasons : null,
      episodes_count: Number.isFinite(episodes) ? episodes : null,
      series_status: normalizeSeriesStatus(data.Status),
    };
  } catch {
    return null;
  }
}

function normalizeSeriesStatus(value) {
  const text = String(value || "").trim();
  if (!text || text === "N/A") return null;
  return text;
}

function mapTmdbCredits(payload) {
  if (!payload || typeof payload !== "object") {
    return { director_name: null, director_profile_path: null, cast_top: [] };
  }
  const crew = Array.isArray(payload.crew) ? payload.crew : [];
  const cast = Array.isArray(payload.cast) ? payload.cast : [];
  const directorEntry = crew.find((c) => c && String(c.job || "") === "Director");
  const director_name = directorEntry?.name ? String(directorEntry.name).trim() || null : null;
  const director_profile_path =
    typeof directorEntry?.profile_path === "string" && directorEntry.profile_path
      ? directorEntry.profile_path
      : null;
  const cast_top = cast
    .slice(0, 4)
    .map((a) => ({
      name: a?.name ? String(a.name).trim() : "",
      profile_path: typeof a?.profile_path === "string" && a.profile_path ? a.profile_path : null,
    }))
    .filter((a) => a.name);
  return { director_name, director_profile_path, cast_top };
}

function normalizeTitleI18n(value, fallbackTitle = null) {
  const src = value && typeof value === "object" ? value : {};
  const en = normalizeText(src.en || fallbackTitle);
  const rawEs = normalizeText(src.es);
  const es = isValidLocalizedSpanishTitle(rawEs, en) ? rawEs : null;
  return { ...(en ? { en } : {}), ...(es ? { es } : {}) };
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

function extractYouTubeTrailerKey(videos) {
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
  return {
    country,
    source: "none",
    providers: [],
  };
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
      provider_name: String(provider?.provider_name || "").trim(),
      logo_path: logoPath,
    });
  }
  return out;
}

async function buildOverviewI18n(englishText) {
  const en = String(englishText || "").trim();
  if (!en) return {};
  const out = { en };
  const es = await translateEnglishToSpanish(en);
  if (es) out.es = es;
  return out;
}

async function translateEnglishToSpanish(text) {
  try {
    const { default: translate } = await import("google-translate-api-x");
    const result = await translate(text, { from: "en", to: "es" });
    const translated = typeof result?.text === "string" ? result.text.trim() : "";
    return translated || null;
  } catch {
    return null;
  }
}

function findImdbTitleNode(payload) {
  if (!payload) return null;
  const arr = Array.isArray(payload) ? payload : [payload];
  for (const item of arr) {
    if (!item) continue;
    if (item["@type"] === "Movie" || item["@type"] === "TVSeries") return item;
    if (Array.isArray(item["@graph"])) {
      const node = findImdbTitleNode(item["@graph"]);
      if (node) return node;
    }
  }
  return null;
}

function safeJsonParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function parseIsoDurationToMinutes(isoDuration) {
  if (typeof isoDuration !== "string") return null;
  const match = isoDuration.match(/^PT(?:(\d+)H)?(?:(\d+)M)?$/);
  if (!match) return null;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const total = hours * 60 + minutes;
  return total > 0 ? total : null;
}

