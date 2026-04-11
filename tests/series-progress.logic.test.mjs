import test from "node:test";
import assert from "node:assert/strict";
import {
  isSeriesFullyWatched,
  getFullSeriesProgressForMarkWatched,
  getTotalEpisodesForSeries,
  sumEpisodesForCompletedSeasons,
  countWatchedFromGranular,
} from "../src/app/catalog.js";

test("isSeriesFullyWatched: película siempre true", () => {
  assert.equal(isSeriesFullyWatched({ title_type: "movie" }, { completedSeasons: [], episodesWatched: 0 }), true);
});

test("isSeriesFullyWatched: manual episodios incompleto", () => {
  const title = { title_type: "series", episodes_count: 10, seasons: [] };
  assert.equal(isSeriesFullyWatched(title, { completedSeasons: null, episodesWatched: 5 }), false);
  assert.equal(isSeriesFullyWatched(title, { completedSeasons: null, episodesWatched: 10 }), true);
});

test("isSeriesFullyWatched: desglose granular por episodio", () => {
  const title = {
    title_type: "series",
    episodes_count: 3,
    seasons: [{ season_number: 1, episode_count: 3 }],
  };
  const partial = { "1": [1, 2] };
  assert.equal(countWatchedFromGranular(title, partial), 2);
  assert.equal(
    isSeriesFullyWatched(title, { watchedEpisodes: partial, episodesWatched: 2, completedSeasons: null }),
    false
  );
  assert.equal(
    isSeriesFullyWatched(title, { watchedEpisodes: { "1": [1, 2, 3] }, episodesWatched: 3, completedSeasons: null }),
    true
  );
});

test("isSeriesFullyWatched: modo temporadas — todas marcadas", () => {
  const title = {
    title_type: "series",
    episodes_count: 5,
    seasons: [
      { season_number: 1, episode_count: 2 },
      { season_number: 2, episode_count: 3 },
    ],
  };
  assert.equal(sumEpisodesForCompletedSeasons(title, [1, 2]), 5);
  assert.equal(isSeriesFullyWatched(title, { completedSeasons: [1, 2], episodesWatched: 5 }), true);
  assert.equal(isSeriesFullyWatched(title, { completedSeasons: [1], episodesWatched: 2 }), false);
});

test("getFullSeriesProgressForMarkWatched: rellena temporadas y suma episodios", () => {
  const title = {
    title_type: "series",
    episodes_count: 5,
    seasons: [
      { season_number: 1, episode_count: 2 },
      { season_number: 2, episode_count: 3 },
    ],
  };
  const p = getFullSeriesProgressForMarkWatched(title);
  assert.deepEqual(p.completedSeasons, [1, 2]);
  assert.equal(p.episodesWatched, 5);
});

test("getFullSeriesProgressForMarkWatched: sin desglose usa total de episodios", () => {
  const title = { title_type: "series", episodes_count: 12, seasons: [] };
  const p = getFullSeriesProgressForMarkWatched(title);
  assert.equal(p.completedSeasons, null);
  assert.equal(p.episodesWatched, 12);
});

test("getTotalEpisodesForSeries: ignora TMDb S0 Specials; alinea suma con temporadas regulares", () => {
  const title = {
    title_type: "series",
    episodes_count: 13,
    seasons: [
      { season_number: 0, episode_count: 14 },
      { season_number: 1, episode_count: 13 },
    ],
  };
  assert.equal(getTotalEpisodesForSeries(title), 13);
  const p = getFullSeriesProgressForMarkWatched(title);
  assert.deepEqual(p.completedSeasons, [1]);
  assert.equal(p.episodesWatched, 13);
});
