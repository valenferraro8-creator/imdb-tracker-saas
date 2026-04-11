import { createClient } from "@supabase/supabase-js";
import { runSync } from "./sync-rankings.mjs";

function json(statusCode, payload) {
  return {
    statusCode,
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json; charset=utf-8" },
  };
}

function isAdminEmail(email) {
  const configured = String(process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  const allow = configured.length ? configured : ["valenferraro8@gmail.com"];
  return allow.includes(String(email || "").trim().toLowerCase());
}

async function authenticateAdmin(event, db) {
  const rawAuth = event.headers?.authorization || event.headers?.Authorization || "";
  const token = rawAuth.startsWith("Bearer ") ? rawAuth.slice(7).trim() : "";
  if (!token) return { ok: false, reason: "missing-token" };
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user?.email) return { ok: false, reason: "invalid-token" };
  if (!isAdminEmail(data.user.email)) return { ok: false, reason: "not-admin" };
  return { ok: true, user: data.user };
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
  if (!auth.ok) return json(403, { ok: false, error: "Forbidden", reason: auth.reason });

  try {
    // Fast stage: sync rankings only and return synced IDs.
    const syncResult = await runSync({
      skipMetadataBackfill: true,
      collectSyncedIds: true,
      allowTmdbFallback: false,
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

