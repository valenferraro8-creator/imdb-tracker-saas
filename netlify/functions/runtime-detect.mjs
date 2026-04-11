/**
 * Cloudflare Pages Functions deben marcar el runtime en `functions/api/[[path]].js`.
 * `CF_PAGES` en el dashboard a veces no llega a `process.env` en el Worker.
 */
export function isCloudflarePagesRuntime() {
  const p = String(process.env.PAGES_RUNTIME_PROVIDER || "").trim().toLowerCase();
  if (p === "cloudflare" || p === "cloudflare_pages") return true;
  return String(process.env.CF_PAGES || "").trim() === "1";
}
