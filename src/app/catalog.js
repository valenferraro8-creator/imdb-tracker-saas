import { titleMatchesPerson } from "./peopleFilter.js";

/** Serverless: Cloudflare Pages (`/api/...`); en local, Vite reescribe a las mismas handlers. */
const FN = (name) => `/api/${name}`;

const CACHE_TTL_MS = 2 * 60 * 1000;

/** Clave estable para Maps de progreso: PostgREST a veces serializa bigint como number o string. */
export function progressTitleKey(raw) {
  if (raw == null) return raw;
  const n = Number(raw);
  return Number.isFinite(n) ? n : raw;
}

/** Puestos máximos del ranking (Top 250 películas y Top 250 series). */
export function catalogListMaxRank(_listId) {
  return 250;
}

function watchedDateToIso(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return `${raw}T12:00:00.000Z`;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}

/**
 * Aplica una fila `user_progress` al estado en memoria (misma semántica que loadCatalogAndProgress).
 * @param {object} state — objeto con watchedMap, watchedAtMap, personalRatingMap, personalNoteMap, episodesWatchedMap, completedSeasonsMap
 */
export function applyUserProgressRowToStateMaps(state, row) {
  if (!row || row.title_id == null) return;
  const tid = progressTitleKey(row.title_id);
  state.watchedMap.set(tid, Boolean(row.watched));
  if (row.watched && (row.watched_date || row.watched_at)) {
    const iso = watchedDateToIso(row.watched_date) || String(row.watched_at || "");
    if (iso) state.watchedAtMap.set(tid, iso);
    else state.watchedAtMap.delete(tid);
  } else {
    state.watchedAtMap.delete(tid);
  }
  if (row.personal_rating != null && Number.isFinite(Number(row.personal_rating))) {
    state.personalRatingMap.set(tid, Number(row.personal_rating));
  } else {
    state.personalRatingMap.delete(tid);
  }
  const note = String(row.personal_note || "").trim();
  if (note) state.personalNoteMap.set(tid, note);
  else state.personalNoteMap.delete(tid);
  if (row.episodes_watched != null && Number.isFinite(Number(row.episodes_watched))) {
    state.episodesWatchedMap.set(tid, Math.max(0, Math.floor(Number(row.episodes_watched))));
  } else {
    state.episodesWatchedMap.delete(tid);
  }
  const rawCs = row.completed_seasons;
  if (Array.isArray(rawCs) && rawCs.length) {
    const nums = [...new Set(rawCs.map((n) => Math.floor(Number(n))).filter((n) => Number.isFinite(n) && n > 0))].sort(
      (a, b) => a - b
    );
    if (nums.length) state.completedSeasonsMap.set(tid, nums);
    else state.completedSeasonsMap.delete(tid);
  } else {
    state.completedSeasonsMap.delete(tid);
  }
  if (!state.watchedEpisodesMap) state.watchedEpisodesMap = new Map();
  const gran = normalizeWatchedEpisodesJson(row.watched_episodes);
  if (gran && Object.keys(gran).length) state.watchedEpisodesMap.set(tid, gran);
  else state.watchedEpisodesMap.delete(tid);
}

/** Elimina progreso de un título (p. ej. DELETE en tiempo real). */
export function clearUserProgressFromStateMaps(state, titleId) {
  const tid = progressTitleKey(titleId);
  state.watchedMap.delete(tid);
  state.watchedAtMap.delete(tid);
  state.personalRatingMap.delete(tid);
  state.personalNoteMap.delete(tid);
  state.episodesWatchedMap.delete(tid);
  state.completedSeasonsMap.delete(tid);
  state.watchedEpisodesMap?.delete(tid);
}

/**
 * Actualiza Maps desde el payload de Supabase Realtime (`postgres_changes`).
 * @returns {boolean} true si se aplicó parche incremental (no hace falta refrescar todo el catálogo)
 */
export function patchStateFromRealtimeUserProgress(state, payload) {
  const uid = state.session?.user?.id;
  if (!uid) return false;
  const p = payload?.payload != null ? payload.payload : payload;
  if (!p || String(p.schema || "public") !== "public" || String(p.table || "") !== "user_progress") return false;
  const ev = String(p.eventType || "").toUpperCase();
  if (ev === "DELETE") {
    const old = p.old;
    if (old?.title_id == null) return false;
    if (old.user_id != null && String(old.user_id) !== String(uid)) return false;
    clearUserProgressFromStateMaps(state, old.title_id);
    return true;
  }
  if (ev === "INSERT" || ev === "UPDATE") {
    const row = p.new;
    if (!row?.title_id) return false;
    if (String(row.user_id) !== String(uid)) return false;
    applyUserProgressRowToStateMaps(state, row);
    return true;
  }
  return false;
}

/**
 * Lista del usuario + progreso (`user_progress`): títulos ordenados y Maps paralelos a los de `state` en `main.js`.
 *
 * @param {object} opts
 * @param {object} opts.supabase — cliente Supabase
 * @param {string} opts.ownerId — dueño de la lista (UUID)
 * @param {string} opts.listId — id de lista (p. ej. `imdb_top_250_movies`)
 * @param {object|null} opts.session — sesión auth del viewer (para migración legacy)
 * @param {boolean} [opts.isPublicView]
 * @param {function} [opts.onLegacyMigration]
 */
