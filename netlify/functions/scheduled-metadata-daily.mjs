/**
 * Netlify solo: cron diario. `backfill-title-metadata.mjs` no debe importar `@netlify/functions`
 * porque el mismo archivo se usa en Cloudflare Pages y `schedule()` rompe el Worker al cargar.
 */
import { schedule } from "@netlify/functions";
import { runMetadataBackfill } from "./backfill-title-metadata.mjs";

function response(statusCode, payload) {
  return {
    statusCode,
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json; charset=utf-8" },
  };
}

export const handler = schedule("30 5 * * *", async () => {
  try {
    const summary = await runMetadataBackfill();
    return response(200, { ok: true, summary });
  } catch (error) {
    return response(500, { ok: false, error: String(error?.message || error) });
  }
});
