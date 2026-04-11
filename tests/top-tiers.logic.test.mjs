import test from "node:test";
import assert from "node:assert/strict";
import { rankTopBucket } from "../src/app/topTiers.js";

function item(overrides) {
  return {
    id: 1,
    title_type: "movie",
    watched: true,
    personal_rating: 8,
    vote_average: 7,
    watched_at: "2026-04-01T00:00:00.000Z",
    rank: 10,
    ...overrides,
  };
}

test("ordena por personal_rating desc", () => {
  const input = [
    item({ id: 1, personal_rating: 7.5 }),
    item({ id: 2, personal_rating: 9.5 }),
    item({ id: 3, personal_rating: 8.3 }),
  ];
  const out = rankTopBucket(input, { isSeries: false });
  assert.deepEqual(out.map((x) => x.id), [2, 3, 1]);
});

test("desempata por vote_average desc", () => {
  const input = [
    item({ id: 10, personal_rating: 8.5, vote_average: 7.9 }),
    item({ id: 11, personal_rating: 8.5, vote_average: 8.6 }),
  ];
  const out = rankTopBucket(input, { isSeries: false });
  assert.deepEqual(out.map((x) => x.id), [11, 10]);
});

test("si empatan rating y vote_average, desempata por watched_at desc", () => {
  const input = [
    item({ id: 20, personal_rating: 9, vote_average: 8, watched_at: "2026-04-02T10:00:00.000Z" }),
    item({ id: 21, personal_rating: 9, vote_average: 8, watched_at: "2026-04-08T10:00:00.000Z" }),
  ];
  const out = rankTopBucket(input, { isSeries: false });
  assert.deepEqual(out.map((x) => x.id), [21, 20]);
});

test("filtra watched + rating válido, separa series y limita a top 5", () => {
  const mixed = [
    item({ id: 30, title_type: "movie", personal_rating: 9 }),
    item({ id: 31, title_type: "movie", personal_rating: 8 }),
    item({ id: 32, title_type: "movie", personal_rating: 7 }),
    item({ id: 33, title_type: "movie", personal_rating: 6 }),
    item({ id: 34, title_type: "movie", personal_rating: 5 }),
    item({ id: 35, title_type: "movie", personal_rating: 4 }),
    item({ id: 40, title_type: "series", personal_rating: 9.8 }),
    item({ id: 41, title_type: "series", personal_rating: 9.2 }),
    item({ id: 42, title_type: "series", personal_rating: 8.8 }),
    item({ id: 43, title_type: "series", personal_rating: 8.6 }),
    item({ id: 44, title_type: "series", personal_rating: 8.4 }),
    item({ id: 45, title_type: "series", personal_rating: 8.2 }),
    item({ id: 50, title_type: "movie", watched: false, personal_rating: 10 }),
    item({ id: 51, title_type: "series", watched: true, personal_rating: 0 }),
    item({ id: 52, title_type: "series", watched: true, personal_rating: null }),
  ];

  const movies = rankTopBucket(mixed, { isSeries: false });
  const series = rankTopBucket(mixed, { isSeries: true });

  assert.equal(movies.length, 5);
  assert.equal(series.length, 5);
  assert.deepEqual(movies.map((x) => x.id), [30, 31, 32, 33, 34]);
  assert.deepEqual(series.map((x) => x.id), [40, 41, 42, 43, 44]);
});

test("si todo empata, usa desempate estable por id", () => {
  const input = [
    item({ id: 103, rank: null, personal_rating: 9, vote_average: 8.1, watched_at: "2026-04-08T10:00:00.000Z" }),
    item({ id: 101, rank: null, personal_rating: 9, vote_average: 8.1, watched_at: "2026-04-08T10:00:00.000Z" }),
    item({ id: 102, rank: null, personal_rating: 9, vote_average: 8.1, watched_at: "2026-04-08T10:00:00.000Z" }),
  ];
  const out = rankTopBucket(input, { isSeries: false });
  assert.deepEqual(out.map((x) => x.id), [101, 102, 103]);
});

