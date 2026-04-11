const LS_KEY = "imdb-tracker:title-credits-v1";

function readRaw() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return {};
    const o = JSON.parse(raw);
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}

function writeRaw(data) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(data));
  } catch {
    // ignore quota
  }
}

export function loadCreditsMap() {
  return readRaw();
}

export function saveTitleCredits(titleId, { director_name, director_profile_path, cast_top }) {
  const id = Number(titleId);
  if (!Number.isFinite(id)) return;
  const raw = readRaw();
  raw[String(id)] = {
    director_name: director_name ?? null,
    director_profile_path: director_profile_path ?? null,
    cast_top: Array.isArray(cast_top) ? cast_top : [],
    savedAt: Date.now(),
  };
  writeRaw(raw);
}

export function mergeCreditsIntoTitles(titles) {
  const raw = readRaw();
  if (!titles?.length || !Object.keys(raw).length) return titles;
  return titles.map((t) => {
    const row = raw[String(t.id)];
    if (!row) return t;
    const cast = Array.isArray(t.cast_top) && t.cast_top.length ? t.cast_top : row.cast_top || [];
    return {
      ...t,
      director_name: t.director_name || row.director_name || null,
      director_profile_path: t.director_profile_path || row.director_profile_path || null,
      cast_top: Array.isArray(cast) ? cast : [],
    };
  });
}
