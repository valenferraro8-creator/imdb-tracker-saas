/** Auth admin compartida: getUser puede lanzar en edge si la red falla; sin try/catch todo el panel devolvía 500. */

export function isAdminEmail(email) {
  const configured = String(process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  const allow = configured.length ? configured : ["valenferraro8@gmail.com"];
  return allow.includes(String(email || "").trim().toLowerCase());
}

/**
 * @param {import("@supabase/supabase-js").SupabaseClient} db
 */
export async function authenticateAdmin(event, db) {
  const rawAuth = event.headers?.authorization || event.headers?.Authorization || "";
  const token = rawAuth.startsWith("Bearer ") ? rawAuth.slice(7).trim() : "";
  if (!token) return { ok: false, reason: "missing-token" };
  try {
    const { data, error } = await db.auth.getUser(token);
    if (error || !data?.user?.email) return { ok: false, reason: "invalid-token" };
    if (!isAdminEmail(data.user.email)) return { ok: false, reason: "not-admin" };
    return { ok: true, user: data.user };
  } catch (e) {
    return { ok: false, reason: "auth-exception", detail: String(e?.message || e) };
  }
}
