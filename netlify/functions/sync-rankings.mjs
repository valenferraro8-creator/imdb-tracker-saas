/**
 * Netlify scheduled entry + CLI. La lógica vive en `sync-rankings-run.mjs` sin `@netlify/functions`
 * para que Cloudflare Pages no arrastre ese paquete al bundle de `/api/admin-sync-rankings`.
 */
import { schedule } from "@netlify/functions";
import { fileURLToPath } from "node:url";
import { runSync } from "./sync-rankings-run.mjs";

export { runSync } from "./sync-rankings-run.mjs";

function response(statusCode, payload) {
  return {
    statusCode,
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json; charset=utf-8" },
  };
}

export const handler = schedule("0 5 * * *", async () => {
  try {
    const summary = await runSync();
    return response(200, { ok: true, summary });
  } catch (error) {
    return response(500, { ok: false, error: String(error?.message || error) });
  }
});

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runSync()
    .then((summary) => {
      // eslint-disable-next-line no-console
      console.log(JSON.stringify({ ok: true, summary }, null, 2));
    })
    .catch((error) => {
      // eslint-disable-next-line no-console
      console.error(JSON.stringify({ ok: false, error: String(error?.message || error) }, null, 2));
      process.exitCode = 1;
    });
}
