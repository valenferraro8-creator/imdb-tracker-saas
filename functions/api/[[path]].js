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
    const t = typeof v;
    if (t === "string" || t === "number" || t === "boolean") {
      target[k] = String(v);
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

  const url = new URL(request.url);
  const seg = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean)[0] || "";

  try {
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
