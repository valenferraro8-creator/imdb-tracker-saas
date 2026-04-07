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
    .select("rank,title:titles(id,imdb_id,name,release_year,poster_path,title_type,vote_average,vote_count,overview,genres,runtime_minutes,tmdb_id,backdrop_path)")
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
    return { titles: [], watchedMap: new Map(), cached };
  }

  const ids = titles.map((x) => x.id);
  const progressResponse = await supabase
    .from("user_progress")
    .select("title_id,watched")
    .eq("user_id", ownerId)
    .in("title_id", ids);
  if (progressResponse.error) throw progressResponse.error;
  const watchedMap = new Map((progressResponse.data || []).map((r) => [r.title_id, r.watched]));

  if (!isPublicView && session) {
    await onLegacyMigration({ titles, watchedMap, ownerId, listId });
  }

  writeCache(cacheKey, {
    titles,
    watchedEntries: [...watchedMap.entries()],
  });

  return { titles, watchedMap, cached };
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

export function getVisibleItems({ titles, watchedMap, filter, query, sort }) {
  let list = [...titles];
  if (filter === "watched") list = list.filter((m) => watchedMap.get(m.id));
  else if (filter === "unwatched") list = list.filter((m) => !watchedMap.get(m.id));

  if (query) list = list.filter((m) => m.name.toLowerCase().includes(query));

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

export async function toggleWatched({ supabase, session, watchedMap, titleId }) {
  const watched = Boolean(watchedMap.get(titleId));
  if (watched) watchedMap.delete(titleId);
  else watchedMap.set(titleId, true);

  const query = supabase.from("user_progress").eq("user_id", session.user.id).eq("title_id", titleId);
  const { error } = watched
    ? await query.delete()
    : await supabase.from("user_progress").upsert({
        user_id: session.user.id,
        title_id: titleId,
        watched: true,
        watched_at: new Date().toISOString(),
      });
  return { error };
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