export async function loadCatalogAndProgress({
  supabase,
  ownerId,
  listId,
  session,
  isPublicView,
  onLegacyMigration,
}) {
  const cacheKey = getCacheKey(ownerId, listId);
  const cached = readCache(cacheKey);

  const listResponse = await supabase
    .from("list_items")
    .select("rank,title:titles(id,imdb_id,name,title_i18n,release_year,poster_path,title_type,vote_average,vote_count,overview,overview_i18n,genres,runtime_minutes,seasons_count,episodes_count,series_status,trailer_key,watch_providers_ar,tmdb_id,backdrop_path)")
    .eq("list_id", listId)
    .order("rank", { ascending: true });

  let responseData = listResponse.data;
  if (listResponse.error && String(listResponse.error.message || "").includes("column")) {
    const fallback = await supabase
      .from("list_items")
      .select("rank,title:titles(id,imdb_id,name,release_year,poster_path,title_type,tmdb_id)")
      .eq("list_id", listId)
      .order("rank", { ascending: true });
    if (fallback.error) throw fallback.error;
    responseData = fallback.data;
  } else if (listResponse.error) {
    throw listResponse.error;
  }

  const titles = (responseData || [])
    .filter((x) => x.title)
    .map((x) => ({ rank: x.rank, ...x.title }));

  if (!titles.length) {
    return {
      titles: [],
      watchedMap: new Map(),
      watchedAtMap: new Map(),
      personalRatingMap: new Map(),
      personalNoteMap: new Map(),
      episodesWatchedMap: new Map(),
      completedSeasonsMap: new Map(),
      watchedEpisodesMap: new Map(),
      cached,
    };
  }

  const ids = titles.map((x) => x.id);

  /** Evita URLs demasiado largas y peticiones colgadas con `.in()` muy grande. */
  const PROGRESS_CHUNK = 90;
  async function fetchProgressRows(selectStr) {
    const merged = [];
    for (let i = 0; i < ids.length; i += PROGRESS_CHUNK) {
      const slice = ids.slice(i, i + PROGRESS_CHUNK);
      const res = await supabase
        .from("user_progress")
        .select(selectStr)
        .eq("user_id", ownerId)
        .in("title_id", slice);
      if (res.error) return { error: res.error, data: null };
      merged.push(...(res.data || []));
    }
    return { error: null, data: merged };
  }

  let progressResponse = await fetchProgressRows(
    "title_id,watched,watched_at,watched_date,personal_rating,personal_note,episodes_watched,completed_seasons,watched_episodes"
  );
  if (progressResponse.error && String(progressResponse.error.message || "").includes("column")) {
    progressResponse = await fetchProgressRows(
      "title_id,watched,watched_at,watched_date,personal_rating,personal_note,episodes_watched,completed_seasons"
    );
  }
  if (progressResponse.error && String(progressResponse.error.message || "").includes("column")) {
    progressResponse = await fetchProgressRows(
      "title_id,watched,watched_at,personal_rating,personal_note,episodes_watched"
    );
  }
  if (progressResponse.error && String(progressResponse.error.message || "").includes("column")) {
    progressResponse = await fetchProgressRows("title_id,watched,watched_at,personal_rating,personal_note");
  }
  if (progressResponse.error && String(progressResponse.error.message || "").includes("column")) {
    progressResponse = await fetchProgressRows("title_id,watched,watched_at,personal_rating");
  }
  if (progressResponse.error) throw progressResponse.error;
  const progressData = progressResponse.data || [];
  const watchedMap = new Map(progressData.map((r) => [progressTitleKey(r.title_id), r.watched]));
  const watchedAtMap = new Map(
    progressData
      .filter((r) => r.watched && (r.watched_date || r.watched_at))
      .map((r) => [progressTitleKey(r.title_id), watchedDateToIso(r.watched_date) || String(r.watched_at || "")])
      .filter(([, value]) => Boolean(value))
  );
  const personalRatingMap = new Map(
    progressData
      .filter((r) => r.personal_rating != null)
      .map((r) => [progressTitleKey(r.title_id), Number(r.personal_rating)])
  );
  const personalNoteMap = new Map(
    progressData
      .map((r) => [progressTitleKey(r.title_id), String(r.personal_note || "").trim()])
      .filter(([, note]) => Boolean(note))
  );
  const episodesWatchedMap = new Map(
    progressData
      .filter((r) => r.episodes_watched != null && Number.isFinite(Number(r.episodes_watched)))
      .map((r) => [progressTitleKey(r.title_id), Math.max(0, Math.floor(Number(r.episodes_watched)))])
  );
  const completedSeasonsMap = new Map();
  for (const r of progressData) {
    const raw = r.completed_seasons;
    if (Array.isArray(raw) && raw.length) {
      const nums = [...new Set(raw.map((n) => Math.floor(Number(n))).filter((n) => Number.isFinite(n) && n > 0))].sort(
        (a, b) => a - b
      );
      if (nums.length) completedSeasonsMap.set(progressTitleKey(r.title_id), nums);
    }
  }
  const watchedEpisodesMap = new Map();
  for (const r of progressData) {
    const gran = normalizeWatchedEpisodesJson(r.watched_episodes);
    if (gran && Object.keys(gran).length) watchedEpisodesMap.set(progressTitleKey(r.title_id), gran);
  }

  if (!isPublicView && session) {
    await onLegacyMigration({ titles, watchedMap, ownerId, listId });
  }

  writeCache(cacheKey, {
    titles,
    watchedEntries: [...watchedMap.entries()],
    watchedAtEntries: [...watchedAtMap.entries()],
    personalRatingEntries: [...personalRatingMap.entries()],
    personalNoteEntries: [...personalNoteMap.entries()],
    episodesWatchedEntries: [...episodesWatchedMap.entries()],
    completedSeasonsEntries: [...completedSeasonsMap.entries()],
    watchedEpisodesEntries: [...watchedEpisodesMap.entries()],
  });

  return {
    titles,
    watchedMap,
    watchedAtMap,
    personalRatingMap,
    personalNoteMap,
    episodesWatchedMap,
    completedSeasonsMap,
    watchedEpisodesMap,
    cached,
  };
}

export async function loadLatestSync({ supabase, listId }) {
  const syncRes = await supabase
    .from("sync_runs")
    .select("source,status,started_at")
    .eq("list_id", listId)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return syncRes.error ? null : syncRes.data;
}

