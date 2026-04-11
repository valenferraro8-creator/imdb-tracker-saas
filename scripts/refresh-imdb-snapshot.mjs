import fs from "node:fs/promises";

function extractId(value) {
  return String(value || "").match(/tt\d{7,9}/)?.[0] || null;
}

async function main() {
  const [moviesRawPayload, seriesRaw] = await Promise.all([
    fetch("https://raw.githubusercontent.com/toedter/movies-demo/master/backend/src/main/resources/static/movie-data/movies-250.json").then((r) =>
      r.json()
    ),
    fetch("https://raw.githubusercontent.com/crazyuploader/IMDb_Top_50/main/data/top250/shows.json").then((r) => r.json()),
  ]);
  const moviesRaw = Array.isArray(moviesRawPayload?.movies) ? moviesRawPayload.movies : [];

  const movies = moviesRaw
    .map((m, idx) => ({
      rank: Number(m?.rank) || idx + 1,
      imdb_id: extractId(m?.imdbID || m?.id || m?.url),
      name: String(m?.Title || m?.name || m?.title || "").trim(),
      release_year: Number(String(m?.Year || m?.year || "").slice(0, 4)) || null,
    }))
    .filter((x) => x.imdb_id && x.name)
    .sort((a, b) => a.rank - b.rank)
    .map((x, idx) => ({ ...x, rank: idx + 1 }))
    .slice(0, 250);

  const series = (Array.isArray(seriesRaw) ? seriesRaw : [])
    .map((s, idx) => ({
      rank: idx + 1,
      imdb_id: extractId(s?.["Show Link"] || s?.url),
      name: String(s?.["Show Name"] || s?.name || s?.title || "").trim(),
      release_year: null,
    }))
    .filter((x) => x.imdb_id && x.name)
    .slice(0, 250);

  if (movies.length < 200 || series.length < 80) {
    throw new Error(`Public snapshot too short (${movies.length} movies / ${series.length} series)`);
  }

  const output = {
    imdb_top_250_movies: movies,
    imdb_top_100_series: series,
    generated_at: new Date().toISOString(),
    source: "manual_snapshot_from_public_github_feeds",
  };
  const json = JSON.stringify(output, null, 2);
  const mjs = `export default ${JSON.stringify(output)};\n`;
  await fs.mkdir("snapshots", { recursive: true });
  await fs.mkdir("netlify/functions/data", { recursive: true });
  await fs.writeFile("snapshots/imdb-snapshot.json", json, "utf8");
  await fs.writeFile("netlify/functions/data/imdb-chart-snapshot.json", json, "utf8");
  await fs.writeFile("netlify/functions/data/imdb-chart-snapshot.mjs", mjs, "utf8");
  console.log(
    JSON.stringify(
      {
        ok: true,
        paths: [
          "snapshots/imdb-snapshot.json",
          "netlify/functions/data/imdb-chart-snapshot.json",
          "netlify/functions/data/imdb-chart-snapshot.mjs",
        ],
        movies: movies.length,
        series: series.length,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: String(error?.message || error) }, null, 2));
  process.exit(1);
});

