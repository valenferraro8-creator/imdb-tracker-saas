const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,OPTIONS",
  "access-control-allow-headers": "content-type",
};

const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8MB

function json(statusCode, payload) {
  return {
    statusCode,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS_HEADERS },
    body: JSON.stringify(payload),
  };
}

function isAllowedImageHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  return host === "image.tmdb.org";
}

export async function handler(event) {
  try {
    const method = String(event?.httpMethod || "GET").toUpperCase();
    if (method === "OPTIONS") return { statusCode: 204, headers: CORS_HEADERS, body: "" };
    if (method !== "GET") return json(405, { ok: false, error: "Method not allowed" });

    const reqUrl = String(event?.rawUrl || event?.url || "");
    const incoming = new URL(reqUrl);
    const remoteRaw = String(incoming.searchParams.get("url") || "").trim();
    if (!remoteRaw) return json(400, { ok: false, error: "Missing url query param" });

    let remote;
    try {
      remote = new URL(remoteRaw);
    } catch {
      return json(400, { ok: false, error: "Invalid remote URL" });
    }
    if (!/^https:$/i.test(remote.protocol)) return json(400, { ok: false, error: "Invalid protocol" });
    if (!isAllowedImageHost(remote.hostname)) return json(403, { ok: false, error: "Host not allowed" });

    const upstream = await fetch(remote.toString(), {
      method: "GET",
      redirect: "manual",
      headers: {
        "user-agent": "imdb-tracker-image-proxy",
        accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
      },
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      return json(400, { ok: false, error: "Redirect not allowed" });
    }
    if (!upstream.ok) return json(upstream.status, { ok: false, error: "Upstream fetch failed" });

    const contentType = upstream.headers.get("content-type") || "application/octet-stream";
    const len = Number(upstream.headers.get("content-length") || 0);
    if (Number.isFinite(len) && len > MAX_IMAGE_BYTES) {
      return json(413, { ok: false, error: "Image too large" });
    }
    const cacheControl = upstream.headers.get("cache-control") || "public, max-age=86400";
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.length > MAX_IMAGE_BYTES) return json(413, { ok: false, error: "Image too large" });

    return {
      statusCode: 200,
      isBase64Encoded: true,
      headers: {
        "content-type": contentType,
        "cache-control": cacheControl,
        ...CORS_HEADERS,
      },
      body: buf.toString("base64"),
    };
  } catch (error) {
    return json(500, { ok: false, error: String(error?.message || error) });
  }
}

