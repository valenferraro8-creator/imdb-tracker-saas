/**
 * Ruido habitual en consola durante E2E (extensiones, fuentes, source maps)
 * que no indica un fallo de la app. Ajustar con cuidado: no ocultar errores reales.
 * @param {import('@playwright/test').ConsoleMessage} msg
 */
export function shouldIgnoreE2eConsoleError(msg) {
  const text = String(msg.text() || "");
  const url = String(msg.location()?.url || "");

  if (/moz-extension:|chrome-extension:/i.test(url)) return true;
  if (/ResizeObserver loop limit exceeded/i.test(text)) return true;
  if (/source map|sourcemap|could not load source map/i.test(text)) return true;
  if (/downloadable font:.*download failed/i.test(text)) return true;
  if (/Content blocker prevented/i.test(text)) return true;
  if (/Cookie .* will soon be rejected|Partitioned cookie/i.test(text)) return true;
  if (/OpaqueResponseBlocking|opaque response blocking/i.test(text)) return true;
  if (/Layout was forced before/i.test(text)) return true;
  if (/Failed to load resource/i.test(text) && /fonts\.(googleapis|gstatic)/i.test(text)) return true;
  if (/Failed to load resource/i.test(text) && /\/favicon\.?/i.test(text)) return true;
  if (/The connection to .* was interrupted|NS_BINDING_ABORTED/i.test(text)) return true;
  /* Cloudflare (Supabase): cookie bot management; en E2E/local a veces “invalid domain”. */
  if (/__cf_bm/i.test(text)) return true;
  if (/Cookie .* rejected for invalid domain/i.test(text)) return true;
  if (/JavaScript Error:.*__cf_bm/i.test(text)) return true;
  /* Recurso HTTP 5xx (API dev/proxy, TMDb/imagen, etc.): el test valida flujo UI, no el backend remoto. */
  if (/Failed to load resource/i.test(text) && /status of 5\d\d|Internal Server Error/i.test(text))
    return true;

  return false;
}
