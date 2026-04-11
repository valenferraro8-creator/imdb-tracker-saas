import { defineConfig, loadEnv } from "vite";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * En desarrollo, Vite no sirve Cloudflare Functions. Sin esto, fetch a `/api/*`
 * no devuelve JSON y el modal no recibe director/elenco.
 * Las rutas deben coincidir con `functions/api/[[path]].js` y `catalog.js`.
 */
export default defineConfig(({ mode }) => {
  const loaded = loadEnv(mode, process.cwd(), "");
  for (const [key, value] of Object.entries(loaded)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }

  return {
    plugins: [
      {
        name: "api-functions-dev",
        enforce: "pre",
        configureServer(server) {
          server.middlewares.use(async (req, res, next) => {
            const reqUrl = req.url || "";
            if (!reqUrl.startsWith("/api/")) return next();

            if (reqUrl.startsWith("/api/health") || reqUrl.startsWith("/api/_health")) {
              res.statusCode = 200;
              res.setHeader("content-type", "application/json; charset=utf-8");
              res.end(
                JSON.stringify({
                  ok: true,
                  runtime: "vite-dev",
                  supabase_configured: Boolean(
                    String(process.env.SUPABASE_URL || "").trim() && String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim()
                  ),
                  has_supabase_url: Boolean(String(process.env.SUPABASE_URL || "").trim()),
                  has_service_role_key: Boolean(String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim()),
                })
              );
              return;
            }

            const isTitleDetails = reqUrl.startsWith("/api/title-details");
            const isAdminSync = reqUrl.startsWith("/api/admin-sync-rankings");
            const isAdminBackfill = reqUrl.startsWith("/api/admin-backfill-metadata");
            const isAdminImportSnapshot = reqUrl.startsWith("/api/admin-import-imdb-snapshot");
            const isAdminRepairCatalog = reqUrl.startsWith("/api/admin-repair-catalog-metadata");
            const isAdminAuditCatalog = reqUrl.startsWith("/api/admin-audit-catalog");
            const isImageProxy = reqUrl.startsWith("/api/image-proxy");
            const isAdminRehydrateEmpty =
              reqUrl.startsWith("/api/admin-rehydrate-empty-titles") ||
              reqUrl.startsWith("/api/rehydrate-empty-titles");
            if (
              !isTitleDetails &&
              !isAdminSync &&
              !isAdminBackfill &&
              !isAdminImportSnapshot &&
              !isAdminRepairCatalog &&
              !isAdminAuditCatalog &&
              !isImageProxy &&
              !isAdminRehydrateEmpty
            ) {
              res.statusCode = 404;
              res.setHeader("content-type", "application/json; charset=utf-8");
              res.end(JSON.stringify({ ok: false, error: "Not found" }));
              return;
            }
            try {
              const host = req.headers.host || "localhost:5173";
              const fullUrl = `http://${host}${reqUrl}`;
              let result;
              if (isTitleDetails) {
                const mod = await import(pathToFileURL(path.join(__dirname, "netlify/functions/title-details.mjs")).href);
                result = await mod.default({ url: fullUrl });
              } else if (isAdminSync) {
                const mod = await import(pathToFileURL(path.join(__dirname, "netlify/functions/admin-sync-rankings.mjs")).href);
                result = await mod.handler({
                  httpMethod: req.method || "GET",
                  headers: req.headers || {},
                  url: fullUrl,
                  rawUrl: fullUrl,
                });
              } else if (isAdminImportSnapshot) {
                const mod = await import(pathToFileURL(path.join(__dirname, "netlify/functions/admin-import-imdb-snapshot.mjs")).href);
                let body = "";
                for await (const chunk of req) body += chunk;
                result = await mod.handler({
                  httpMethod: req.method || "GET",
                  headers: req.headers || {},
                  url: fullUrl,
                  rawUrl: fullUrl,
                  body,
                });
              } else if (isAdminRepairCatalog) {
                const mod = await import(pathToFileURL(path.join(__dirname, "netlify/functions/admin-repair-catalog-metadata.mjs")).href);
                result = await mod.handler({
                  httpMethod: req.method || "GET",
                  headers: req.headers || {},
                  url: fullUrl,
                  rawUrl: fullUrl,
                });
              } else if (isAdminAuditCatalog) {
                const mod = await import(pathToFileURL(path.join(__dirname, "netlify/functions/admin-audit-catalog.mjs")).href);
                result = await mod.handler({
                  httpMethod: req.method || "GET",
                  headers: req.headers || {},
                  url: fullUrl,
                  rawUrl: fullUrl,
                });
              } else if (isAdminRehydrateEmpty) {
                let body = "";
                for await (const chunk of req) body += chunk;
                const mod = await import(pathToFileURL(path.join(__dirname, "netlify/functions/admin-rehydrate-empty-titles.mjs")).href);
                result = await mod.handler({
                  httpMethod: req.method || "POST",
                  headers: req.headers || {},
                  url: fullUrl,
                  rawUrl: fullUrl,
                  body,
                });
              } else if (isImageProxy) {
                const mod = await import(pathToFileURL(path.join(__dirname, "netlify/functions/image-proxy.mjs")).href);
                result = await mod.handler({
                  httpMethod: req.method || "GET",
                  headers: req.headers || {},
                  url: fullUrl,
                  rawUrl: fullUrl,
                });
              } else {
                const mod = await import(pathToFileURL(path.join(__dirname, "netlify/functions/admin-backfill-metadata.mjs")).href);
                result = await mod.handler({
                  httpMethod: req.method || "GET",
                  headers: req.headers || {},
                  url: fullUrl,
                  rawUrl: fullUrl,
                });
              }
              res.statusCode = result.statusCode ?? 200;
              const headers = result.headers || {};
              for (const [k, v] of Object.entries(headers)) {
                res.setHeader(k, v);
              }
              if (result.isBase64Encoded) {
                res.end(Buffer.from(String(result.body || ""), "base64"));
              } else {
                res.end(result.body ?? "");
              }
            } catch (err) {
              console.error("[dev api function]", err);
              res.statusCode = 500;
              res.setHeader("content-type", "application/json; charset=utf-8");
              res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
            }
          });
        },
      },
    ],
  };
});
