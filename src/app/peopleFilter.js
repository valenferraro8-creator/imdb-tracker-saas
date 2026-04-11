export function normalizePersonKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function personRecordId(role, name) {
  const nk = normalizePersonKey(name);
  if (!nk) return null;
  return `${role}:${nk}`;
}

export function buildPeopleIndex(titles) {
  const byId = new Map();
  for (const title of titles || []) {
    const d = title.director_name ? String(title.director_name).trim() : "";
    if (d) {
      const id = personRecordId("director", d);
      if (id) {
        const pp =
          typeof title.director_profile_path === "string" && title.director_profile_path
            ? title.director_profile_path
            : null;
        const existing = byId.get(id);
        if (!existing) {
          byId.set(id, { id, name: d, profile_path: pp, role: "director" });
        } else if (pp && !existing.profile_path) {
          existing.profile_path = pp;
        }
      }
    }
    const cast = Array.isArray(title.cast_top) ? title.cast_top : [];
    for (const c of cast) {
      const name = c?.name ? String(c.name).trim() : "";
      if (!name) continue;
      const id = personRecordId("actor", name);
      if (!id || byId.has(id)) continue;
      byId.set(id, {
        id,
        name,
        profile_path: typeof c.profile_path === "string" && c.profile_path ? c.profile_path : null,
        role: "actor",
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function titleMatchesPerson(title, personId) {
  if (!personId || !title) return false;
  const colon = personId.indexOf(":");
  if (colon < 1) return false;
  const role = personId.slice(0, colon);
  const nameKey = personId.slice(colon + 1);
  if (role === "director") {
    const d = title.director_name ? String(title.director_name).trim() : "";
    return Boolean(d) && normalizePersonKey(d) === nameKey;
  }
  if (role === "actor") {
    const cast = Array.isArray(title.cast_top) ? title.cast_top : [];
    return cast.some((c) => c?.name && normalizePersonKey(c.name) === nameKey);
  }
  return false;
}
