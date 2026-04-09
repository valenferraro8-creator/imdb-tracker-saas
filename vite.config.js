import { defineConfig, loadEnv } from "vite";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * En desarrollo, `vite` no sirve Netlify Functions. Sin esto, fetch a
 * `/.netlify/functions/title-details` no devuelve JSON y el modal no recibe
 * director/elenco (queda "Internal database" y sin bloque bajo el póster).
 */
export default defineConfig(({ mode }) => {
  const loaded = loadEnv(mode, process.cwd(), "");
  for (const [key, value] of Object.entries(loaded)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }

  return {
    plugins: [
      {
        name: "netlify-title-details-dev",
        enforce: "pre",
        configureServer(server) {
          server.middlewares.use(async (req, res, next) => {
            const reqUrl = req.url || "";
            if (!reqUrl.startsWith("/.netlify/functions/title-details")) {
              return next();
            }
            try {
              const mod = await import(pathToFileURL(path.join(__dirname, "netlify/functions/title-details.mjs")).href);
              const host = req.headers.host || "localhost:5173";
              const fullUrl = `http://${host}${reqUrl}`;
              const result = await mod.default({ url: fullUrl });
              res.statusCode = result.statusCode ?? 200;
              const headers = result.headers || {};
              for (const [k, v] of Object.entries(headers)) {
                res.setHeader(k, v);
              }
              res.end(result.body ?? "");
            } catch (err) {
              console.error("[dev title-details]", err);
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
