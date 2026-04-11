import "dotenv/config";
import { createClient } from "@supabase/supabase-js";
import { runMetadataBackfill } from "../netlify/functions/backfill-title-metadata.mjs";

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const tmdbApiKey = String(process.env.TMDB_API_KEY || "").trim();

function extractId(value) {
  return String(value || "").match(/tt\d{7,9}/)?.[0] || null;
}
function normalizeTmdbId(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}
async function fetchMovieRanks() {
  const res = await fetch("https://raw.githubusercontent.com/toedter/movies-demo/master/backend/src/main/resources/static/movie-data/movies-250.json");
  if (!res.ok) throw new Error(`movie source failed ${res.status}`);
  const payload = await res.json();
  const rows = Array.isArray(payload?.movies) ? payload.movies : [];
  const out = rows
    .map((m, idx) => ({
      rank: Number(m?.rank) || idx + 1,
      imdb_id: extractId(m?.imdbID || m?.id || m?.url),
      name: String(m?.Title || m?.name || m?.title || "").trim(),
      release_year: Number(String(m?.Year || "").slice(0, 4)) || null,
    }))
    .filter((x) => x.imdb_id && x.name)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 250)
    .map((x, idx) => ({ ...x, rank: idx + 1 }));
  if (out.length < 240) throw new Error(`movie source too short: ${out.length}`);
  return out;
}
async function applyMovieRanksCanonical() {
  const canonical = await fetchMovieRanks();
  const rankByImdb = new Map(canonical.map((x) => [x.imdb_id, x.rank]));

  const li = await db
    .from("list_items")
    .select("title_id,title:titles(imdb_id)")
    .eq("list_id", "imdb_top_250_movies");
  if (li.error) throw li.error;

  const updates = [];
  for (const row of li.data || []) {
    const imdbId = String(row?.title?.imdb_id || "");
    const rank = rankByImdb.get(imdbId);
    if (!rank || !row?.title_id) continue;
    updates.push({ list_id: "imdb_top_250_movies", title_id: row.title_id, rank, updated_at: new Date().toISOString() });
  }
  if (updates.length < 230) throw new Error(`not enough rank matches against db: ${updates.length}`);

  const del = await db.from("list_items").delete().eq("list_id", "imdb_top_250_movies");
  if (del.error) throw del.error;
  const ins = await db.from("list_items").insert(updates);
  if (ins.error) throw ins.error;

  return { canonicalCount: canonical.length, matched: updates.length };
}
async function clearInvalidTmdbIds() {
  const q = await db
    .from("titles")
    .select("id,tmdb_id")
    .or("tmdb_id.eq.0,tmdb_id.eq.-1");
  if (q.error) throw q.error;
  const ids = (q.data || []).map((x) => x.id).filter(Boolean);
  if (!ids.length) return { cleared: 0 };
  const u = await db.from("titles").update({ tmdb_id: null }).in("id", ids);
  if (u.error) throw u.error;
  return { cleared: ids.length };
}
async function resolveTmdbForTitle(title) {
  const mediaType = title.title_type === "series" ? "tv" : "movie";
  const imdbId = String(title.imdb_id || "").trim();
  if (!imdbId) return null;

  const findUrl = `https://api.themoviedb.org/3/find/${encodeURIComponent(imdbId)}?api_key=${encodeURIComponent(tmdbApiKey)}&external_source=imdb_id`;
  try {
    const findRes = await fetch(findUrl);
    if (findRes.ok) {
      const d = await findRes.json().catch(() => ({}));
      const pick = mediaType === "tv" ? d?.tv_results?.[0] : d?.movie_results?.[0];
      if (pick?.id) return pick;
    }
  } catch {}

  const q = new URLSearchParams({ api_key: tmdbApiKey, query: String(title.name || "") });
  if (title.release_year) {
    if (mediaType === "movie") q.set("year", String(title.release_year));
    else q.set("first_air_date_year", String(title.release_year));
  }
  const searchUrl = `https://api.themoviedb.org/3/search/${mediaType}?${q.toString()}`;
  try {
    const s = await fetch(searchUrl);
    if (!s.ok) return null;
    const d = await s.json().catch(() => ({}));
    return Array.isArray(d?.results) ? d.results[0] : null;
  } catch {
    return null;
  }
}
async function repairTopListVisualMetadata() {
  const listRes = await db
    .from("list_items")
    .select("list_id,title_id,title:titles(id,imdb_id,name,release_year,title_type,tmdb_id,poster_path,backdrop_path,overview,vote_average,vote_count)")
    .in("list_id", ["imdb_top_250_movies", "imdb_top_100_series"]);
  if (listRes.error) throw listRes.error;

  const candidates = [];
  const seen = new Set();
  for (const row of listRes.data || []) {
    const t = row.title;
    if (!t?.id || seen.has(t.id)) continue;
    seen.add(t.id);
    const incomplete =
      !String(t.poster_path || "").trim() ||
      !String(t.overview || "").trim() ||
      !normalizeTmdbId(t.tmdb_id) ||
      !String(t.backdrop_path || "").trim();
    if (incomplete) candidates.push(t);
  }

  let updated = 0;
  let failed = 0;
  for (let i = 0; i < candidates.length; i += 4) {
    const chunk = candidates.slice(i, i + 4);
    const resolved = await Promise.all(
      chunk.map(async (t) => {
        const pick = await resolveTmdbForTitle(t);
        if (!pick?.id) return null;
        return {
          id: t.id,
          tmdb_id: normalizeTmdbId(pick.id),
          poster_path: String(pick.poster_path || t.poster_path || "").trim() || null,
          backdrop_path: String(pick.backdrop_path || t.backdrop_path || "").trim() || null,
          vote_average: Number.isFinite(Number(pick.vote_average)) ? Number(pick.vote_average) : t.vote_average,
          vote_count: Number.isFinite(Number(pick.vote_count)) ? Number(pick.vote_count) : t.vote_count,
          overview: String(pick.overview || t.overview || "").trim() || null,
        };
      })
    );
    for (const row of resolved) {
      if (!row) {
        failed += 1;
        continue;
      }
      const u = await db
        .from("titles")
        .update({
          tmdb_id: row.tmdb_id,
          poster_path: row.poster_path,
          backdrop_path: row.backdrop_path,
          vote_average: row.vote_average,
          vote_count: row.vote_count,
          overview: row.overview,
        })
        .eq("id", row.id);
      if (u.error) failed += 1;
      else updated += 1;
    }
    await new Promise((r) => setTimeout(r, 120));
  }

  const titleIds = candidates.map((x) => x.id);
  const metadataSummary = titleIds.length
    ? await runMetadataBackfill({
        titleIds,
        forceFullRefresh: true,
        useImdbDataset: true,
        batchSize: 20,
        concurrency: 5,
      })
    : { scanned: 0, updated: 0, unchanged: 0, errors: 0 };

  return { candidates: candidates.length, updated, failed, metadataSummary };
}

async function finalMetrics() {
  const q = await db
    .from("list_items")
    .select("list_id,rank,title:titles(imdb_id,name,tmdb_id,poster_path,overview)")
    .in("list_id", ["imdb_top_250_movies", "imdb_top_100_series"]);
  if (q.error) throw q.error;
  const rows = q.data || [];
  return {
    total: rows.length,
    missingPoster: rows.filter((r) => !String(r.title?.poster_path || "").trim()).length,
    missingOverview: rows.filter((r) => !String(r.title?.overview || "").trim()).length,
    invalidTmdb: rows.filter((r) => !normalizeTmdbId(r.title?.tmdb_id)).length,
    topMoviesFirst12: rows
      .filter((r) => r.list_id === "imdb_top_250_movies")
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 12)
      .map((r) => ({ rank: r.rank, imdb_id: r.title?.imdb_id, name: r.title?.name })),
  };
}

const out = {};
out.rankFix = await applyMovieRanksCanonical();
out.tmdbCleanup = await clearInvalidTmdbIds();
out.repair = await repairTopListVisualMetadata();
out.metrics = await finalMetrics();
console.log(JSON.stringify({ ok: true, out }, null, 2));
