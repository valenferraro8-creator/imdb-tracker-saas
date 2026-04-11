import test from "node:test";
import assert from "node:assert/strict";
import { getVisibleItems } from "../src/app/catalog.js";
import { personRecordId } from "../src/app/peopleFilter.js";

test("getVisibleItems: watched-unrated — solo vistas sin nota personal", () => {
  const titles = [
    { id: 1, rank: 1, name: "a" },
    { id: 2, rank: 2, name: "b" },
    { id: 3, rank: 3, name: "c" },
  ];
  const watchedMap = new Map([
    [1, true],
    [2, true],
    [3, false],
  ]);
  const personalRatingMap = new Map([[2, 8.5]]);
  const out = getVisibleItems({
    titles,
    watchedMap,
    personalRatingMap,
    filter: "watched-unrated",
    query: "",
    selectedGenre: "all",
    sort: "rank-asc",
    selectedPeopleIds: [],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 1);
});

test("getVisibleItems: búsqueda y orden por título toleran name ausente", () => {
  const titles = [
    { id: 1, rank: 1, name: "Zeta" },
    { id: 2, rank: 2 },
    { id: 3, rank: 3, name: "alfa" },
  ];
  const watchedMap = new Map();
  const out = getVisibleItems({
    titles,
    watchedMap,
    personalRatingMap: new Map(),
    filter: "all",
    query: "a",
    selectedGenre: "all",
    sort: "title-asc",
    selectedPeopleIds: [],
  });
  assert.deepEqual(
    out.map((m) => m.id),
    [3, 1],
  );
});

test("getVisibleItems: varias personas — intersección (deben cumplirse todas)", () => {
  const titles = [
    {
      id: 1,
      rank: 1,
      name: "Inception",
      director_name: "Christopher Nolan",
      cast_top: [{ name: "Leonardo DiCaprio", profile_path: "/x.jpg" }],
    },
    {
      id: 2,
      rank: 2,
      name: "Dunkirk",
      director_name: "Christopher Nolan",
      cast_top: [{ name: "Fionn Whitehead", profile_path: null }],
    },
    {
      id: 3,
      rank: 3,
      name: "Once",
      director_name: "Other",
      cast_top: [{ name: "Leonardo DiCaprio", profile_path: null }],
    },
  ];
  const nolan = personRecordId("director", "Christopher Nolan");
  const leo = personRecordId("actor", "Leonardo DiCaprio");
  const out = getVisibleItems({
    titles,
    watchedMap: new Map(),
    personalRatingMap: new Map(),
    filter: "all",
    query: "",
    selectedGenre: "all",
    sort: "rank-asc",
    selectedPeopleIds: [nolan, leo],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 1);
});
