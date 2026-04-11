function asNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asTime(value) {
  const t = Date.parse(String(value || ""));
  return Number.isFinite(t) ? t : 0;
}

export function rankTopBucket(items, { isSeries }) {
  return (Array.isArray(items) ? items : [])
    .filter((title) => (isSeries ? title.title_type === "series" : title.title_type !== "series"))
    .filter((title) => Boolean(title?.watched))
    .filter((title) => asNumber(title?.personal_rating, 0) > 0)
    .sort((a, b) => {
      const byPersonal = asNumber(b.personal_rating, 0) - asNumber(a.personal_rating, 0);
      if (byPersonal !== 0) return byPersonal;

      const byGlobal = asNumber(b.vote_average, 0) - asNumber(a.vote_average, 0);
      if (byGlobal !== 0) return byGlobal;

      const byWatchedAt = asTime(b.watched_at) - asTime(a.watched_at);
      if (byWatchedAt !== 0) return byWatchedAt;

      /* No usar title.rank: solo existe en la lista activa (Top 250 películas vs Top 250 series) y rompe el orden al cambiar de pestaña. */

      const byId = asNumber(a.id, 0) - asNumber(b.id, 0);
      if (byId !== 0) return byId;

      return String(a.imdb_id || a.name || "").localeCompare(String(b.imdb_id || b.name || ""));
    })
    .slice(0, 5);
}
