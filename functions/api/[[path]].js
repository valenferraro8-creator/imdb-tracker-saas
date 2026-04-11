/**
 * Cloudflare Pages Function: enruta /api/* a las mismas handlers que netlify/functions.
 * Variables: definir en Pages → Settings → Environment variables (mismas que en Netlify).
 */
import titleDetails from "../../netlify/functions/title-details.mjs";
import { handler as adminSyncRankings } from "../../netlify/functions/admin-sync-rankings.mjs";
import { handler as adminBackfillMetadata } from "../../netlify/functions/admin-backfill-metadata.mjs";
import { handler as adminImportImdbSnapshot } from "../../netlify/functions/admin-import-imdb-snapshot.mjs";
import { handler as adminRepairCatalogMetadata } from "../../netlify/functions/admin-repair-catalog-metadata.mjs";
import { handler as adminAuditCatalog } from "../../netlify/functions/admin-audit-catalog.mjs";
import { handler as adminRehydrateEmptyTitles } from "../../netlify/functions/admin-rehydrate-empty-titles.mjs";
import { handler as imageProxy } from "../../netlify/functions/image-proxy.mjs";

/**
 * Cloudflare pasa `context.env` a las Pages Functions. Hay que copiarlo a `process.env`
 * para los handlers importados desde `netlify/functions` (usan `process.env`).
 * `Object.keys` a veces no alcanza; incluimos boolean y `Reflect.ownKeys`.
 */
function bindEnv(env) {
  if (!globalThis.process) globalThis.process = { env: {} };
  const target = globalThis.process.env;
  if (!env || typeof env !== "object") return;
  const keys = typeof Reflect !== "undefined" && Reflect.ownKeys ? Reflect.ownKeys(env) : Object.keys(env);
  for (const k of keys) {
    if (typeof k !== "string") continue;
    const v = env[k];
    if (v == null) continue;
    try {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        target[k] = String(v);
      } else {
        const s = String(v);
        if (s && s !== "[object Object]") target[k] = s;
      }
    } catch {
      /* ignore */
    }
  }
}

/** Lectura directa por nombre: a veces `env` es un Proxy y las claves críticas no quedan en `process.env`. */
function applyCriticalEnvFromCloudflare(env) {
  if (!globalThis.process) globalThis.process = { env: {} };
  if (!env || typeof env !== "object") return;
  const target = globalThis.process.env;
  for (const key of [
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "TMDB_API_KEY",
    "ADMIN_EMAILS",
    "OMDB_API_KEY",
    "IMDB_CHARTS_API_KEY",
    "IMDB_CHARTS_PROVIDER",
    "IMDB_SKIP_BUNDLED_SNAPSHOT",
    "IMPORT_SNAPSHOT_ENRICH_TMDB",
    "IMPORT_SNAPSHOT_SKIP_TMDB",
    "IMPORT_SNAPSHOT_BACKFILL_RELEASE_YEARS",
    "IMPORT_SNAPSHOT_SKIP_RELEASE_YEAR_BACKFILL",
    "SYNC_ENRICH_TMDB",
    "SYNC_SKIP_TMDB_ENRICH",
    "CF_PAGES",
    "PAGES_RUNTIME_PROVIDER",
    "ALLOW_TMDB_CHART_ORDER",
    "REPAIR_CATALOG_MAX_TITLES_EDGE",
    "REPAIR_BACKFILL_RELEASE_YEARS",
  ]) {
    try {
      const v = env[key];
      if (v == null) continue;
      const s = typeof v === "string" ? v : String(v);
      if (s && s !== "[object Object]") target[key] = s;
    } catch {
      /* ignore */
    }
  }
}

function netlifyResultToResponse(result) {
  const status = Number(result?.statusCode ?? 500);
  const headers = new Headers(result?.headers || {});
  if (!headers.has("content-type")) headers.set("content-type", "application/json; charset=utf-8");
  if (result?.isBase64Encoded) {
    const binary = Uint8Array.from(atob(String(result.body || "")), (c) => c.charCodeAt(0));
    return new Response(binary, { status, headers });
  }
  return new Response(result?.body ?? "", { status, headers });
}

async function toNetlifyEvent(request) {
  const method = request.method || "GET";
  let body = null;
  if (method !== "GET" && method !== "HEAD") {
    body = await request.text();
  }
  const headers = {};
  request.headers.forEach((v, k) => {
    headers[k] = v;
  });
  const url = request.url;
  return {
    httpMethod: method,
    headers,
    body,
    url,
    rawUrl: url,
  };
}

export async function onRequest(context) {
  const { request, env } = context;
  bindEnv(env);
  applyCriticalEnvFromCloudflare(env);
  /** Sin esto, handlers creen estar en Netlify y ejecutan backfill TMDB largo → timeout 500. */
  if (!globalThis.process) globalThis.process = { env: {} };
  globalThis.process.env.PAGES_RUNTIME_PROVIDER = "cloudflare";

  const url = new URL(request.url);
  const seg = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean)[0] || "";

  try {
    /** Sin auth: comprobar que el Worker y las variables críticas cargan (diagnóstico 500). */
    if (seg === "health" || seg === "_health") {
      const hasUrl = Boolean(String(process.env.SUPABASE_URL || "").trim());
      const hasKey = Boolean(String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim());
      return new Response(
        JSON.stringify({
          ok: true,
          runtime: "cloudflare-pages",
          supabase_configured: hasUrl && hasKey,
          has_supabase_url: hasUrl,
          has_service_role_key: hasKey,
        }),
        { status: 200, headers: { "content-type": "application/json; charset=utf-8" } }
      );
    }
    if (seg === "title-details") {
      const result = await titleDetails(request);
      return netlifyResultToResponse(result);
    }
    if (seg === "admin-sync-rankings") {
      const result = await adminSyncRankings(await toNetlifyEvent(request));
      return netlifyResultToResponse(result);
    }
    if (seg === "admin-backfill-metadata") {
      const result = await adminBackfillMetadata(await toNetlifyEvent(request));
      return netlifyResultToResponse(result);
    }
    if (seg === "admin-import-imdb-snapshot") {
      const result = await adminImportImdbSnapshot(await toNetlifyEvent(request));
      return netlifyResultToResponse(result);
    }
    if (seg === "admin-repair-catalog-metadata") {
      const result = await adminRepairCatalogMetadata(await toNetlifyEvent(request));
      return netlifyResultToResponse(result);
    }
    if (seg === "admin-audit-catalog") {
      const result = await adminAuditCatalog(await toNetlifyEvent(request));
      return netlifyResultToResponse(result);
    }
    if (seg === "admin-rehydrate-empty-titles" || seg === "rehydrate-empty-titles") {
      const result = await adminRehydrateEmptyTitles(await toNetlifyEvent(request));
      return netlifyResultToResponse(result);
    }
    if (seg === "image-proxy") {
      const result = await imageProxy(await toNetlifyEvent(request));
      return netlifyResultToResponse(result);
    }

    return new Response(JSON.stringify({ ok: false, error: "Not found" }), {
      status: 404,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String(err?.message || err) }), {
      status: 500,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
}
