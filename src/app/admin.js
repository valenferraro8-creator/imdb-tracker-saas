/**
 * Lista de admins en cliente: misma semántica que `isAdminEmail` en
 * `netlify/functions/admin-sync-rankings.mjs` (ADMIN_EMAILS separada por comas).
 * Variable pública: `VITE_ADMIN_EMAILS` (alinear con ADMIN_EMAILS en el servidor).
 */

/** @param {string} raw */
export function parseAdminEmailList(raw) {
  return String(raw || "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
}

/** Misma lista efectiva que en el worker: si no hay env, un fallback por defecto. */
export function getAdminAllowList() {
  const fromEnv = parseAdminEmailList(import.meta.env.VITE_ADMIN_EMAILS || "");
  return fromEnv.length ? fromEnv : ["valenferraro8@gmail.com"];
}

/** @param {string | null | undefined} email */
export function isAdminEmail(email) {
  return getAdminAllowList().includes(String(email || "").trim().toLowerCase());
}
