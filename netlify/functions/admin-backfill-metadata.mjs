import { createClient } from "@supabase/supabase-js";
import { runMetadataBackfill } from "./backfill-title-metadata.mjs";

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

function parseIds(event) {
  const url = event.rawUrl || event.url || "";
  let idsRaw = "";
  try {
    const u = new URL(url, "http://localhost");
    idsRaw = String(u.searchParams.get("ids") || "");
  } catch {
    idsRaw = String(event.queryStringParameters?.ids || "");
  }
  return [...new Set(idsRaw.split(",").map((x) => Number(x.trim())).filter((n) => Number.isFinite(n) && n > 0))];
}

export async function handler(event) {
  if (event.httpMethod !== "POST" && event.httpMethod !== "GET") {
    return json(405, { ok: false, error: "Method not allowed" });
  }
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return json(500, { ok: false, error: "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY" });
  }
  const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const auth = await authenticateAdmin(event, db);
  if (!auth.ok) return json(403, { ok: false, error: "Forbidden", reason: auth.reason });

  const titleIds = parseIds(event);
  if (!titleIds.length) return json(400, { ok: false, error: "Missing ids query param" });

  try {
    const summary = await runMetadataBackfill({
      titleIds,
      forceFullRefresh: true,
      batchSize: Number(process.env.METADATA_BATCH_SIZE_AFTER_SYNC || 20),
      concurrency: Number(process.env.METADATA_CONCURRENCY_AFTER_SYNC || 5),
    });
    return json(200, { ok: true, summary, scanned_ids: titleIds.length });
  } catch (error) {
    return json(500, { ok: false, error: String(error?.message || error) });
  }
}

