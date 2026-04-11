const baseUrl = String(process.env.IMDB_CHARTS_BASE_URL || "").trim();
const apiKey = String(process.env.IMDB_CHARTS_API_KEY || "").trim();
const provider = String(process.env.IMDB_CHARTS_PROVIDER || "html").trim().toLowerCase();

function fail(message, details = null) {
  const payload = { ok: false, provider, error: message };
  if (details) payload.details = details;
  console.error(JSON.stringify(payload, null, 2));
  process.exit(1);
}

async function fetchJsonWithTimeout(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: controller.signal });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, body };
  } finally {
    clearTimeout(timer);
  }
}

function validateItems(items, expectedMin = 100) {
  if (!Array.isArray(items)) return { ok: false, reason: "items is not an array" };
  if (items.length < expectedMin) return { ok: false, reason: `items too short (${items.length})` };
  const sample = items.slice(0, 5);
  const invalid = sample.find((x) => !/^tt\d{7,9}$/.test(String(x?.id || "")));
  if (invalid) return { ok: false, reason: "sample items missing valid imdb id", sample };
  return { ok: true };
}

async function main() {
  if (provider !== "imdb_api_com") {
    fail("IMDB_CHARTS_PROVIDER must be imdb_api_com for this probe");
  }
  if (!baseUrl) fail("Missing IMDB_CHARTS_BASE_URL");
  if (!apiKey) fail("Missing IMDB_CHARTS_API_KEY");

  const moviesUrl = `${baseUrl}/Top250Movies/${encodeURIComponent(apiKey)}`;
  const tvUrl = `${baseUrl}/Top250TVs/${encodeURIComponent(apiKey)}`;

  let [movies, tv] = await Promise.all([fetchJsonWithTimeout(moviesUrl), fetchJsonWithTimeout(tvUrl)]);
  if (movies.status === 404 && tv.status === 404 && baseUrl.includes("imdbapi.dev")) {
    const fallbackBase = "https://tv-api.com/en/API";
    const altMovies = `${fallbackBase}/Top250Movies/${encodeURIComponent(apiKey)}`;
    const altTv = `${fallbackBase}/Top250TVs/${encodeURIComponent(apiKey)}`;
    [movies, tv] = await Promise.all([fetchJsonWithTimeout(altMovies), fetchJsonWithTimeout(altTv)]);
    if (movies.ok || tv.ok) {
      console.warn(
        JSON.stringify(
          {
            ok: false,
            warning: "Configured IMDB_CHARTS_BASE_URL returned 404. Use https://tv-api.com/en/API instead.",
          },
          null,
          2
        )
      );
    }
  }
  if (!movies.ok) fail("Movies endpoint failed", { status: movies.status, body: movies.body });
  if (!tv.ok) fail("TV endpoint failed", { status: tv.status, body: tv.body });

  const movieError = String(movies.body?.errorMessage || "").trim();
  const tvError = String(tv.body?.errorMessage || "").trim();
  if (movieError) fail("Movies endpoint returned errorMessage", { errorMessage: movieError });
  if (tvError) fail("TV endpoint returned errorMessage", { errorMessage: tvError });

  const movieValidation = validateItems(movies.body?.items, 200);
  if (!movieValidation.ok) fail("Movies payload validation failed", movieValidation);
  const tvValidation = validateItems(tv.body?.items, 200);
  if (!tvValidation.ok) fail("TV payload validation failed", tvValidation);

  const out = {
    ok: true,
    provider,
    baseUrl,
    moviesCount: movies.body.items.length,
    tvCount: tv.body.items.length,
    samples: {
      movies: movies.body.items.slice(0, 3).map((x) => ({ rank: x.rank, id: x.id, title: x.title })),
      tv: tv.body.items.slice(0, 3).map((x) => ({ rank: x.rank, id: x.id, title: x.title })),
    },
  };
  console.log(JSON.stringify(out, null, 2));
}

main().catch((err) => fail("Probe crashed", { message: String(err?.message || err) }));

