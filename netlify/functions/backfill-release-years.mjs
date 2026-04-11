/**
 * Rellena release_year faltante o inválido usando siempre el endpoint de detalle TMDB
 * (el find/search a veces no trae first_air_date/release_date completos).
 */

function isValidReleaseYear(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1800 && n <= 2100;
}

function normalizeTmdbId(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function yearFromTmdbDate(raw) {
  const y = Number(String(raw || "").trim().slice(0, 4));
  return Number.isFinite(y) && y > 1800 && y < 2100 ? y : null;
}

/**
 * @param {import("@supabase/supabase-js").SupabaseClient} db
 * @param {string[]} listIds
 * @param {string} tmdbApiKey
 * @returns {Promise<{ scanned: number, updated: number, skipped: number, failed: number }>}
 */
export async function backfillMissingReleaseYearsForLists(db, listIds, tmdbApiKey) {
  const key = String(tmdbApiKey || "").trim();
  if (!key || !Array.isArray(listIds) || !listIds.length) {
    return { titles_in_lists: 0, need_fix: 0, updated: 0, failed: 0 };
  }

  const listRes = await db
    .from("list_items")
    .select("title_id,list_id")
    .in("list_id", listIds);
  if (listRes.error) throw listRes.error;

  const titleIds = [...new Set((listRes.data || []).map((r) => r.title_id).filter(Boolean))];
  if (!titleIds.length) {
    return { titles_in_lists: 0, need_fix: 0, updated: 0, failed: 0 };
  }

  /** Evita URLs/query demasiado largos con .in() enorme en PostgREST. */
  const IN_CHUNK = 100;
  const allRows = [];
  for (let i = 0; i < titleIds.length; i += IN_CHUNK) {
    const chunk = titleIds.slice(i, i + IN_CHUNK);
    const titlesRes = await db.from("titles").select("id,imdb_id,title_type,tmdb_id,release_year").in("id", chunk);
    if (titlesRes.error) throw titlesRes.error;
    allRows.push(...(titlesRes.data || []));
  }

  const needFix = allRows.filter((t) => !isValidReleaseYear(t?.release_year));
  if (!needFix.length) {
    return { titles_in_lists: titleIds.length, need_fix: 0, updated: 0, failed: 0 };
  }

  let updated = 0;
  let failed = 0;

  async function resolveTmdbId(title) {
    let id = normalizeTmdbId(title.tmdb_id);
    if (id) return { type: title.title_type === "series" ? "tv" : "movie", id };
    const imdb = String(title.imdb_id || "").trim();
    if (!/^tt\d{7,9}$/.test(imdb)) return null;
    const findUrl = `https://api.themoviedb.org/3/find/${encodeURIComponent(imdb)}?api_key=${encodeURIComponent(
      key
    )}&external_source=imdb_id`;
    const findRes = await fetch(findUrl);
    if (!findRes.ok) return null;
    const data = await findRes.json().catch(() => ({}));
    const isTv = title.title_type === "series";
    const pick = isTv ? data?.tv_results?.[0] : data?.movie_results?.[0];
    const tid = normalizeTmdbId(pick?.id);
    if (!tid) return null;
    return { type: isTv ? "tv" : "movie", id: tid };
  }

  async function fetchYearFromDetail(resolved) {
    const url = `https://api.themoviedb.org/3/${resolved.type}/${resolved.id}?api_key=${encodeURIComponent(
      key
    )}&language=en-US`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const d = await res.json().catch(() => null);
    if (!d?.id) return null;
    const raw = resolved.type === "tv" ? d.first_air_date : d.release_date;
    return yearFromTmdbDate(raw);
  }

  for (let i = 0; i < needFix.length; i += 4) {
    const chunk = needFix.slice(i, i + 4);
    const results = await Promise.all(
      chunk.map(async (title) => {
        try {
          const resolved = await resolveTmdbId(title);
          if (!resolved) return { title, year: null };
          const year = await fetchYearFromDetail(resolved);
          return { title, year };
        } catch {
          return { title, year: null };
        }
      })
    );

    for (const { title, year } of results) {
      if (!isValidReleaseYear(year)) {
        failed += 1;
        continue;
      }
      const { error } = await db.from("titles").update({ release_year: year }).eq("id", title.id);
      if (error) failed += 1;
      else updated += 1;
    }
    await new Promise((r) => setTimeout(r, 120));
  }

  return {
    titles_in_lists: titleIds.length,
    need_fix: needFix.length,
    updated,
    failed,
  };
}