export async function triggerAdminRankingSync({ accessToken, timeoutMs = 120000 }) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), Math.max(3000, Number(timeoutMs) || 65000));
  try {
    const res = await fetch(FN("admin-sync-rankings"), {
      method: "POST",
      headers: {
        authorization: `Bearer ${String(accessToken || "").trim()}`,
      },
      signal: controller.signal,
    });
    const payload = await res.json().catch(() => ({}));
    return { ok: res.ok && payload?.ok, status: res.status, payload };
  } catch (error) {
    if (error?.name === "AbortError") {
      return { ok: false, status: 408, payload: { ok: false, error: "timeout" } };
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function triggerAdminMetadataBackfillChunk({ accessToken, titleIds, timeoutMs = 120000 }) {
  const ids = [...new Set((titleIds || []).map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0))];
  if (!ids.length) return { ok: true, status: 200, payload: { ok: true, summary: { updated: 0, errors: 0 } } };
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), Math.max(3000, Number(timeoutMs) || 120000));
  try {
    const query = new URLSearchParams({ ids: ids.join(",") });
    const res = await fetch(`${FN("admin-backfill-metadata")}?${query.toString()}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${String(accessToken || "").trim()}`,
      },
      signal: controller.signal,
    });
    const payload = await res.json().catch(() => ({}));
    return { ok: res.ok && payload?.ok, status: res.status, payload };
  } catch (error) {
    if (error?.name === "AbortError") {
      return { ok: false, status: 408, payload: { ok: false, error: "timeout" } };
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function triggerAdminImportImdbSnapshot({ accessToken, snapshot, timeoutMs = 120000 }) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), Math.max(3000, Number(timeoutMs) || 120000));
  try {
    const res = await fetch(FN("admin-import-imdb-snapshot"), {
      method: "POST",
      headers: {
        authorization: `Bearer ${String(accessToken || "").trim()}`,
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(snapshot || {}),
      signal: controller.signal,
    });
    const payload = await res.json().catch(() => ({}));
    return { ok: res.ok && payload?.ok, status: res.status, payload };
  } catch (error) {
    if (error?.name === "AbortError") {
      return { ok: false, status: 408, payload: { ok: false, error: "timeout" } };
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function triggerAdminRepairCatalogMetadata({ accessToken, timeoutMs = 180000 }) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), Math.max(3000, Number(timeoutMs) || 180000));
  try {
    const res = await fetch(FN("admin-repair-catalog-metadata"), {
      method: "POST",
      headers: {
        authorization: `Bearer ${String(accessToken || "").trim()}`,
      },
      signal: controller.signal,
    });
    const payload = await res.json().catch(() => ({}));
    return { ok: res.ok && payload?.ok, status: res.status, payload };
  } catch (error) {
    if (error?.name === "AbortError") {
      return { ok: false, status: 408, payload: { ok: false, error: "timeout" } };
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function triggerAdminCatalogAudit({ accessToken, timeoutMs = 45000 }) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), Math.max(3000, Number(timeoutMs) || 45000));
  try {
    const res = await fetch(FN("admin-audit-catalog"), {
      method: "POST",
      headers: {
        authorization: `Bearer ${String(accessToken || "").trim()}`,
      },
      signal: controller.signal,
    });
    const payload = await res.json().catch(() => ({}));
    return { ok: res.ok && payload?.ok, status: res.status, payload };
  } catch (error) {
    if (error?.name === "AbortError") {
      return { ok: false, status: 408, payload: { ok: false, error: "timeout" } };
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function triggerAdminRehydrateEmptyTitles({ accessToken, timeoutMs = 180000 }) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), Math.max(3000, Number(timeoutMs) || 180000));
  try {
    const res = await fetch(FN("admin-rehydrate-empty-titles"), {
      method: "POST",
      headers: {
        authorization: `Bearer ${String(accessToken || "").trim()}`,
      },
      signal: controller.signal,
    });
    const payload = await res.json().catch(() => ({}));
    return { ok: res.ok && payload?.ok, status: res.status, payload };
  } catch (error) {
    if (error?.name === "AbortError") {
      return { ok: false, status: 408, payload: { ok: false, error: "timeout" } };
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function buildPublicImdbSnapshot({ timeoutMs = 30000 } = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), Math.max(3000, Number(timeoutMs) || 30000));
  const extractId = (value) => String(value || "").match(/tt\d{7,9}/)?.[0] || null;
  try {
    const [moviesRes, seriesRes] = await Promise.all([
      fetch("https://raw.githubusercontent.com/toedter/movies-demo/master/backend/src/main/resources/static/movie-data/movies-250.json", {
        signal: controller.signal,
      }),
      fetch("https://raw.githubusercontent.com/crazyuploader/IMDb_Top_50/main/data/top250/shows.json", { signal: controller.signal }),
    ]);
    if (!moviesRes.ok || !seriesRes.ok) {
      return {
        ok: false,
        error: `public snapshot source failed (${moviesRes.status}/${seriesRes.status})`,
      };
    }
    const [moviesRawPayload, seriesRaw] = await Promise.all([moviesRes.json(), seriesRes.json()]);
    const moviesRaw = Array.isArray(moviesRawPayload?.movies) ? moviesRawPayload.movies : [];

    const movies = moviesRaw
      .map((m, idx) => ({
        rank: Number(m?.rank) || idx + 1,
        imdb_id: extractId(m?.imdbID || m?.id || m?.url),
        name: String(m?.Title || m?.name || m?.title || "").trim(),
        release_year: Number(String(m?.Year || m?.year || "").slice(0, 4)) || null,
      }))
      .filter((x) => x.imdb_id && x.name)
      .sort((a, b) => a.rank - b.rank)
      .map((x, idx) => ({ ...x, rank: idx + 1 }))
      .slice(0, 250);

    const series = (Array.isArray(seriesRaw) ? seriesRaw : [])
      .map((s, idx) => ({
        rank: idx + 1,
        imdb_id: extractId(s?.["Show Link"] || s?.url),
        name: String(s?.["Show Name"] || s?.name || s?.title || "").trim(),
        release_year: null,
      }))
      .filter((x) => x.imdb_id && x.name)
      .slice(0, 250);

    if (movies.length < 200 || series.length < 80) {
      return {
        ok: false,
        error: `public snapshot too short (${movies.length} movies / ${series.length} series)`,
      };
    }
    return {
      ok: true,
      snapshot: {
        imdb_top_250_movies: movies,
        imdb_top_100_series: series,
        generated_at: new Date().toISOString(),
        source: "public_github_snapshot",
      },
    };
  } catch (error) {
    if (error?.name === "AbortError") return { ok: false, error: "timeout" };
    return { ok: false, error: String(error?.message || error) };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function loadTopTierCandidates({ supabase, ownerId }) {
  let progressResponse = await supabase
    .from("user_progress")
    .select(
      "title_id,watched,watched_at,personal_rating,personal_note,title:titles(id,imdb_id,name,title_i18n,release_year,poster_path,title_type,vote_average,overview,overview_i18n,genres)"
    )
    .eq("user_id", ownerId)
    .eq("watched", true)
    .not("personal_rating", "is", null)
    .order("title_id", { ascending: true });

  if (progressResponse.error && String(progressResponse.error.message || "").includes("column")) {
    progressResponse = await supabase
      .from("user_progress")
      .select(
        "title_id,watched,personal_rating,title:titles(id,imdb_id,name,title_i18n,release_year,poster_path,title_type,vote_average,overview,overview_i18n,genres)"
      )
      .eq("user_id", ownerId)
      .eq("watched", true)
      .not("personal_rating", "is", null)
      .order("title_id", { ascending: true });
  }

  if (progressResponse.error) throw progressResponse.error;

  return (progressResponse.data || [])
    .filter((row) => row?.title && row?.personal_rating != null)
    .map((row) => ({
      ...row.title,
      watched: Boolean(row.watched),
      watched_at: row.watched_at ? String(row.watched_at) : "",
      personal_rating: Number(row.personal_rating),
      personal_note: String(row.personal_note || "").trim(),
    }));
}

export async function loadActivityInteractions({ supabase, viewerUserId, titleIds }) {
  if (!Array.isArray(titleIds) || !titleIds.length) {
    return { likesByViewer: new Set(), commentsByTitle: new Map(), countsByTitle: new Map() };
  }
  const { data, error } = await supabase
    .from("activity_interactions")
    .select("id,user_id,title_id,interaction_type,comment_text,created_at")
    .in("title_id", titleIds)
    .order("created_at", { ascending: false });
  if (error) throw error;

  const likesByViewer = new Set();
  const commentsByTitle = new Map();
  const countsByTitle = new Map();
  const userIds = [...new Set((data || []).map((row) => row.user_id).filter(Boolean))];
  const authorMap = await loadAuthorMap({ supabase, userIds });

  for (const row of data || []) {
    const prevCounts = countsByTitle.get(row.title_id) || { likes: 0, comments: 0 };
    if (row.interaction_type === "like") {
      prevCounts.likes += 1;
      if (viewerUserId && row.user_id === viewerUserId) likesByViewer.add(row.title_id);
      countsByTitle.set(row.title_id, prevCounts);
      continue;
    }
    if (row.interaction_type === "comment") {
      prevCounts.comments += 1;
      countsByTitle.set(row.title_id, prevCounts);
      const prev = commentsByTitle.get(row.title_id) || [];
      prev.push({
        id: row.id,
        user_id: row.user_id,
        author_initials: authorMap.get(row.user_id) || "U",
        text: String(row.comment_text || "").trim(),
        created_at: row.created_at,
        can_delete: Boolean(viewerUserId && row.user_id === viewerUserId),
      });
      commentsByTitle.set(row.title_id, prev);
    }
  }
  return { likesByViewer, commentsByTitle, countsByTitle };
}

export async function toggleActivityLike({ supabase, session, titleId, liked }) {
  if (liked) {
    const { error } = await supabase
      .from("activity_interactions")
      .delete()
      .eq("user_id", session.user.id)
      .eq("title_id", titleId)
      .eq("interaction_type", "like");
    return { error };
  }
  const { error } = await supabase
    .from("activity_interactions")
    .insert({
      user_id: session.user.id,
      title_id: titleId,
      interaction_type: "like",
    });
  if (error && String(error.code || "") === "23505") return { error: null };
  return { error };
}

export async function addActivityComment({ supabase, session, titleId, commentText }) {
  const text = String(commentText || "").trim();
  if (!text) return { error: new Error("Empty comment") };
  const { data, error } = await supabase
    .from("activity_interactions")
    .insert({
      user_id: session.user.id,
      title_id: titleId,
      interaction_type: "comment",
      comment_text: text,
    })
    .select("id,title_id,interaction_type,comment_text,created_at")
    .single();
  return { data, error };
}

export async function deleteActivityComment({ supabase, session, commentId }) {
  const { error } = await supabase
    .from("activity_interactions")
    .delete()
    .eq("id", commentId)
    .eq("user_id", session.user.id)
    .eq("interaction_type", "comment");
  return { error };
}

async function loadAuthorMap({ supabase, userIds }) {
  const map = new Map();
  if (!Array.isArray(userIds) || !userIds.length) return map;
  const { data, error } = await supabase
    .from("profiles")
    .select("id,username,email")
    .in("id", userIds);
  if (error) return map;
  for (const row of data || []) {
    map.set(row.id, makeInitials(row.username || row.email || ""));
  }
  return map;
}

function makeInitials(value) {
  const clean = String(value || "").trim();
  if (!clean) return "U";
  const normalized = clean
    .replace(/@.*$/, "")
    .replace(/[_\-.]+/g, " ")
    .trim();
  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase();
  const token = words[0] || normalized;
  const letters = token.replace(/[^A-Za-z0-9]/g, "");
  if (letters.length >= 2) return `${letters[0]}${letters[1]}`.toUpperCase();
  return letters.slice(0, 1).toUpperCase() || "U";
}

export function getVisibleItems({
  titles,
  watchedMap,
  personalRatingMap,
  filter,
  query,
  selectedGenre,
  sort,
  selectedPeopleIds,
}) {
  let list = [...titles];
  if (query) {
    const q = String(query).toLowerCase();
    list = list.filter((m) => String(m?.name ?? "").toLowerCase().includes(q));
  }
  if (filter === "watched") list = list.filter((m) => watchedMap.get(progressTitleKey(m.id)));
  else if (filter === "unwatched") list = list.filter((m) => !watchedMap.get(progressTitleKey(m.id)));
  else if (filter === "watched-unrated") {
    const prMap = personalRatingMap || new Map();
    list = list.filter((m) => {
      const pk = progressTitleKey(m.id);
      if (!watchedMap.get(pk)) return false;
      const pr = prMap.get(pk);
      return pr == null || !Number.isFinite(Number(pr));
    });
  }
  if (selectedGenre && selectedGenre !== "all") {
    list = list.filter((m) => {
      const genres = Array.isArray(m.genres) ? m.genres : [];
      return genres.some((genre) => String(genre || "").trim() === selectedGenre);
    });
  }
  if (Array.isArray(selectedPeopleIds) && selectedPeopleIds.length) {
    list = list.filter((m) => selectedPeopleIds.every((pid) => titleMatchesPerson(m, pid)));
  }

  list.sort((a, b) => {
    if (sort === "rank-desc") return b.rank - a.rank;
    if (sort === "year-desc") return (b.release_year || 0) - (a.release_year || 0);
    if (sort === "year-asc") return (a.release_year || 0) - (b.release_year || 0);
    if (sort === "title-asc") return String(a?.name ?? "").localeCompare(String(b?.name ?? ""));
    if (sort === "rating-desc") return (b.vote_average || 0) - (a.vote_average || 0);
    return a.rank - b.rank;
  });
  return list;
}

export function getAvailableGenres(titles) {
  const genres = new Set();
  for (const title of titles || []) {
    const list = Array.isArray(title?.genres) ? title.genres : [];
    for (const genre of list) {
      const clean = String(genre || "").trim();
      if (clean) genres.add(clean);
    }
  }
  return [...genres].sort((a, b) => a.localeCompare(b));
}

async function upsertUserProgressWithOptionalWatchedDate({ supabase, row }) {
  let query = await supabase.from("user_progress").upsert(row);
  if (!query.error || !String(query.error.message || "").includes("watched_date")) return query;
  const fallback = { ...row };
  delete fallback.watched_date;
  query = await supabase.from("user_progress").upsert(fallback);
  return query;
}

/** Actualiza solo fecha vista sin tocar rating/nota; no marca como visto si no hay fila. */
export async function saveWatchedDateOnly({ supabase, session, titleId, watchedDateIso, watchedDateInput }) {
  const patch = {
    watched_at: watchedDateIso || new Date().toISOString(),
    watched_date: watchedDateInput || null,
  };
  let res = await supabase
    .from("user_progress")
    .update(patch)
    .eq("user_id", session.user.id)
    .eq("title_id", titleId)
    .eq("watched", true);
  if (res.error && String(res.error.message || "").includes("watched_date")) {
    const { watched_date, ...rest } = patch;
    res = await supabase.from("user_progress").update(rest).eq("user_id", session.user.id).eq("title_id", titleId).eq("watched", true);
  }
  return res;
}

export async function toggleWatched({
  supabase,
  session,
  watchedMap,
  personalRatingMap,
  titleId,
  watchedDateIso,
  watchedDateInput,
  seriesProgress = null,
}) {
  const tid = progressTitleKey(titleId);
  const watched = Boolean(watchedMap.get(tid));
  if (watched) watchedMap.delete(tid);
  else watchedMap.set(tid, true);
  if (watched) personalRatingMap?.delete(tid);

  const markRow =
    seriesProgress &&
    (seriesProgress.episodesWatched != null || seriesProgress.completedSeasons !== undefined);
  const { error } = watched
    ? await supabase
        .from("user_progress")
        .delete()
        .eq("user_id", session.user.id)
        .eq("title_id", tid)
    : await upsertUserProgressWithOptionalWatchedDate({
        supabase,
        row: {
          user_id: session.user.id,
          title_id: tid,
          watched: true,
          watched_at: watchedDateIso || new Date().toISOString(),
          watched_date: watchedDateInput || null,
          ...(markRow && seriesProgress.episodesWatched != null && Number.isFinite(Number(seriesProgress.episodesWatched))
            ? { episodes_watched: Math.max(0, Math.floor(Number(seriesProgress.episodesWatched))) }
            : {}),
          ...(markRow && seriesProgress.completedSeasons !== undefined
            ? {
                completed_seasons:
                  seriesProgress.completedSeasons == null ||
                  !Array.isArray(seriesProgress.completedSeasons) ||
                  seriesProgress.completedSeasons.length === 0
                    ? null
                    : [...new Set(seriesProgress.completedSeasons.map((n) => Math.floor(Number(n))).filter((n) => Number.isFinite(n) && n > 0))].sort(
                        (a, b) => a - b
                      ),
              }
            : {}),
          ...(markRow ? { watched_episodes: null } : {}),
        },
      });
  if (error) {
    // Revert optimistic update if persistence fails.
    if (watched) watchedMap.set(tid, true);
    else watchedMap.delete(tid);
  }
  return { error };
}

export async function savePersonalNote({ supabase, session, titleId, note }) {
  const value = String(note || "").trim();
  const { error } = await supabase
    .from("user_progress")
    .upsert({
      user_id: session.user.id,
      title_id: titleId,
      watched: true,
      watched_at: new Date().toISOString(),
      personal_note: value || null,
    });
  return { error };
}

export async function savePersonalRating({ supabase, session, titleId, rating10 }) {
  const safe = Number(rating10);
  if (!Number.isFinite(safe)) {
    return { error: new Error("Invalid rating value") };
  }
  const value = Math.max(0.1, Math.min(10, Math.round(safe * 10) / 10));
  const { error } = await supabase
    .from("user_progress")
    .upsert({
      user_id: session.user.id,
      title_id: titleId,
      watched: true,
      watched_at: new Date().toISOString(),
      personal_rating: value,
    });
  return { error };
}

/**
 * Índice de temporada TMDb / APIs (`season_number`, `season`, camelCase).
 * Misma regla en catálogo, barra de progreso y UI (checkboxes / dropdown).
 */
export function seasonRowIndex(s) {
  if (s == null || typeof s !== "object") return NaN;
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

/**
 * Descarta temporada 0 (TMDb "Specials"). No debe guardarse ni mostrarse.
 * Criterio: índice de temporada estrictamente > 0.
 */
export function stripSeasonZeroSeasons(seasons) {
  if (!Array.isArray(seasons)) return [];
  return seasons.filter((s) => {
    if (s == null || typeof s !== "object") return false;
    const n = seasonRowIndex(s);
    return Number.isFinite(n) && n > 0;
  });
}

/** Tras cargar catálogo o fusionar créditos: ningún título serie lleva S0 en memoria. */
export function stripSeasonsFromTitlesArray(titles) {
  return (titles || []).map((t) => {
    if (!t || t.title_type !== "series" || !Array.isArray(t.seasons)) return t;
    return { ...t, seasons: stripSeasonZeroSeasons(t.seasons) };
  });
}

/**
 * Temporadas que cuentan para progreso y listas: sin TMDb season 0 ("Specials").
 */
export function regularSeasonsList(title) {
  return stripSeasonZeroSeasons(Array.isArray(title?.seasons) ? title.seasons : []);
}

/** Suma episodios de las temporadas marcadas (por season_number). */
export function sumEpisodesForCompletedSeasons(title, seasonNumbers) {
  const set = new Set((seasonNumbers || []).map((n) => Number(n)));
  const seasons = regularSeasonsList(title);
  let sum = 0;
  for (const s of seasons) {
    const idx = seasonRowIndex(s);
    if (Number.isFinite(idx) && set.has(idx)) sum += Number(s.episode_count) || 0;
  }
  return sum;
}

/**
 * Total de episodios para UI y reglas "visto completo": máximo entre `episodes_count` de TMDb
 * y la suma por temporadas regulares (sin S0).
 */
export function getTotalEpisodesForSeries(title) {
  const seasons = regularSeasonsList(title);
  let sumSeasons = 0;
  for (const s of seasons) sumSeasons += Number(s.episode_count) || 0;
  const meta =
    Number.isFinite(Number(title?.episodes_count)) && Number(title.episodes_count) > 0
      ? Math.floor(Number(title.episodes_count))
      : 0;
  if (sumSeasons > 0) return Math.max(meta, sumSeasons);
  return meta;
}

/** Normaliza JSON de episodios vistos: `{ "1": [1,2], "2": [1] }` (solo temporadas > 0). */
export function normalizeWatchedEpisodesJson(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const sn = Math.floor(Number(k));
    if (!Number.isFinite(sn) || sn <= 0) continue;
    if (!Array.isArray(v)) continue;
    const nums = [...new Set(v.map((x) => Math.floor(Number(x))).filter((n) => Number.isFinite(n) && n > 0))].sort(
      (a, b) => a - b
    );
    if (nums.length) out[String(sn)] = nums;
  }
  return Object.keys(out).length ? out : null;
}

/** Cuenta episodios marcados según metadatos de temporadas (respeta episode_count por temporada). */
export function countWatchedFromGranular(title, watchedEpisodes) {
  if (!watchedEpisodes || typeof watchedEpisodes !== "object") return 0;
  const seasons = regularSeasonsList(title);
  let sum = 0;
  for (const s of seasons) {
    const sn = seasonRowIndex(s);
    if (!Number.isFinite(sn) || sn <= 0) continue;
    const maxEp = Math.max(0, Math.floor(Number(s.episode_count) || 0));
    if (!maxEp) continue;
    const arr = watchedEpisodes[String(sn)] ?? watchedEpisodes[sn];
    if (!Array.isArray(arr)) continue;
    const set = new Set(arr.map((x) => Math.floor(Number(x))).filter((n) => Number.isFinite(n) && n > 0));
    for (let e = 1; e <= maxEp; e++) {
      if (set.has(e)) sum++;
    }
  }
  return sum;
}

/**
 * Progreso completo para series: todas las temporadas conocidas marcadas (modo checkboxes)
 * o episodios vistos >= total (modo manual o sin desglose por temporada).
 */
export function isSeriesFullyWatched(title, { completedSeasons, episodesWatched, watchedEpisodes } = {}) {
  if (title?.title_type !== "series") return true;
  const totalEp = getTotalEpisodesForSeries(title);
  const granular = normalizeWatchedEpisodesJson(watchedEpisodes);
  if (granular && Object.keys(granular).length > 0) {
    const c = countWatchedFromGranular(title, granular);
    return totalEp > 0 && c >= totalEp;
  }
  const ep =
    episodesWatched != null && Number.isFinite(Number(episodesWatched))
      ? Math.max(0, Math.floor(Number(episodesWatched)))
      : 0;
  const seasons = regularSeasonsList(title);
  const hasSeasonSelection = Array.isArray(completedSeasons) && completedSeasons.length > 0;

  if (hasSeasonSelection && seasons.length > 0) {
    const need = new Set(
      seasons.map((s) => seasonRowIndex(s)).filter((n) => Number.isFinite(n) && n > 0)
    );
    const got = new Set(
      completedSeasons.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0)
    );
    if (need.size === 0) return totalEp > 0 ? ep >= totalEp : false;
    if (need.size !== got.size) return false;
    for (const n of need) {
      if (!got.has(n)) return false;
    }
    if (totalEp > 0) {
      const sum = sumEpisodesForCompletedSeasons(title, [...got]);
      return Math.min(totalEp, sum) >= totalEp;
    }
    return true;
  }

  if (totalEp > 0) return ep >= totalEp;
  return false;
}

/**
 * Al marcar la serie como vista desde el toggle: rellenar temporadas/episodios al máximo según metadatos.
 */
export function getFullSeriesProgressForMarkWatched(title) {
  if (title?.title_type !== "series") return null;
  const seasons = regularSeasonsList(title);
  const totalEp = getTotalEpisodesForSeries(title);
  if (seasons.length) {
    const nums = [...new Set(seasons.map((s) => seasonRowIndex(s)).filter((n) => Number.isFinite(n) && n > 0))].sort(
      (a, b) => a - b
    );
    let sum = sumEpisodesForCompletedSeasons(title, nums);
    if (totalEp > 0) sum = Math.min(totalEp, sum);
    return { completedSeasons: nums, episodesWatched: sum };
  }
  if (totalEp > 0) return { completedSeasons: null, episodesWatched: totalEp };
  return null;
}

/** Serie marcada como vista en BD pero sin episodios/temporadas en cliente — rellenar desde metadatos. */
export function needsWatchedSeriesProgressBackfill(title, state) {
  const pk = progressTitleKey(title?.id);
  if (title?.title_type !== "series" || !state?.watchedMap?.get(pk)) return false;
  if (state.watchedEpisodesMap?.has(pk)) return false;
  if (state.episodesWatchedMap?.has(pk) || state.completedSeasonsMap?.has(pk)) return false;
  return getFullSeriesProgressForMarkWatched(title) != null;
}

/**
 * @param {object} opts
 * @param {object} [opts.title] — Metadatos del título (temporadas/episodios) para calcular `watched` según progreso completo.
 * @param {number|null|undefined} opts.completedSeasons — `null` borra el seguimiento por temporadas (modo manual).
 * @param {object|null|undefined} opts.watchedEpisodes — desglose por episodio; `null` borra y vuelve a modo manual/temporadas.
 */
export async function saveSeriesProgress({
  supabase,
  session,
  titleId,
  title,
  episodesWatched,
  completedSeasons,
  watchedEpisodes,
  watchedDateIso,
  watchedDateInput,
}) {
  const row = {
    user_id: session.user.id,
    title_id: titleId,
    watched_at: watchedDateIso || new Date().toISOString(),
    watched_date: watchedDateInput || null,
  };
  let resolvedEp = undefined;
  if (episodesWatched != null) {
    resolvedEp = Math.max(0, Math.floor(Number(episodesWatched)));
    row.episodes_watched = resolvedEp;
  }
  let resolvedCompleted = undefined;
  if (completedSeasons !== undefined) {
    resolvedCompleted =
      completedSeasons == null || !Array.isArray(completedSeasons) || completedSeasons.length === 0
        ? null
        : [...new Set(completedSeasons.map((n) => Math.floor(Number(n))).filter((n) => Number.isFinite(n) && n > 0))].sort(
            (a, b) => a - b
          );
    row.completed_seasons = resolvedCompleted;
  }
  let resolvedGranular = undefined;
  if (watchedEpisodes !== undefined) {
    resolvedGranular = watchedEpisodes === null ? null : normalizeWatchedEpisodesJson(watchedEpisodes);
    row.watched_episodes = resolvedGranular;
  }
  const watchedFlag =
    title && title.title_type === "series"
      ? isSeriesFullyWatched(title, {
          completedSeasons: resolvedCompleted === undefined ? null : resolvedCompleted,
          episodesWatched: resolvedEp,
          watchedEpisodes: resolvedGranular === undefined ? undefined : resolvedGranular,
        })
      : true;
  row.watched = watchedFlag;
  const { error } = await upsertUserProgressWithOptionalWatchedDate({ supabase, row });
  return { error, watched: watchedFlag };
}

export async function saveEpisodesWatched({ supabase, session, titleId, title, episodesWatched, watchedDateIso, watchedDateInput }) {
  return saveSeriesProgress({
    supabase,
    session,
    titleId,
    title,
    episodesWatched,
    completedSeasons: null,
    watchedEpisodes: null,
    watchedDateIso,
    watchedDateInput,
  });
}

export async function markVisible({ supabase, session, ids, watchedMap, value }) {
  const normIds = ids.map((id) => progressTitleKey(id));
  if (value) {
    const rows = normIds.map((id) => ({
      user_id: session.user.id,
      title_id: id,
      watched: true,
      watched_at: new Date().toISOString(),
    }));
    await supabase.from("user_progress").upsert(rows);
    normIds.forEach((id) => watchedMap.set(id, true));
  } else {
    await supabase.from("user_progress").delete().eq("user_id", session.user.id).in("title_id", normIds);
    normIds.forEach((id) => watchedMap.delete(id));
  }
}

export async function migrateLegacyStorageOnce({ supabase, session, titles, listId }) {
  const key = `legacy-migrated:${session.user.id}:${listId}`;
  if (localStorage.getItem(key) === "1") return;
  let legacyWatched = [];
  try {
    legacyWatched = JSON.parse(localStorage.getItem("watched") || "[]");
  } catch {
    localStorage.setItem(key, "1");
    return;
  }
  if (!Array.isArray(legacyWatched) || !legacyWatched.length) {
    localStorage.setItem(key, "1");
    return;
  }
  const byImdb = new Map(titles.map((t) => [t.imdb_id, t.id]));
  const rows = legacyWatched
    .map((imdb) => byImdb.get(imdb))
    .filter(Boolean)
    .map((titleId) => ({
      user_id: session.user.id,
      title_id: titleId,
      watched: true,
      watched_at: new Date().toISOString(),
    }));
  if (rows.length) await supabase.from("user_progress").upsert(rows);
  localStorage.setItem(key, "1");
}

export function setupRealtime({ supabase, userId, onChange }) {
  return supabase
    .channel(`progress:${userId}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "user_progress", filter: `user_id=eq.${userId}` },
      onChange
    )
    .subscribe();
}

export function teardownRealtime({ supabase, channel }) {
  if (channel) supabase.removeChannel(channel);
}

/** Títulos con tmdb_id que aún no tienen director ni cast_top (tras merge de caché local). */
export function titlesMissingCredits(titles) {
  return (titles || []).filter(
    (t) =>
      t &&
      t.tmdb_id != null &&
      String(t.tmdb_id).trim() !== "" &&
      !(t.director_name || (Array.isArray(t.cast_top) && t.cast_top.length))
  );
}

function mapTvSeasonsList(seasons) {
  if (!Array.isArray(seasons)) return [];
  const mapped = seasons
    .filter((s) => s != null && (s.season_number != null || s.season != null))
    .map((s) => {
      const sn = seasonRowIndex(s);
      return {
        season_number: Number.isFinite(sn) ? sn : 0,
        name: String(s.name || "").trim() || `Season ${s.season_number ?? s.season ?? ""}`,
        episode_count: Number.isFinite(Number(s.episode_count)) ? Math.max(0, Math.floor(Number(s.episode_count))) : 0,
      };
    });
  return stripSeasonZeroSeasons(mapped).sort((a, b) => a.season_number - b.season_number);
}

/** Detalle TV desde TMDb (temporadas + conteos). Requiere VITE_TMDB_API_KEY. */
export async function fetchTmdbTvDetailClient({ tmdbId }) {
  const key = import.meta.env.VITE_TMDB_API_KEY;
  if (!key || tmdbId == null || tmdbId === "") return null;
  const id = String(tmdbId).trim();
  if (!id) return null;
  try {
    const url = `https://api.themoviedb.org/3/tv/${encodeURIComponent(id)}?api_key=${encodeURIComponent(key)}&language=en-US`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const d = await res.json();
    return {
      seasons: mapTvSeasonsList(d.seasons),
      seasons_count: Number.isFinite(Number(d.number_of_seasons)) ? Math.floor(Number(d.number_of_seasons)) : null,
      episodes_count: Number.isFinite(Number(d.number_of_episodes)) ? Math.floor(Number(d.number_of_episodes)) : null,
      series_status: d.status ? String(d.status) : null,
    };
  } catch {
    return null;
  }
}

export async function fetchTmdbCreditsClient({ tmdbId, titleType }) {
  const key = import.meta.env.VITE_TMDB_API_KEY;
  if (!key || tmdbId == null || tmdbId === "") return null;
  const type = titleType === "series" ? "tv" : "movie";
  const id = String(tmdbId).trim();
  if (!id) return null;
  try {
    const url = `https://api.themoviedb.org/3/${type}/${encodeURIComponent(id)}/credits?api_key=${encodeURIComponent(key)}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const crew = Array.isArray(data.crew) ? data.crew : [];
    const cast = Array.isArray(data.cast) ? data.cast : [];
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
  } catch {
    return null;
  }
}

/** Episodios de una temporada (TMDb). `seasonNumber`: número de temporada en la API (≥1 para temporadas regulares). */
export async function fetchTmdbTvSeasonClient({ tmdbId, seasonNumber }) {
  const key = import.meta.env.VITE_TMDB_API_KEY;
  if (!key || tmdbId == null || tmdbId === "") return null;
  const id = String(tmdbId).trim();
  if (!id) return null;
  const sn = Math.floor(Number(seasonNumber));
  if (!Number.isFinite(sn) || sn < 0) return null;
  try {
    const url = `https://api.themoviedb.org/3/tv/${encodeURIComponent(id)}/season/${sn}?api_key=${encodeURIComponent(key)}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const eps = Array.isArray(data.episodes) ? data.episodes : [];
    return eps
      .map((e) => ({
        episode_number: Number.isFinite(Number(e?.episode_number)) ? Math.floor(Number(e.episode_number)) : null,
        name: e?.name ? String(e.name).trim() : "",
      }))
      .filter((e) => e.episode_number != null && e.episode_number > 0);
  } catch {
    return null;
  }
}

export async function fetchTitleDetails({ title, lang = "es" }) {
  const params = new URLSearchParams({
    title_type: title.title_type || "",
    imdb_id: title.imdb_id || "",
    tmdb_id: title.tmdb_id ? String(title.tmdb_id) : "",
    name: title.name || "",
    release_year: title.release_year ? String(title.release_year) : "",
    lang,
  });
  try {
    const res = await fetch(`${FN("title-details")}?${params.toString()}`);
    if (res.ok) {
      const data = await res.json();
      if (data?.ok && data?.title) {
        return { title: data.title, source: data.source || "tmdb" };
      }
    }
  } catch {
    // Will throw below.
  }

  throw new Error("detail metadata unavailable");
}

function getCacheKey(ownerId, listId) {
  return `cache:${ownerId}:${listId}`;
}

function readCache(key) {
  try {
    const data = JSON.parse(localStorage.getItem(key) || "null");
    if (!data || Date.now() - data.cachedAt > CACHE_TTL_MS) return null;
    return data.payload;
  } catch {
    return null;
  }
}

function writeCache(key, payload) {
  localStorage.setItem(key, JSON.stringify({ cachedAt: Date.now(), payload }));
}
