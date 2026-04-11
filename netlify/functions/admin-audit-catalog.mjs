import { createClient } from "@supabase/supabase-js";

function json(statusCode, payload) {
  return {
    statusCode,
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json; charset=utf-8" },
  };
}

function isAdminEmail(email) {
  const configured = String(process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  const allow = configured.length ? configured : ["valenferraro8@gmail.com"];
  return allow.includes(String(email || "").trim().toLowerCase());
}

async function authenticateAdmin(event, db) {
  const rawAuth = event.headers?.authorization || event.headers?.Authorization || "";
  const token = rawAuth.startsWith("Bearer ") ? rawAuth.slice(7).trim() : "";
  if (!token) return { ok: false, reason: "missing-token" };
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user?.email) return { ok: false, reason: "invalid-token" };
  if (!isAdminEmail(data.user.email)) return { ok: false, reason: "not-admin" };
  return { ok: true };
}

function normalizeTmdbId(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

export async function handler(event) {
  if (event.httpMethod !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return json(500, { ok: false, error: "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY" });
  }
  const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const auth = await authenticateAdmin(event, db);
  if (!auth.ok) return json(403, { ok: false, error: "Forbidden", reason: auth.reason });

  try {
    const query = await db
      .from("list_items")
      .select("list_id,rank,title:titles(id,imdb_id,name,tmdb_id,poster_path,overview)")
      .in("list_id", ["imdb_top_250_movies", "imdb_top_100_series"]);
    if (query.error) throw query.error;
    const rows = query.data || [];

    const metrics = {
      total: rows.length,
      missingPoster: rows.filter((r) => !String(r.title?.poster_path || "").trim()).length,
      missingOverview: rows.filter((r) => !String(r.title?.overview || "").trim()).length,
      invalidTmdb: rows.filter((r) => !normalizeTmdbId(r.title?.tmdb_id)).length,
    };

    const topMoviesFirst10 = rows
      .filter((r) => r.list_id === "imdb_top_250_movies")
      .sort((a, b) => Number(a.rank || 0) - Number(b.rank || 0))
      .slice(0, 10)
      .map((r) => ({
        rank: Number(r.rank || 0),
        imdb_id: String(r.title?.imdb_id || ""),
        name: String(r.title?.name || ""),
      }));

    return json(200, { ok: true, metrics, top_movies_first10: topMoviesFirst10 });
  } catch (error) {
    return json(500, { ok: false, error: String(error?.message || error) });
  }
}

