import { titleMatchesPerson } from "./peopleFilter.js";

const CACHE_TTL_MS = 2 * 60 * 1000;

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
      cached,
    };
  }

  const ids = titles.map((x) => x.id);
  let progressResponse = await supabase
    .from("user_progress")
    .select("title_id,watched,watched_at,personal_rating,personal_note,episodes_watched,completed_seasons")
    .eq("user_id", ownerId)
    .in("title_id", ids);
  if (progressResponse.error && String(progressResponse.error.message || "").includes("column")) {
    progressResponse = await supabase
      .from("user_progress")
      .select("title_id,watched,watched_at,personal_rating,personal_note,episodes_watched")
      .eq("user_id", ownerId)
      .in("title_id", ids);
  }
  if (progressResponse.error && String(progressResponse.error.message || "").includes("column")) {
    progressResponse = await supabase
      .from("user_progress")
      .select("title_id,watched,watched_at,personal_rating,personal_note")
      .eq("user_id", ownerId)
      .in("title_id", ids);
  }
  if (progressResponse.error && String(progressResponse.error.message || "").includes("column")) {
    progressResponse = await supabase
      .from("user_progress")
      .select("title_id,watched,watched_at,personal_rating")
      .eq("user_id", ownerId)
      .in("title_id", ids);
  }
  if (progressResponse.error) throw progressResponse.error;
  const watchedMap = new Map((progressResponse.data || []).map((r) => [r.title_id, r.watched]));
  const watchedAtMap = new Map(
    (progressResponse.data || [])
      .filter((r) => r.watched && r.watched_at)
      .map((r) => [r.title_id, String(r.watched_at)])
  );
  const personalRatingMap = new Map(
    (progressResponse.data || [])
      .filter((r) => r.personal_rating != null)
      .map((r) => [r.title_id, Number(r.personal_rating)])
  );
  const personalNoteMap = new Map(
    (progressResponse.data || [])
      .map((r) => [r.title_id, String(r.personal_note || "").trim()])
      .filter(([, note]) => Boolean(note))
  );
  const episodesWatchedMap = new Map(
    (progressResponse.data || [])
      .filter((r) => r.episodes_watched != null && Number.isFinite(Number(r.episodes_watched)))
      .map((r) => [r.title_id, Math.max(0, Math.floor(Number(r.episodes_watched)))])
  );
  const completedSeasonsMap = new Map();
  for (const r of progressResponse.data || []) {
    const raw = r.completed_seasons;
    if (Array.isArray(raw) && raw.length) {
      const nums = [...new Set(raw.map((n) => Math.floor(Number(n))).filter((n) => Number.isFinite(n)))].sort((a, b) => a - b);
      if (nums.length) completedSeasonsMap.set(r.title_id, nums);
    }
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
  });

  return {
    titles,
    watchedMap,
    watchedAtMap,
    personalRatingMap,
    personalNoteMap,
    episodesWatchedMap,
    completedSeasonsMap,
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

export async function loadTopTierCandidates({ supabase, ownerId }) {
  let progressResponse = await supabase
    .from("user_progress")
    .select("title_id,watched,personal_rating,personal_note,title:titles(id,imdb_id,name,title_i18n,release_year,poster_path,title_type,vote_average,overview,overview_i18n,genres)")
    .eq("user_id", ownerId)
    .eq("watched", true)
    .not("personal_rating", "is", null);

  if (progressResponse.error && String(progressResponse.error.message || "").includes("column")) {
    progressResponse = await supabase
      .from("user_progress")
      .select("title_id,watched,personal_rating,title:titles(id,imdb_id,name,title_i18n,release_year,poster_path,title_type,vote_average,overview,overview_i18n,genres)")
      .eq("user_id", ownerId)
      .eq("watched", true)
      .not("personal_rating", "is", null);
  }

  if (progressResponse.error) throw progressResponse.error;

  return (progressResponse.data || [])
    .filter((row) => row?.title && row?.personal_rating != null)
    .map((row) => ({
      ...row.title,
      watched: Boolean(row.watched),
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

export function getVisibleItems({ titles, watchedMap, filter, query, selectedGenre, sort, selectedPeopleIds }) {
  let list = [...titles];
  if (query) list = list.filter((m) => m.name.toLowerCase().includes(query));
  if (filter === "watched") list = list.filter((m) => watchedMap.get(m.id));
  else if (filter === "unwatched") list = list.filter((m) => !watchedMap.get(m.id));
  if (selectedGenre && selectedGenre !== "all") {
    list = list.filter((m) => {
      const genres = Array.isArray(m.genres) ? m.genres : [];
      return genres.some((genre) => String(genre || "").trim() === selectedGenre);
    });
  }
  if (Array.isArray(selectedPeopleIds) && selectedPeopleIds.length) {
    list = list.filter((m) => selectedPeopleIds.some((pid) => titleMatchesPerson(m, pid)));
  }

  list.sort((a, b) => {
    if (sort === "rank-desc") return b.rank - a.rank;
    if (sort === "year-desc") return (b.release_year || 0) - (a.release_year || 0);
    if (sort === "year-asc") return (a.release_year || 0) - (b.release_year || 0);
    if (sort === "title-asc") return a.name.localeCompare(b.name);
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

export async function toggleWatched({ supabase, session, watchedMap, personalRatingMap, titleId }) {
  const watched = Boolean(watchedMap.get(titleId));
  if (watched) watchedMap.delete(titleId);
  else watchedMap.set(titleId, true);
  if (watched) personalRatingMap?.delete(titleId);

  const { error } = watched
    ? await supabase
        .from("user_progress")
        .delete()
        .eq("user_id", session.user.id)
        .eq("title_id", titleId)
    : await supabase.from("user_progress").upsert({
        user_id: session.user.id,
        title_id: titleId,
        watched: true,
        watched_at: new Date().toISOString(),
      });
  if (error) {
    // Revert optimistic update if persistence fails.
    if (watched) watchedMap.set(titleId, true);
    else watchedMap.delete(titleId);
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

/** Suma episodios de las temporadas marcadas (por season_number). */
export function sumEpisodesForCompletedSeasons(title, seasonNumbers) {
  const set = new Set((seasonNumbers || []).map((n) => Number(n)));
  const seasons = Array.isArray(title?.seasons) ? title.seasons : [];
  let sum = 0;
  for (const s of seasons) {
    if (set.has(Number(s.season_number))) sum += Number(s.episode_count) || 0;
  }
  return sum;
}

/**
 * @param {object} opts
 * @param {number|null|undefined} opts.completedSeasons — `null` borra el seguimiento por temporadas (modo manual).
 */
export async function saveSeriesProgress({ supabase, session, titleId, episodesWatched, completedSeasons }) {
  const row = {
    user_id: session.user.id,
    title_id: titleId,
    watched: true,
    watched_at: new Date().toISOString(),
  };
  if (episodesWatched != null) {
    row.episodes_watched = Math.max(0, Math.floor(Number(episodesWatched)));
  }
  if (completedSeasons !== undefined) {
    row.completed_seasons =
      completedSeasons == null || !Array.isArray(completedSeasons) || completedSeasons.length === 0
        ? null
        : [...new Set(completedSeasons.map((n) => Math.floor(Number(n))).filter((n) => Number.isFinite(n)))].sort(
            (a, b) => a - b
          );
  }
  const { error } = await supabase.from("user_progress").upsert(row);
  return { error };
}

export async function saveEpisodesWatched({ supabase, session, titleId, episodesWatched }) {
  return saveSeriesProgress({ supabase, session, titleId, episodesWatched, completedSeasons: null });
}

export async function markVisible({ supabase, session, ids, watchedMap, value }) {
  if (value) {
    const rows = ids.map((id) => ({
      user_id: session.user.id,
      title_id: id,
      watched: true,
      watched_at: new Date().toISOString(),
    }));
    await supabase.from("user_progress").upsert(rows);
    ids.forEach((id) => watchedMap.set(id, true));
  } else {
    await supabase.from("user_progress").delete().eq("user_id", session.user.id).in("title_id", ids);
    ids.forEach((id) => watchedMap.delete(id));
  }
}

export async function migrateLegacyStorageOnce({ supabase, session, titles, listId }) {
  const key = `legacy-migrated:${session.user.id}:${listId}`;
  if (localStorage.getItem(key) === "1") return;
  const legacyWatched = JSON.parse(localStorage.getItem("watched") || "[]");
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
  return seasons
    .filter((s) => s && typeof s.season_number === "number")
    .map((s) => ({
      season_number: s.season_number,
      name: String(s.name || "").trim() || `Season ${s.season_number}`,
      episode_count: Number.isFinite(Number(s.episode_count)) ? Math.max(0, Math.floor(Number(s.episode_count))) : 0,
    }))
    .sort((a, b) => a.season_number - b.season_number);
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
    const cast_top = cast
      .slice(0, 4)
      .map((a) => ({
        name: a?.name ? String(a.name).trim() : "",
        profile_path: typeof a?.profile_path === "string" && a.profile_path ? a.profile_path : null,
      }))
      .filter((a) => a.name);
    return { director_name, cast_top };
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
    const res = await fetch(`/.netlify/functions/title-details?${params.toString()}`);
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
