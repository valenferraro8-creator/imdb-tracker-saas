import { schedule } from "@netlify/functions";
import { runMetadataBackfill } from "./backfill-title-metadata.mjs";

export const handler = schedule("0 6 * * 0", async () => {
  try {
    const summary = await runMetadataBackfill({
      forceFullRefresh: true,
      maxItems: Number(process.env.METADATA_WEEKLY_FULL_MAX_ITEMS || 5000),
      batchSize: Number(process.env.METADATA_WEEKLY_FULL_BATCH_SIZE || 40),
      concurrency: Number(process.env.METADATA_WEEKLY_FULL_CONCURRENCY || 8),
    });
    return {
      statusCode: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ ok: true, summary }),
    };
  } catch (error) {
    return {
      statusCode: 500,
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ ok: false, error: String(error?.message || error) }),
    };
  }
});
