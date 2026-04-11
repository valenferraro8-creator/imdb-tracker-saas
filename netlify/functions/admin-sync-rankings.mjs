import { createClient } from "@supabase/supabase-js";
import { runSync } from "./sync-rankings-run.mjs";
import { authenticateAdmin } from "./admin-auth.mjs";

function json(statusCode, payload) {
  return {
    statusCode,
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json; charset=utf-8" },
  };
}

export async function handler(event) {
  if (event.httpMethod !== "POST") return json(405, { ok: false, error: "Method not allowed" });

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return json(500, { ok: false, error: "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY" });
  }
  const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const auth = await authenticateAdmin(event, db);
  if (!auth.ok) {
    return json(403, {
      ok: false,
      error: "Forbidden",
      reason: auth.reason,
      ...(auth.detail ? { detail: auth.detail } : {}),
    });
  }

  try {
    // Ranking order = IMDb chart only. TMDB top_rated order is opt-in (ALLOW_TMDB_CHART_ORDER=1).
    const allowTmdbChartOrderFallback = String(process.env.ALLOW_TMDB_CHART_ORDER || "").trim() === "1";
    const syncResult = await runSync({
      skipMetadataBackfill: true,
      collectSyncedIds: true,
      allowTmdbChartOrderFallback,
      strictImdb: true,
      strictMinRatio: 0.9,
    });
    return json(200, {
      ok: true,
      summary: {
        lists: syncResult?.lists || [],
        synced_title_ids: Array.isArray(syncResult?.syncedTitleIds) ? syncResult.syncedTitleIds : [],
        synced_titles: Array.isArray(syncResult?.syncedTitleIds) ? syncResult.syncedTitleIds.length : 0,
        new_titles: Array.isArray(syncResult?.newTitleIds) ? syncResult.newTitleIds.length : 0,
      },
    });
  } catch (error) {
    return json(500, { ok: false, error: String(error?.message || error) });
  }
}

