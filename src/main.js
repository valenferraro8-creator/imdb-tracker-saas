import "./style.css";
import { translate } from "./app/i18n";
import { escapeHtml } from "./app/utils";
import { buildPeopleIndex, titleMatchesPerson } from "./app/peopleFilter.js";
import { mergeCreditsIntoTitles, saveTitleCredits } from "./app/creditsStore.js";
import { rankTopBucket } from "./app/topTiers.js";
import { createHandleUserProgressRealtime } from "./app/realtimeUserProgress.js";
import { deriveTopReason } from "./app/topTiersCopy.js";
import {
  authSessionCheckTemplate,
  authTemplate,
  appTemplate,
  detailModalTemplate,
  gridPaintSignature,
  paintGrid,
  paintSingleCard,
  gridSkeletonTemplate,
  topTiersTemplate,
} from "./app/ui";
import { bindAuthEvents } from "./app/auth";
import { loadOwnProfile, loadPublicProfile, saveProfileSettings, uploadProfileMedia } from "./app/profile";
import {
  fetchFollowingProfiles,
  searchPublicProfiles,
  followProfile,
  unfollowProfile,
  fetchFollowingActivityFeed,
  fetchProfileFollowCounts,
} from "./app/social";
import {
  fetchTitleDetails,
  fetchTmdbCreditsClient,
  titlesMissingCredits,
  fetchTmdbTvDetailClient,
  getAvailableGenres,
  getVisibleItems,
  loadActivityInteractions,
  loadCatalogAndProgress,
  loadLatestSync,
  loadTopTierCandidates,
  triggerAdminRankingSync,
  triggerAdminImportImdbSnapshot,
  triggerAdminMetadataBackfillChunk,
  triggerAdminRepairCatalogMetadata,
  triggerAdminCatalogAudit,
  triggerAdminRehydrateEmptyTitles,
  buildPublicImdbSnapshot,
  addActivityComment as persistActivityComment,
  deleteActivityComment as persistDeleteActivityComment,
  migrateLegacyStorageOnce,
  savePersonalNote as persistPersonalNote,
  savePersonalRating as persistPersonalRating,
  saveWatchedDateOnly,
  toggleActivityLike as persistActivityLike,
  setupRealtime,
  teardownRealtime,
  toggleWatched,
  saveEpisodesWatched,
  saveSeriesProgress,
  fetchTmdbTvSeasonClient,
  normalizeWatchedEpisodesJson,
  countWatchedFromGranular,
  sumEpisodesForCompletedSeasons,
  getFullSeriesProgressForMarkWatched,
  getTotalEpisodesForSeries,
  needsWatchedSeriesProgressBackfill,
  isSeriesFullyWatched,
  progressTitleKey,
  regularSeasonsList,
  stripSeasonZeroSeasons,
  stripSeasonsFromTitlesArray,
} from "./app/catalog";
import { isAdminEmail } from "./app/admin";
import { createFocusTrap } from "./app/modalA11y";
import { hasConfig, supabase } from "./app/supabase";

const CATALOG_LIST_IDS = new Set(["imdb_top_250_movies", "imdb_top_100_series"]);
const CATALOG_FILTERS = new Set(["all", "unwatched", "watched", "watched-unrated"]);
const CATALOG_SORTS = new Set(["rank-asc", "rank-desc", "year-desc", "year-asc", "title-asc", "rating-desc"]);

function readInitialCatalogPrefs(isPublicView) {
  if (isPublicView) {
    return {
      listId: "imdb_top_250_movies",
      filter: "all",
      selectedGenre: "all",
      sort: "rank-asc",
    };
  }
  const listId = localStorage.getItem("catalogListId");
  const filter = localStorage.getItem("catalogFilter");
  const sort = localStorage.getItem("catalogSort");
  const genre = localStorage.getItem("catalogGenre");
  return {
    listId: CATALOG_LIST_IDS.has(listId) ? listId : "imdb_top_250_movies",
    filter: CATALOG_FILTERS.has(filter) ? filter : "all",
    sort: CATALOG_SORTS.has(sort) ? sort : "rank-asc",
    selectedGenre: genre && String(genre).trim() ? String(genre).trim() : "all",
  };
}

const publicUsernameParam = new URLSearchParams(window.location.search).get("u");
const initialCatalog = readInitialCatalogPrefs(Boolean(publicUsernameParam));

let detailModalReturnFocusEl = null;
let detailModalFocusTrapRelease = null;
let activityCommentsModalReturnFocusEl = null;
let activityCommentsFocusTrapRelease = null;

const state = {
  /** false hasta que termine getSession() inicial; evita pintar login/app antes de leer el storage */
  authSessionReady: false,
  session: null,
  profile: null,
  listId: initialCatalog.listId,
  filter: initialCatalog.filter,
  selectedGenre: initialCatalog.selectedGenre,
  sort: initialCatalog.sort,
  query: "",
  titles: [],
  watchedMap: new Map(),
  watchedAtMap: new Map(),
  personalRatingMap: new Map(),
  personalNoteMap: new Map(),
  episodesWatchedMap: new Map(),
  completedSeasonsMap: new Map(),
  watchedEpisodesMap: new Map(),
  liveChannel: null,
  selectedTitleId: null,
  latestSync: null,
  lang: localStorage.getItem("lang") || "es",
  publicUsername: publicUsernameParam,
  publicOwnerId: null,
  loading: false,
  catalogLoadRetryable: false,
  errorMessage: "",
  toast: null,
  detailLoading: false,
  /** progressTitleKey mientras applyToggle persiste visto en red; UI muestra aria-busy en ese botón */
  watchToggleBusyId: null,
  detailCache: new Map(),
  justWatchedIds: new Set(),
  watchAnimTimers: new Map(),
  ignoreRealtimeUntilMs: 0,
  availableGenres: [],
  ratingHoverMap: new Map(),
  ratingSaveStateByTitle: new Map(),
  noteSaveStateByTitle: new Map(),
  topTierCandidates: [],
  topTiersMovies: [],
  topTiersSeries: [],
  recentActivity: [],
  activityLikes: new Set(),
  activityCommentsByTitle: new Map(),
  activityCountsByTitle: new Map(),
  activityCommentsModalTitleId: null,
  activityCommentOpenTitleId: null,
  activityCommentDraftByTitle: new Map(),
  activityCommentSubmittingIds: new Set(),
  /* Oculto por defecto (p. ej. usuarios nuevos); solo visible si ya eligieron mostrarlo ("0"). */
  showProfileSettings: localStorage.getItem("profileSettingsHidden") === "0",
  showTopTiers: localStorage.getItem("topTiersHidden") !== "1",
  /** Panel Social (búsqueda, seguidos, feed); oculto si socialPanelHidden === "1". */
  showSocialPanel: localStorage.getItem("socialPanelHidden") !== "1",
  adminSyncRunning: false,
  adminSyncProgressPct: 0,
  adminSyncProgressText: "",
  isOwnProfile: false,
  isActivityVisible: true,
  watchDateInputByTitle: new Map(),
  /** Admin: ocultar línea "Latest sync" (persistente). */
  navSyncHidden: localStorage.getItem("navSyncHidden") === "1",
  pendingGridRefresh: false,
  /** filtros por persona: { id, name, profile_path, role }[] */
  selectedPeople: [],
  /** tras refreshCatalog, rehidratar chips desde sessionStorage para este listId */
  restorePeopleFromSessionAfterCatalog: false,
  /** director/cast precargados al hover (titleId -> { director_name, director_profile_path, cast_top, cachedAt }) */
  creditsPrefetchCache: new Map(),
  /** carga masiva de créditos TMDb: null | { active, done, total } */
  creditsBackfill: null,
  activeCatalogRequestSeq: 0,
  realtimeUserProgressQueue: [],
  /** Social: seguimiento y búsqueda de perfiles públicos */
  followingProfiles: [],
  followingIds: new Set(),
  socialSearchQuery: "",
  socialSearchResults: null,
  socialSearchLoading: false,
  profileFollowCounts: null,
  followingFeedItems: [],
  followingFeedOffset: 0,
  followingFeedHasMore: true,
  followingFeedLoading: false,
};

function persistCatalogPrefs() {
  if (state.publicUsername) return;
  try {
    localStorage.setItem("catalogListId", state.listId);
    localStorage.setItem("catalogFilter", state.filter);
    localStorage.setItem("catalogSort", state.sort);
    localStorage.setItem("catalogGenre", state.selectedGenre);
  } catch {
    /* ignore */
  }
}

let creditsBackfillAbort = null;
let appLifecycleAbort = null;
let lastGridPaintSignature = "";
let lastGridVisibleIdsKey = "";
let gridRootDelegationBound = false;
let toolbarDelegationBound = false;
let navbarActionsDelegationBound = false;
let socialDelegationBound = false;
let recoverInteractiveUiRaf = null;
const prefetchTimersByCardOpen = new WeakMap();
const detailPrefetchTimersByCardOpen = new WeakMap();
let imageFallbackDelegationBound = false;
let searchInputDebounceTimer = null;
const SEARCH_DEBOUNCE_MS = 280;

/** Último listId solicitado al cambiar de lista películas ↔ series; evita perder clics si `state.loading` era true. */
let pendingToolbarListId = null;
let toolbarListSwitchActive = false;
/** Scroll de página guardado al abrir el modal de ficha para restaurarlo al cerrar. */
let catalogScrollYToRestore = null;
/** Captura scroll en pointerdown (capture) antes del scroll-into-view del botón al hacer clic. */
let pendingCatalogScrollForCardOpen = null;
let catalogRefreshRequestSeq = 0;
let realtimeQueueDrainInFlight = false;

function t(key, vars = {}) {
  return translate(state.lang, key, vars);
}

function todayInputDateLocal() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function normalizeInputDate(value) {
  const v = String(value || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "";
}

function inputDateToIsoPreserveLocalDay(value) {
  const clean = normalizeInputDate(value);
  if (!clean) return "";
  const [y, m, d] = clean.split("-").map((n) => Number(n));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return "";
  const localMidnight = new Date(y, m - 1, d, 0, 0, 0, 0);
  return new Date(localMidnight.getTime() - localMidnight.getTimezoneOffset() * 60000).toISOString();
}

function isoToInputDateLocal(value) {
  const parsed = Date.parse(String(value || ""));
  if (!Number.isFinite(parsed)) return "";
  const dt = new Date(parsed);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getWatchDateInputForTitle(titleId) {
  const tid = progressTitleKey(titleId);
  const fromState = normalizeInputDate(state.watchDateInputByTitle.get(tid));
  if (fromState) return fromState;
  const watchedAt = state.watchedAtMap.get(tid);
  const fromHistory = normalizeInputDate(isoToInputDateLocal(watchedAt));
  return fromHistory || todayInputDateLocal();
}

function setWatchDateInputForTitle(titleId, value) {
  const clean = normalizeInputDate(value) || todayInputDateLocal();
  state.watchDateInputByTitle.set(progressTitleKey(titleId), clean);
}

function computeViewFlags() {
  const sessionUserId = state.session?.user?.id || null;
  state.isOwnProfile = Boolean(sessionUserId && (!state.publicUsername || sessionUserId === state.publicOwnerId));
}

async function refreshSocialGraph() {
  if (!state.session?.user?.id) {
    state.followingProfiles = [];
    state.followingIds = new Set();
    return;
  }
  try {
    const list = await fetchFollowingProfiles({ supabase, followerId: state.session.user.id });
    state.followingProfiles = list;
    state.followingIds = new Set(list.map((p) => p.id));
  } catch {
    state.followingProfiles = [];
    state.followingIds = new Set();
  }
}

async function runSocialSearch() {
  const input = document.getElementById("social-search-input");
  const q = String(input?.value ?? state.socialSearchQuery ?? "").trim();
  state.socialSearchQuery = q;
  if (q.length < 1) {
    state.socialSearchResults = null;
    render();
    return;
  }
  state.socialSearchLoading = true;
  render();
  try {
    state.socialSearchResults = await searchPublicProfiles({ supabase, query: q, limit: 24 });
  } catch {
    state.socialSearchResults = [];
    showToast(t("socialSearchError"), "error");
  } finally {
    state.socialSearchLoading = false;
    render();
  }
}

async function handleFollowToggle(targetUserId) {
  const uid = state.session?.user?.id;
  if (!uid || !targetUserId || targetUserId === uid) return;
  const isF = state.followingIds.has(targetUserId);
  try {
    if (isF) {
      const { error } = await unfollowProfile({ supabase, followerId: uid, followingId: targetUserId });
      if (error) throw error;
    } else {
      const { error } = await followProfile({ supabase, followerId: uid, followingId: targetUserId });
      if (error) throw error;
    }
    await refreshSocialGraph();
    await loadFollowingFeedInitial();
    if (state.profile?.id) {
      await refreshProfileFollowCounts(state.profile.id);
    }
    await refreshActivityInteractions();
  } catch {
    showToast(t("socialFollowError"), "error");
  }
  render();
}

async function refreshProfileFollowCounts(profileUserId) {
  if (!profileUserId) {
    state.profileFollowCounts = null;
    return;
  }
  try {
    state.profileFollowCounts = await fetchProfileFollowCounts({ supabase, profileUserId });
  } catch {
    state.profileFollowCounts = null;
  }
}

async function loadFollowingFeedInitial() {
  if (!state.session || state.publicUsername) {
    state.followingFeedItems = [];
    state.followingFeedOffset = 0;
    state.followingFeedHasMore = false;
    state.followingFeedLoading = false;
    return;
  }
  state.followingFeedLoading = true;
  state.followingFeedOffset = 0;
  state.followingFeedItems = [];
  state.followingFeedHasMore = true;
  try {
    const rows = await fetchFollowingActivityFeed({ supabase, limit: 15, offset: 0 });
    state.followingFeedItems = rows;
    state.followingFeedOffset = rows.length;
    state.followingFeedHasMore = rows.length >= 15;
  } catch {
    state.followingFeedItems = [];
    state.followingFeedHasMore = false;
  } finally {
    state.followingFeedLoading = false;
  }
}

async function loadMoreFollowingFeed() {
  if (!state.session || state.publicUsername || state.followingFeedLoading || !state.followingFeedHasMore) return;
  state.followingFeedLoading = true;
  render();
  try {
    const more = await fetchFollowingActivityFeed({
      supabase,
      limit: 15,
      offset: state.followingFeedOffset,
    });
    state.followingFeedItems = [...state.followingFeedItems, ...more];
    state.followingFeedOffset = state.followingFeedOffset + more.length;
    state.followingFeedHasMore = more.length >= 15;
  } catch {
    showToast(t("socialFeedLoadError"), "error");
  } finally {
    state.followingFeedLoading = false;
    render();
    await refreshActivityInteractions();
  }
}

function activityVisibilityStorageKey(ownerId) {
  return `activityVisibility:${String(ownerId || "").trim()}`;
}

function readActivityVisibilityLocal(ownerId) {
  try {
    const raw = localStorage.getItem(activityVisibilityStorageKey(ownerId));
    if (raw === "1") return true;
    if (raw === "0") return false;
    return null;
  } catch {
    return null;
  }
}

function writeActivityVisibilityLocal(ownerId, value) {
  try {
    localStorage.setItem(activityVisibilityStorageKey(ownerId), value ? "1" : "0");
  } catch {
    // ignore storage failures
  }
}

async function refreshActivityVisibilityPreference(ownerId) {
  state.isActivityVisible = true;
  const id = String(ownerId || "").trim();
  if (!id) return;
  const local = readActivityVisibilityLocal(id);
  if (typeof local === "boolean") state.isActivityVisible = local;
  const res = await supabase.from("profiles").select("activity_visible").eq("id", id).maybeSingle();
  if (res.error) return;
  if (res.data && typeof res.data.activity_visible === "boolean") {
    state.isActivityVisible = res.data.activity_visible;
    writeActivityVisibilityLocal(id, state.isActivityVisible);
  }
}

async function persistActivityVisibilityPreference(nextVisible) {
  if (!state.session?.user?.id) return { error: null };
  const ownerId = state.session.user.id;
  const { error } = await supabase
    .from("profiles")
    .update({ activity_visible: Boolean(nextVisible) })
    .eq("id", ownerId);
  if (!error) {
    writeActivityVisibilityLocal(ownerId, Boolean(nextVisible));
    return { error: null };
  }
  const msg = String(error?.message || "").toLowerCase();
  const isMissingColumn =
    msg.includes("activity_visible") &&
    (msg.includes("column") || msg.includes("does not exist") || msg.includes("schema cache"));
  if (isMissingColumn) {
    // Backward-compatible fallback for projects that still lack the column.
    writeActivityVisibilityLocal(ownerId, Boolean(nextVisible));
    return { error: null };
  }
  return { error };
}

function forceCloseTransientOverlays() {
  // These transient overlays are safe to close on tab resume and are the main source
  // of click interception when the page wakes up from background throttling.
  state.activityCommentsModalTitleId = null;
  const dropdown = document.querySelector("#people-filter-dropdown");
  const peopleInput = document.querySelector("#people-filter-input");
  if (dropdown) dropdown.hidden = true;
  if (peopleInput) peopleInput.setAttribute("aria-expanded", "false");
}

function cleanupOrphanBlockingLayers() {
  const detailBackdrop = document.querySelector("#detail-modal-backdrop");
  if (!state.selectedTitleId && detailBackdrop) detailBackdrop.remove();
  const commentsBackdrop = document.querySelector("#activity-comments-backdrop");
  if (!state.activityCommentsModalTitleId && commentsBackdrop) commentsBackdrop.remove();
}

function bindAppLifecycleEvents() {
  appLifecycleAbort?.abort();
  appLifecycleAbort = new AbortController();
  const { signal } = appLifecycleAbort;

  const recoverInteractiveUi = () => {
    if (recoverInteractiveUiRaf != null) cancelAnimationFrame(recoverInteractiveUiRaf);
    recoverInteractiveUiRaf = requestAnimationFrame(() => {
      recoverInteractiveUiRaf = null;
      forceCloseTransientOverlays();
      cleanupOrphanBlockingLayers();
      render();
    });
  };

  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState !== "visible") return;
      recoverInteractiveUi();
    },
    { signal }
  );

  window.addEventListener(
    "focus",
    () => {
      if (document.visibilityState !== "visible") return;
      recoverInteractiveUi();
    },
    { signal }
  );

  window.addEventListener(
    "pageshow",
    () => {
      recoverInteractiveUi();
    },
    { signal }
  );
}

const SELECTED_PEOPLE_SS_KEY = "imdb-tracker:selected-people-v1";

function readSelectedPeopleMap() {
  try {
    const raw = sessionStorage.getItem(SELECTED_PEOPLE_SS_KEY);
    if (!raw) return {};
    const o = JSON.parse(raw);
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}

function writeSelectedPeopleMap(map) {
  try {
    sessionStorage.setItem(SELECTED_PEOPLE_SS_KEY, JSON.stringify(map));
  } catch {
    // ignore quota / private mode
  }
}

function pruneSelectedPeople(people) {
  const arr = Array.isArray(people) ? people : [];
  if (!state.titles.length) return [];
  return arr.filter((p) => p && p.id && state.titles.some((t) => titleMatchesPerson(t, p.id)));
}

function saveCurrentSelectedPeopleToSession() {
  const map = readSelectedPeopleMap();
  map[state.listId] = state.selectedPeople || [];
  writeSelectedPeopleMap(map);
}

function applySelectedPeopleAfterCatalogLoad() {
  if (state.restorePeopleFromSessionAfterCatalog) {
    state.restorePeopleFromSessionAfterCatalog = false;
    const stored = readSelectedPeopleMap()[state.listId];
    state.selectedPeople = pruneSelectedPeople(Array.isArray(stored) ? stored : []);
  } else {
    state.selectedPeople = pruneSelectedPeople(state.selectedPeople);
  }
  saveCurrentSelectedPeopleToSession();
}

function persistTitleCreditsIfAny(titleId, idx) {
  const row = state.titles[idx];
  if (!row) return;
  if (row.director_name || (Array.isArray(row.cast_top) && row.cast_top.length)) {
    saveTitleCredits(titleId, {
      director_name: row.director_name,
      director_profile_path: row.director_profile_path,
      cast_top: row.cast_top,
    });
  }
}

/** Actualiza fotos en chips cuando el índice de personas ya tiene profile_path (p. ej. tras cargar créditos TMDb). */
function enrichSelectedPeopleFromIndex() {
  if (!state.selectedPeople?.length || !state.titles?.length) return;
  const byId = new Map(buildPeopleIndex(state.titles).map((p) => [p.id, p]));
  let changed = false;
  const next = state.selectedPeople.map((p) => {
    const f = byId.get(p.id);
    if (f?.profile_path && !p.profile_path) {
      changed = true;
      return { ...p, profile_path: f.profile_path };
    }
    return p;
  });
  if (changed) {
    state.selectedPeople = next;
    saveCurrentSelectedPeopleToSession();
  }
}

function refreshPeopleFilterDropdownIfFocused() {
  const input = document.querySelector("#people-filter-input");
  if (!input || document.activeElement !== input) return;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** ~40 req / 10s en TMDb: espaciar peticiones para no saturar la cuota. */
const CREDITS_BACKFILL_DELAY_MS = 260;

function abortCreditsBackfill() {
  creditsBackfillAbort?.abort();
  creditsBackfillAbort = null;
  if (state.creditsBackfill?.active) state.creditsBackfill = null;
}

function startCreditsBackfillIfNeeded() {
  if (!import.meta.env.VITE_TMDB_API_KEY) return;
  if (state.creditsBackfill?.active) return;
  const missing = titlesMissingCredits(state.titles);
  if (!missing.length) return;

  state.creditsBackfill = { active: true, done: 0, total: missing.length };
  creditsBackfillAbort = new AbortController();
  void runCreditsBackfill(missing, creditsBackfillAbort.signal);
}

async function runCreditsBackfill(missing, signal) {
  const total = missing.length;
  let done = 0;
  let first = true;
  try {
    for (const title of missing) {
      if (signal.aborted) break;
      if (!first) await new Promise((r) => setTimeout(r, CREDITS_BACKFILL_DELAY_MS));
      first = false;
      if (signal.aborted) break;

      const c = await fetchTmdbCreditsClient({ tmdbId: title.tmdb_id, titleType: title.title_type });
      done++;
      if (c && (c.director_name || (c.cast_top && c.cast_top.length))) {
        const idx = state.titles.findIndex((x) => x.id === title.id);
        if (idx >= 0) {
          state.titles[idx] = {
            ...state.titles[idx],
            director_name: state.titles[idx].director_name || c.director_name,
            director_profile_path: state.titles[idx].director_profile_path || c.director_profile_path,
            cast_top:
              Array.isArray(state.titles[idx].cast_top) && state.titles[idx].cast_top.length
                ? state.titles[idx].cast_top
                : c.cast_top || [],
          };
          persistTitleCreditsIfAny(title.id, idx);
          state.creditsPrefetchCache.set(title.id, {
            director_name: state.titles[idx].director_name,
            director_profile_path: state.titles[idx].director_profile_path,
            cast_top: state.titles[idx].cast_top,
            cachedAt: Date.now(),
          });
        }
      }

      state.creditsBackfill = { active: true, done, total };
      const statusEl = document.querySelector("#credits-backfill-status");
      if (statusEl) {
        statusEl.textContent = t("creditsBackfillProgress", { done, total });
      } else if (done % 25 === 0) {
        renderGrid();
      }
      if (done % 15 === 0) {
        refreshPeopleFilterDropdownIfFocused();
      }
    }
  } finally {
    creditsBackfillAbort = null;
    state.creditsBackfill = null;
    render();
    renderGrid();
    refreshPeopleFilterDropdownIfFocused();
  }
}

let peopleFilterOutsideAbort;
function bindPeopleFilterEvents() {
  peopleFilterOutsideAbort?.abort();
  peopleFilterOutsideAbort = new AbortController();
  const { signal } = peopleFilterOutsideAbort;

  const input = document.querySelector("#people-filter-input");
  const dropdown = document.querySelector("#people-filter-dropdown");
  if (!input || !dropdown) return;

  function openDropdown() {
    dropdown.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  function closeDropdown() {
    dropdown.hidden = true;
    input.setAttribute("aria-expanded", "false");
  }

  function selectedIds() {
    return new Set((state.selectedPeople || []).map((p) => p.id));
  }

  function filterOptions(q) {
    const sel = selectedIds();
    const needle = q.trim().toLowerCase();
    return buildPeopleIndex(state.titles).filter((p) => {
      if (sel.has(p.id)) return false;
      if (!needle) return true;
      return p.name.toLowerCase().includes(needle);
    });
  }

  function fullPeopleIndex() {
    return buildPeopleIndex(state.titles);
  }

  function optionAvatar(p) {
    if (p.profile_path) {
      const initials = String(p.name || "?")
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => w[0])
        .join("")
        .slice(0, 2)
        .toUpperCase();
      return `<img class="people-filter-option-img" src="https://image.tmdb.org/t/p/w185${escapeHtml(p.profile_path)}" alt="" loading="lazy" data-img-fallback-class="people-filter-option-fallback" data-img-fallback-text="${escapeHtml(initials || "?")}" />`;
    }
    const initials = String(p.name || "?")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase();
    return `<span class="people-filter-option-fallback">${escapeHtml(initials || "?")}</span>`;
  }

  function renderDropdown() {
    const index = fullPeopleIndex();
    const opts = filterOptions(input.value).slice(0, 80);

    if (!index.length) {
      dropdown.innerHTML = `<div class="people-filter-hint" role="status">${escapeHtml(t("peopleFilterEmptyIndex"))}</div>`;
      openDropdown();
      return;
    }

    if (!opts.length) {
      const q = input.value.trim();
      if (index.length && !q && index.every((p) => selectedIds().has(p.id))) {
        dropdown.innerHTML = `<div class="people-filter-hint" role="status">${escapeHtml(t("peopleFilterAllSelected"))}</div>`;
      } else {
        dropdown.innerHTML = `<div class="people-filter-hint" role="status">${escapeHtml(t("peopleFilterNoMatches"))}</div>`;
      }
      openDropdown();
      return;
    }

    dropdown.innerHTML = opts
      .map(
        (p) => `
      <button type="button" role="option" class="people-filter-option" data-person-id="${escapeHtml(p.id)}" data-person-name="${escapeHtml(p.name)}" data-person-role="${escapeHtml(p.role)}" data-person-profile="${escapeHtml(p.profile_path || "")}">
        <span class="people-filter-option-avatar">${optionAvatar(p)}</span>
        <span class="people-filter-option-text">
          <span class="people-filter-option-name">${escapeHtml(p.name)}</span>
          <span class="people-filter-option-role">${escapeHtml(p.role === "director" ? t("peopleFilterRoleDirector") : t("peopleFilterRoleActor"))}</span>
        </span>
      </button>`
      )
      .join("");
    openDropdown();
  }

  input.addEventListener("input", () => {
    renderDropdown();
  });

  input.addEventListener("focus", () => {
    if (input.value.trim()) renderDropdown();
    else closeDropdown();
  });

  dropdown.addEventListener("click", (e) => {
    const btn = e.target.closest(".people-filter-option");
    if (!btn) return;
    const id = btn.dataset.personId;
    const name = btn.dataset.personName;
    const role = btn.dataset.personRole;
    const profile = btn.dataset.personProfile || "";
    if (!id || !name || !role) return;
    const person = { id, name, profile_path: profile || null, role };
    if (!state.selectedPeople) state.selectedPeople = [];
    if (state.selectedPeople.some((x) => x.id === person.id)) return;
    state.selectedPeople.push(person);
    input.value = "";
    closeDropdown();
    saveCurrentSelectedPeopleToSession();
    render();
    renderGrid();
  });

  function closeDropdownIfOutside(target) {
    if (dropdown.hidden) return;
    const combo = target?.closest?.(".people-filter-combo");
    if (!combo) closeDropdown();
  }

  document.addEventListener(
    "click",
    (e) => {
      const remove = e.target.closest(".people-filter-chip-remove");
      if (remove && remove.closest("#people-filter-chips")) {
        const id = remove.dataset.personId;
        state.selectedPeople = (state.selectedPeople || []).filter((p) => p.id !== id);
        saveCurrentSelectedPeopleToSession();
        render();
        renderGrid();
        return;
      }
      closeDropdownIfOutside(e.target);
    },
    { signal }
  );

  document.addEventListener(
    "pointerdown",
    (e) => {
      const remove = e.target.closest?.(".people-filter-chip-remove");
      if (remove && remove.closest("#people-filter-chips")) return;
      closeDropdownIfOutside(e.target);
    },
    { signal, capture: true }
  );

  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape") return;
      if (dropdown.hidden) return;
      closeDropdown();
      input.blur();
    },
    { signal }
  );
}

function setLang(lang) {
  const raw = String(lang || "es").trim();
  const base = raw.split("-")[0].toLowerCase();
  state.lang = base === "en" ? "en" : "es";
  localStorage.setItem("lang", state.lang);
}

function getAuthRedirectUrl() {
  return `${window.location.origin}${window.location.pathname}`;
}

function bindImageFallbackDelegation() {
  if (imageFallbackDelegationBound) return;
  imageFallbackDelegationBound = true;
  document.addEventListener(
    "error",
    (event) => {
      const img = event.target;
      if (!(img instanceof HTMLImageElement)) return;
      if (img.dataset.imgFallbackDone === "1") return;
      const fallbackClass = String(img.dataset.imgFallbackClass || "").trim();
      if (!fallbackClass) return;
      img.dataset.imgFallbackDone = "1";
      img.setAttribute("aria-hidden", "true");
      img.style.display = "none";
      const tag = fallbackClass.includes("avatar") || fallbackClass.includes("chip-fallback") ? "span" : "div";
      const fallback = document.createElement(tag);
      fallback.className = fallbackClass;
      fallback.textContent = String(img.dataset.imgFallbackText || img.alt || "").trim();
      img.insertAdjacentElement("afterend", fallback);
    },
    true
  );
}

async function bootstrap() {
  bindImageFallbackDelegation();
  if (!hasConfig) {
    document.querySelector("#app").innerHTML = `
      <main class="screen center">
        <section class="panel">
          <h1>${t("configMissing")}</h1>
          <p>${t("configHint")}</p>
</section>
      </main>
    `;
    return;
  }

  state.authSessionReady = false;
  const appRoot = document.querySelector("#app");
  appRoot.innerHTML = authSessionCheckTemplate({ t });

  const { data } = await supabase.auth.getSession();
  state.session = data.session;
  state.realtimeUserProgressQueue = [];
  computeViewFlags();

  if (state.session && !state.publicUsername) {
    state.profile = await loadOwnProfile({ supabase, session: state.session, lang: state.lang, setLang });
    computeViewFlags();
    await refreshActivityVisibilityPreference(state.session.user.id);
    state.restorePeopleFromSessionAfterCatalog = true;
    await safeRefreshCatalog();
    state.liveChannel = setupRealtime({
      supabase,
      userId: state.session.user.id,
      onChange: handleUserProgressRealtime,
    });
  } else if (state.publicUsername) {
    const publicProfile = await loadPublicProfile({ supabase, username: state.publicUsername });
    if (publicProfile) {
      state.publicOwnerId = publicProfile.id;
      state.profile = publicProfile;
      setLang(publicProfile.preferred_language || state.lang);
      computeViewFlags();
      await refreshActivityVisibilityPreference(publicProfile.id);
      state.restorePeopleFromSessionAfterCatalog = true;
      await safeRefreshCatalog();
    } else {
      state.publicUsername = null;
      computeViewFlags();
    }
  }

  if (state.session) {
    await refreshSocialGraph();
  }
  if (state.profile?.id) {
    await refreshProfileFollowCounts(state.profile.id);
  }

  state.authSessionReady = true;
  render();
  bindAppLifecycleEvents();

  supabase.auth.onAuthStateChange(async (event, session) => {
    if (event === "INITIAL_SESSION") {
      state.session = session;
      computeViewFlags();
      return;
    }
    if (event === "TOKEN_REFRESHED") {
      state.session = session;
      return;
    }

    state.session = session;
    state.realtimeUserProgressQueue = [];
    teardownRealtime({ supabase, channel: state.liveChannel });
    state.liveChannel = null;
    state.selectedTitleId = null;

    if (state.publicUsername) {
      computeViewFlags();
      render();
      return;
    }

    if (session) {
      state.profile = await loadOwnProfile({ supabase, session, lang: state.lang, setLang });
      computeViewFlags();
      await refreshActivityVisibilityPreference(session.user.id);
      state.restorePeopleFromSessionAfterCatalog = true;
      await safeRefreshCatalog();
      await refreshSocialGraph();
      if (state.profile?.id) {
        await refreshProfileFollowCounts(state.profile.id);
      }
      state.liveChannel = setupRealtime({
        supabase,
        userId: session.user.id,
        onChange: handleUserProgressRealtime,
      });
    } else {
      abortCreditsBackfill();
      state.profile = null;
      state.followingProfiles = [];
      state.followingIds = new Set();
      state.socialSearchResults = null;
      state.profileFollowCounts = null;
      state.followingFeedItems = [];
      state.followingFeedOffset = 0;
      state.followingFeedHasMore = true;
      state.followingFeedLoading = false;
      computeViewFlags();
      state.titles = [];
      state.watchedMap = new Map();
      state.watchedAtMap = new Map();
      state.watchDateInputByTitle = new Map();
      state.episodesWatchedMap = new Map();
      state.completedSeasonsMap = new Map();
      state.watchedEpisodesMap = new Map();
    }
    render();
  });
}

function render() {
  const app = document.querySelector("#app");
  if (hasConfig && !state.authSessionReady) {
    app.innerHTML = authSessionCheckTemplate({ t });
    return;
  }
  if (!state.session && !state.publicUsername) {
    detailModalFocusTrapRelease?.({ restoreFocus: false });
    activityCommentsFocusTrapRelease?.({ restoreFocus: false });
    detailModalFocusTrapRelease = null;
    activityCommentsFocusTrapRelease = null;
    lastGridPaintSignature = "";
    app.innerHTML = authTemplate({ state, t });
    bindAuthEvents({
      formSelector: "#auth-form",
      messageSelector: "#auth-msg",
      t,
      supabase,
      getRedirectUrl: getAuthRedirectUrl,
    });
    bindLangEvents();
    return;
  }

  detailModalFocusTrapRelease?.({ restoreFocus: false });
  activityCommentsFocusTrapRelease?.({ restoreFocus: false });
  detailModalFocusTrapRelease = null;
  activityCommentsFocusTrapRelease = null;

  lastGridPaintSignature = "";
  if (!state.selectedTitleId) catalogScrollYToRestore = null;
  enrichSelectedPeopleFromIndex();
  app.innerHTML = appTemplate({ state, t });
  bindLangEvents();
  bindSharedEvents();
  bindPeopleFilterEvents();
  bindActivityEvents();
  if (!state.publicUsername) bindProfileEvents();
  renderTopTiers();
  renderGrid();
  renderModal();
  setupActivityCommentsFocusTrap();
  renderToast();
}

function bindLangEvents() {
  document.querySelectorAll("[data-lang-select]").forEach((select) => {
    select.addEventListener("change", (event) => {
      setLang(event.target.value);
      // Repintar ya: antes el `await` a Supabase / detalle podía fallar o demorar y nunca se llegaba a `render()`.
      render();
      void (async () => {
        try {
          if (state.session && state.profile) {
            const { error } = await supabase
              .from("profiles")
              .update({ preferred_language: state.lang })
              .eq("id", state.session.user.id);
            if (!error) {
              state.profile = { ...state.profile, preferred_language: state.lang };
            }
          }
          if (state.selectedTitleId) {
            await ensureDetailMetadata(state.selectedTitleId, { force: true });
          }
        } catch (e) {
          console.error(e);
          render();
        }
      })();
    });
  });
}

function handleToolbarListSwitch(nextListId) {
  const id = String(nextListId || "").trim();
  if (id !== "imdb_top_250_movies" && id !== "imdb_top_100_series") return;
  pendingToolbarListId = id;
  void drainToolbarListSwitchQueue();
}

async function drainToolbarListSwitchQueue() {
  if (toolbarListSwitchActive) return;
  toolbarListSwitchActive = true;
  try {
    while (pendingToolbarListId) {
      const target = pendingToolbarListId;
      pendingToolbarListId = null;
      if (target === state.listId) continue;
      await runToolbarListSwitch(target);
    }
  } finally {
    toolbarListSwitchActive = false;
    if (pendingToolbarListId) {
      void drainToolbarListSwitchQueue();
    }
  }
}

async function runToolbarListSwitch(nextListId) {
  if (nextListId === state.listId) return;
  const previousList = state.listId;
  abortCreditsBackfill();
  state.errorMessage = "";
  state.catalogLoadRetryable = false;
  state.selectedTitleId = null;
  state.listId = nextListId;
  state.restorePeopleFromSessionAfterCatalog = true;
  /* Evita stats/grid obsoletos (ej. 28/250) mientras carga la otra lista */
  lastGridPaintSignature = "";
  state.titles = [];
  state.watchedMap = new Map();
  state.watchedAtMap = new Map();
  state.personalRatingMap = new Map();
  state.personalNoteMap = new Map();
  state.episodesWatchedMap = new Map();
  state.completedSeasonsMap = new Map();
  state.watchedEpisodesMap = new Map();
  state.watchDateInputByTitle = new Map();
  state.justWatchedIds = new Set();
  state.loading = true;
  render();

  const ok = await safeRefreshCatalog();
  if (!ok) {
    state.listId = previousList;
    state.restorePeopleFromSessionAfterCatalog = true;
    await safeRefreshCatalog();
  } else {
    showToast(nextListId === "imdb_top_100_series" ? t("listSeries") : t("listMovies"), "info");
    persistCatalogPrefs();
  }
  render();
}

function ensureToolbarDelegation() {
  if (toolbarDelegationBound) return;
  toolbarDelegationBound = true;

  document.addEventListener("click", (event) => {
    const resetFiltersBtn = event.target.closest?.("[data-action=\"reset-catalog-filters\"]");
    if (resetFiltersBtn) {
      state.query = "";
      state.filter = "all";
      state.selectedGenre = "all";
      state.selectedPeople = [];
      persistCatalogPrefs();
      saveCurrentSelectedPeopleToSession();
      render();
      return;
    }
    const retryLoadBtn = event.target.closest?.("[data-action=\"retry-catalog-load\"]");
    if (retryLoadBtn) {
      if (!state.catalogLoadRetryable || !state.session || state.publicUsername) return;
      void (async () => {
        state.loading = true;
        render();
        await safeRefreshCatalog();
        render();
      })();
      return;
    }
    const listBtn = event.target.closest?.("[data-list]");
    if (listBtn) {
      void handleToolbarListSwitch(String(listBtn.dataset.list || ""));
      return;
    }
    const filterBtn = event.target.closest?.("[data-filter]");
    if (filterBtn) {
      state.filter = String(filterBtn.dataset.filter || "all");
      syncActiveChips("[data-filter]", state.filter, "filter");
      persistCatalogPrefs();
      renderGrid();
      return;
    }
    const topTiersBtn = event.target.closest?.("#toggle-top-tiers-btn");
    if (topTiersBtn) {
      state.showTopTiers = !state.showTopTiers;
      localStorage.setItem("topTiersHidden", state.showTopTiers ? "0" : "1");
      render();
      return;
    }
    const socialPanelToggle = event.target.closest?.("[data-social-panel-toggle]");
    if (socialPanelToggle) {
      state.showSocialPanel = !state.showSocialPanel;
      localStorage.setItem("socialPanelHidden", state.showSocialPanel ? "0" : "1");
      render();
      return;
    }
    const profileBtn = event.target.closest?.("[data-action=\"toggle-profile-settings\"]");
    if (profileBtn) {
      state.showProfileSettings = !state.showProfileSettings;
      localStorage.setItem("profileSettingsHidden", state.showProfileSettings ? "0" : "1");
      render();
      return;
    }
    const activityVisibilityBtn = event.target.closest?.("[data-activity-visibility-toggle]");
    if (activityVisibilityBtn) {
      if (!state.isOwnProfile) return;
      const nextVisible = !state.isActivityVisible;
      state.isActivityVisible = nextVisible;
      render();
      void (async () => {
        const { error } = await persistActivityVisibilityPreference(nextVisible);
        if (error) {
          state.isActivityVisible = !nextVisible;
          showToast(t("activityVisibilitySaveError"), "error");
          render();
        }
      })();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const radio = target.closest('[role="radio"]');
    if (!(radio instanceof HTMLButtonElement)) return;
    if (!radio.hasAttribute("data-list") && !radio.hasAttribute("data-filter")) return;
    const group = radio.closest('[role="radiogroup"]');
    if (!group) return;
    const radios = Array.from(group.querySelectorAll('[role="radio"]')).filter(
      (r) => r instanceof HTMLButtonElement && !r.disabled,
    );
    if (radios.length < 2) return;
    const idx = radios.indexOf(radio);
    if (idx < 0) return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
    const next = radios[(idx + delta + radios.length) % radios.length];
    next.focus();
    next.click();
  });

  document.addEventListener("input", (event) => {
    const el = event.target;
    if (!(el instanceof HTMLInputElement)) return;
    if (el.id !== "search-input") return;
    window.clearTimeout(searchInputDebounceTimer);
    searchInputDebounceTimer = window.setTimeout(() => {
      searchInputDebounceTimer = null;
      state.query = el.value.trim().toLowerCase();
      renderGrid();
    }, SEARCH_DEBOUNCE_MS);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const el = event.target;
    if (!(el instanceof HTMLInputElement) || el.id !== "search-input") return;
    window.clearTimeout(searchInputDebounceTimer);
    searchInputDebounceTimer = null;
    state.query = el.value.trim().toLowerCase();
    renderGrid();
  });

  document.addEventListener("change", (event) => {
    const el = event.target;
    if (!(el instanceof HTMLSelectElement)) return;
    if (el.id === "sort-select") {
      state.sort = el.value;
      persistCatalogPrefs();
      renderGrid();
      return;
    }
    if (el.id === "genre-select") {
      state.selectedGenre = el.value || "all";
      persistCatalogPrefs();
      renderGrid();
    }
  });
}

function isCurrentUserAdmin() {
  return isAdminEmail(state.session?.user?.email);
}

async function handleLogoutClick() {
  await supabase.auth.signOut();
}

async function handleSyncRankingsClick() {
  if (!isCurrentUserAdmin()) {
    showToast(t("syncRankingsForbidden"), "error");
    return;
  }
  if (state.adminSyncRunning) return;
  state.adminSyncRunning = true;
  setAdminSyncProgress(2, t("syncRankingsPhaseSync"));
  try {
    const accessToken = state.session?.access_token || "";
    const result = await runSyncStageWithProgress({
      startPct: 2,
      endPct: 35,
      text: t("syncRankingsPhaseSync"),
      minMs: 2200,
      task: () => triggerAdminRankingSync({ accessToken }),
    });
    if (!result.ok) {
      const reason = String(result?.payload?.reason || "");
      const backendError = String(result?.payload?.error || "").trim();
      if (result.status === 403 || reason === "not-admin") showToast(t("syncRankingsForbidden"), "error");
      else if (result.status === 408 || backendError === "timeout") showToast(t("syncRankingsTimeout"), "error");
      else if (backendError.includes("IMDb strict sync failed")) showToast(t("syncRankingsImdbStrictError"), "error");
      else if (backendError) showToast(`${t("syncRankingsError")} (${backendError})`, "error");
      else showToast(t("syncRankingsError"), "error");
      return;
    }
    const syncSummary = result?.payload?.summary || {};
    const syncedIds = Array.isArray(syncSummary?.synced_title_ids) ? syncSummary.synced_title_ids : [];
    const synced = Number(syncSummary?.synced_titles || syncedIds.length || 0);
    const newCount = Number(syncSummary?.new_titles || 0);
    const listRuns = Array.isArray(syncSummary?.lists) ? syncSummary.lists : [];
    const usedTmdbFallback = listRuns.some((run) => String(run?.source || "") === "tmdb_top_rated_fallback");

    const chunkSize = 25;
    const chunks = [];
    for (let i = 0; i < syncedIds.length; i += chunkSize) {
      chunks.push(syncedIds.slice(i, i + chunkSize));
    }
    let metaUpdated = 0;
    let metaErrors = 0;

    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      const baseStart = 35 + Math.round((i / chunks.length) * 58);
      const baseEnd = 35 + Math.round(((i + 1) / chunks.length) * 58);
      const chunkRes = await runSyncStageWithProgress({
        startPct: Math.max(35, Math.min(93, baseStart)),
        endPct: Math.max(36, Math.min(94, baseEnd)),
        text: t("syncRankingsPhaseMetadataStep", {
          current: i + 1,
          total: chunks.length,
        }),
        minMs: 700,
        task: () => triggerAdminMetadataBackfillChunk({ accessToken, titleIds: chunk }),
      });
      if (!chunkRes.ok) {
        const chunkErr = String(chunkRes?.payload?.error || "").trim();
        if (chunkRes.status === 408 || chunkErr === "timeout") {
          showToast(t("syncRankingsTimeout"), "error");
        } else if (chunkErr) {
          showToast(`${t("syncRankingsError")} (${chunkErr})`, "error");
        } else {
          showToast(t("syncRankingsError"), "error");
        }
        return;
      }
      metaUpdated += Number(chunkRes?.payload?.summary?.updated || 0);
      metaErrors += Number(chunkRes?.payload?.summary?.errors || 0);
    }

    if (!chunks.length) {
      setAdminSyncProgress(94, t("syncRankingsPhaseMetadata"));
    }
    await runSyncStageWithProgress({
      startPct: 94,
      endPct: 97,
      text: t("syncRankingsPhaseFinalize"),
      minMs: 700,
      task: async () => {
        try {
          await withTimeout(safeRefreshCatalog(), 45000);
        } catch {
          // Best effort refresh to avoid indefinite UI lock in finalize stage.
        }
      },
    });
    await runSyncStageWithProgress({
      startPct: 97,
      endPct: 99,
      text: t("syncRankingsPhaseFinalize"),
      minMs: 550,
      task: async () => {
        try {
          await withTimeout(refreshTopTiersData(), 15000);
        } catch {
          // Non-critical for finishing sync UX.
        }
        rebuildRecentActivity();
        try {
          await withTimeout(refreshActivityInteractions(), 15000);
        } catch {
          // Non-critical for finishing sync UX.
        }
      },
    });
    setAdminSyncProgress(100, t("syncRankingsPhaseDone"));
    if (synced > 0 || metaUpdated > 0 || metaErrors > 0) {
      const baseMsg = t("syncRankingsSummary", {
        synced,
        newCount,
        updated: metaUpdated,
        errors: metaErrors,
      });
      const fullMsg = usedTmdbFallback ? `${baseMsg} ${t("syncRankingsSummaryFallback")}` : baseMsg;
      showToast(fullMsg, metaErrors > 0 || usedTmdbFallback ? "info" : "success");
    } else {
      const fullMsg = usedTmdbFallback ? `${t("syncRankingsOk")} ${t("syncRankingsSummaryFallback")}` : t("syncRankingsOk");
      showToast(fullMsg, usedTmdbFallback ? "info" : "success");
    }
  } catch {
    showToast(`${t("syncRankingsError")} ${t("syncRankingsCatchHint")}`, "error");
  } finally {
    state.adminSyncRunning = false;
    state.adminSyncProgressPct = 0;
    state.adminSyncProgressText = "";
    render();
  }
}

async function handleImportSnapshotClick() {
  if (!isCurrentUserAdmin()) {
    showToast(t("syncRankingsForbidden"), "error");
    return;
  }
  if (state.adminSyncRunning) return;

  const file = await pickImdbSnapshotJsonFile();
  if (!file) return;

  let snapshot;
  try {
    snapshot = JSON.parse(await file.text());
  } catch {
    showToast(t("importSnapshotInvalid"), "error");
    return;
  }

  await runSnapshotImportFlow({ snapshot, initialText: t("importSnapshotPhaseUpload") });
}

async function handleRefreshSnapshotClick() {
  if (!isCurrentUserAdmin()) {
    showToast(t("syncRankingsForbidden"), "error");
    return;
  }
  if (state.adminSyncRunning) return;
  state.adminSyncRunning = true;
  setAdminSyncProgress(2, t("refreshSnapshotPhaseFetch"));
  try {
    const fetched = await runSyncStageWithProgress({
      startPct: 2,
      endPct: 24,
      text: t("refreshSnapshotPhaseFetch"),
      minMs: 1300,
      task: () => buildPublicImdbSnapshot({ timeoutMs: 45000 }),
    });
    if (!fetched?.ok || !fetched?.snapshot) {
      const e = String(fetched?.error || "");
      if (e === "timeout") showToast(t("syncRankingsTimeout"), "error");
      else showToast(`${t("refreshSnapshotError")} (${e || "unknown"})`, "error");
      return;
    }
    state.adminSyncRunning = false;
    state.adminSyncProgressPct = 0;
    state.adminSyncProgressText = "";
    render();
    await runSnapshotImportFlow({ snapshot: fetched.snapshot, initialText: t("refreshSnapshotPhaseImport") });
  } catch {
    showToast(t("refreshSnapshotError"), "error");
    state.adminSyncRunning = false;
    state.adminSyncProgressPct = 0;
    state.adminSyncProgressText = "";
    render();
  }
}

async function handleRepairCatalogClick() {
  if (!isCurrentUserAdmin()) {
    showToast(t("syncRankingsForbidden"), "error");
    return;
  }
  if (state.adminSyncRunning) return;
  state.adminSyncRunning = true;
  setAdminSyncProgress(8, t("repairCatalogPhase"));
  try {
    const accessToken = state.session?.access_token || "";
    const result = await runSyncStageWithProgress({
      startPct: 8,
      endPct: 92,
      text: t("repairCatalogPhase"),
      minMs: 1800,
      task: () => triggerAdminRepairCatalogMetadata({ accessToken }),
    });
    if (!result.ok) {
      const backendError = String(result?.payload?.error || "").trim();
      if (result.status === 408 || backendError === "timeout") showToast(t("syncRankingsTimeout"), "error");
      else if (backendError) showToast(`${t("syncRankingsError")} (${backendError})`, "error");
      else showToast(t("syncRankingsError"), "error");
      return;
    }
    await runSyncStageWithProgress({
      startPct: 92,
      endPct: 99,
      text: t("syncRankingsPhaseFinalize"),
      minMs: 600,
      task: async () => {
        try {
          await withTimeout(safeRefreshCatalog(), 45000);
        } catch {
          // best effort
        }
        try {
          await withTimeout(refreshTopTiersData(), 15000);
        } catch {
          // best effort
        }
      },
    });
    setAdminSyncProgress(100, t("syncRankingsPhaseDone"));
    const repaired = Number(result?.payload?.repaired_titles || 0);
    const updated = Number(result?.payload?.summary?.updated || 0);
    const errors = Number(result?.payload?.summary?.errors || 0);
    const yb = result?.payload?.release_year_backfill;
    const yearN = Number(yb?.updated || 0);
    const yearSuffix = yearN > 0 ? ` ${t("releaseYearsBackfilled", { n: yearN })}` : "";
    showToast(
      `${t("repairCatalogOk")} (${repaired} títulos · ${updated} actualizados · ${errors} errores).${yearSuffix}`,
      errors > 0 ? "info" : "success"
    );
  } catch {
    showToast(t("syncRankingsError"), "error");
  } finally {
    state.adminSyncRunning = false;
    state.adminSyncProgressPct = 0;
    state.adminSyncProgressText = "";
    render();
  }
}

async function handleAuditCatalogClick() {
  if (!isCurrentUserAdmin()) {
    showToast(t("syncRankingsForbidden"), "error");
    return;
  }
  if (state.adminSyncRunning) return;
  state.adminSyncRunning = true;
  setAdminSyncProgress(12, t("auditCatalogRunning"));
  try {
    const accessToken = state.session?.access_token || "";
    const result = await runSyncStageWithProgress({
      startPct: 12,
      endPct: 94,
      text: t("auditCatalogRunning"),
      minMs: 900,
      task: () => triggerAdminCatalogAudit({ accessToken }),
    });
    if (!result.ok) {
      const backendError = String(result?.payload?.error || "").trim();
      if (result.status === 408 || backendError === "timeout") showToast(t("syncRankingsTimeout"), "error");
      else if (backendError) showToast(`${t("auditCatalogError")} (${backendError})`, "error");
      else showToast(t("auditCatalogError"), "error");
      return;
    }
    const metrics = result?.payload?.metrics || {};
    const top1 = String(result?.payload?.top_movies_first10?.[0]?.name || "-");
    setAdminSyncProgress(100, t("syncRankingsPhaseDone"));
    showToast(
      t("auditCatalogOk", {
        missingPoster: Number(metrics.missingPoster || 0),
        missingOverview: Number(metrics.missingOverview || 0),
        invalidTmdb: Number(metrics.invalidTmdb || 0),
        top1,
      }),
      "info"
    );
  } catch {
    showToast(t("auditCatalogError"), "error");
  } finally {
    state.adminSyncRunning = false;
    state.adminSyncProgressPct = 0;
    state.adminSyncProgressText = "";
    render();
  }
}

async function handleRehydrateEmptyTitlesClick() {
  if (!isCurrentUserAdmin()) {
    showToast(t("syncRankingsForbidden"), "error");
    return;
  }
  if (state.adminSyncRunning) return;
  state.adminSyncRunning = true;
  setAdminSyncProgress(10, t("rehydrateEmptyPhase"));
  try {
    const accessToken = state.session?.access_token || "";
    const result = await runSyncStageWithProgress({
      startPct: 10,
      endPct: 92,
      text: t("rehydrateEmptyPhase"),
      minMs: 1200,
      task: () => triggerAdminRehydrateEmptyTitles({ accessToken }),
    });
    if (!result.ok) {
      const backendError = String(result?.payload?.error || "").trim();
      if (result.status === 408 || backendError === "timeout") showToast(t("syncRankingsTimeout"), "error");
      else if (backendError) showToast(`${t("rehydrateEmptyError")} (${backendError})`, "error");
      else showToast(`${t("rehydrateEmptyError")} (HTTP ${result.status})`, "error");
      return;
    }
    await runSyncStageWithProgress({
      startPct: 92,
      endPct: 99,
      text: t("syncRankingsPhaseFinalize"),
      minMs: 600,
      task: async () => {
        try {
          await withTimeout(safeRefreshCatalog(), 45000);
        } catch {
          // best effort
        }
      },
    });
    setAdminSyncProgress(100, t("syncRankingsPhaseDone"));
    const targets = Number(result?.payload?.target_titles || 0);
    const updated = Number(result?.payload?.summary?.updated || 0);
    const errors = Number(result?.payload?.summary?.errors || 0);
    const remaining = Number(result?.payload?.still_incomplete || 0);
    const yb = result?.payload?.release_year_backfill;
    const yearN = Number(yb?.updated || 0);
    const yearSuffix = yearN > 0 ? ` ${t("releaseYearsBackfilled", { n: yearN })}` : "";
    showToast(
      `${t("rehydrateEmptyOk", { targets, updated, errors, remaining })}${yearSuffix}`,
      errors > 0 || remaining > 0 ? "info" : "success"
    );
  } catch {
    showToast(t("rehydrateEmptyError"), "error");
  } finally {
    state.adminSyncRunning = false;
    state.adminSyncProgressPct = 0;
    state.adminSyncProgressText = "";
    render();
  }
}

function handleBrandHomeClick(event) {
  const url = new URL(window.location.href);
  if (url.searchParams.has("u")) {
    event.preventDefault();
    window.location.assign(url.pathname);
    return;
  }
  event.preventDefault();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function handleToggleNavSyncVisibilityClick() {
  state.navSyncHidden = !state.navSyncHidden;
  localStorage.setItem("navSyncHidden", state.navSyncHidden ? "1" : "0");
  render();
}

function ensureNavbarActionsDelegation() {
  if (navbarActionsDelegationBound) return;
  navbarActionsDelegationBound = true;

  document.addEventListener("click", (event) => {
    const logoutBtn = event.target.closest?.("#logout-btn");
    if (logoutBtn) {
      void handleLogoutClick();
      return;
    }
    const syncBtn = event.target.closest?.("#sync-rankings-btn");
    if (syncBtn) {
      void handleSyncRankingsClick();
      return;
    }
    const importBtn = event.target.closest?.("#import-imdb-snapshot-btn");
    if (importBtn) {
      void handleImportSnapshotClick();
      return;
    }
    const refreshBtn = event.target.closest?.("#refresh-imdb-snapshot-btn");
    if (refreshBtn) {
      void handleRefreshSnapshotClick();
      return;
    }
    const repairBtn = event.target.closest?.("#repair-catalog-btn");
    if (repairBtn) {
      void handleRepairCatalogClick();
      return;
    }
    const auditBtn = event.target.closest?.("#audit-catalog-btn");
    if (auditBtn) {
      void handleAuditCatalogClick();
      return;
    }
    const rehydrateBtn = event.target.closest?.("#rehydrate-empty-btn");
    if (rehydrateBtn) {
      void handleRehydrateEmptyTitlesClick();
      return;
    }
    const homeLink = event.target.closest?.("#app-brand-home-link");
    if (homeLink) {
      handleBrandHomeClick(event);
      return;
    }
    const navSyncToggle = event.target.closest?.("#toggle-nav-sync-visibility");
    if (navSyncToggle) {
      handleToggleNavSyncVisibilityClick();
    }
  });
}

function ensureSocialDelegation() {
  if (socialDelegationBound) return;
  socialDelegationBound = true;

  document.addEventListener("click", (event) => {
    const searchBtn = event.target.closest?.("#social-search-btn");
    if (searchBtn) {
      void runSocialSearch();
      return;
    }
    const followBtn = event.target.closest?.("[data-follow-toggle]");
    if (followBtn) {
      const id = followBtn.getAttribute("data-user-id");
      if (id) {
        event.preventDefault();
        void handleFollowToggle(id);
      }
      return;
    }
    const loadMoreFeedBtn = event.target.closest?.("#social-feed-load-more");
    if (loadMoreFeedBtn) {
      void loadMoreFollowingFeed();
      return;
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const el = event.target;
    if (!(el instanceof HTMLInputElement) || el.id !== "social-search-input") return;
    event.preventDefault();
    void runSocialSearch();
  });
}

function bindSharedEvents() {
  ensureToolbarDelegation();
  ensureNavbarActionsDelegation();
  ensureSocialDelegation();
}

async function pickImdbSnapshotJsonFile() {
  return await new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.onchange = () => resolve(input.files?.[0] || null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

async function runSnapshotImportFlow({ snapshot, initialText }) {
  state.adminSyncRunning = true;
  setAdminSyncProgress(24, initialText || t("importSnapshotPhaseUpload"));
  try {
    const accessToken = state.session?.access_token || "";
    const result = await runSyncStageWithProgress({
      startPct: 24,
      endPct: 35,
      text: initialText || t("importSnapshotPhaseUpload"),
      minMs: 1200,
      task: () => triggerAdminImportImdbSnapshot({ accessToken, snapshot }),
    });
    if (!result.ok) {
      const backendError = String(result?.payload?.error || "").trim();
      if (result.status === 408 || backendError === "timeout") showToast(t("syncRankingsTimeout"), "error");
      else if (backendError) showToast(`${t("syncRankingsError")} (${backendError})`, "error");
      else showToast(t("syncRankingsError"), "error");
      return;
    }

    const syncSummary = result?.payload?.summary || {};
    const syncedIds = Array.isArray(syncSummary?.synced_title_ids) ? syncSummary.synced_title_ids : [];
    const synced = Number(syncSummary?.synced_titles || syncedIds.length || 0);
    const newCount = Number(syncSummary?.new_titles || 0);

    const chunkSize = 25;
    const chunks = [];
    for (let i = 0; i < syncedIds.length; i += chunkSize) chunks.push(syncedIds.slice(i, i + chunkSize));
    let metaUpdated = 0;
    let metaErrors = 0;
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      const baseStart = 35 + Math.round((i / chunks.length) * 58);
      const baseEnd = 35 + Math.round(((i + 1) / chunks.length) * 58);
      const chunkRes = await runSyncStageWithProgress({
        startPct: Math.max(35, Math.min(93, baseStart)),
        endPct: Math.max(36, Math.min(94, baseEnd)),
        text: t("syncRankingsPhaseMetadataStep", { current: i + 1, total: chunks.length }),
        minMs: 700,
        task: () => triggerAdminMetadataBackfillChunk({ accessToken, titleIds: chunk }),
      });
      if (!chunkRes.ok) {
        const chunkErr = String(chunkRes?.payload?.error || "").trim();
        if (chunkRes.status === 408 || chunkErr === "timeout") showToast(t("syncRankingsTimeout"), "error");
        else if (chunkErr) showToast(`${t("syncRankingsError")} (${chunkErr})`, "error");
        else showToast(t("syncRankingsError"), "error");
        return;
      }
      metaUpdated += Number(chunkRes?.payload?.summary?.updated || 0);
      metaErrors += Number(chunkRes?.payload?.summary?.errors || 0);
    }

    if (!chunks.length) setAdminSyncProgress(94, t("syncRankingsPhaseMetadata"));
    await runSyncStageWithProgress({
      startPct: 94,
      endPct: 97,
      text: t("syncRankingsPhaseFinalize"),
      minMs: 700,
      task: async () => {
        try {
          await withTimeout(safeRefreshCatalog(), 45000);
        } catch {
          // best effort
        }
      },
    });
    await runSyncStageWithProgress({
      startPct: 97,
      endPct: 99,
      text: t("syncRankingsPhaseFinalize"),
      minMs: 500,
      task: async () => {
        try {
          await withTimeout(refreshTopTiersData(), 15000);
        } catch {
          // best effort
        }
        rebuildRecentActivity();
        try {
          await withTimeout(refreshActivityInteractions(), 15000);
        } catch {
          // best effort
        }
      },
    });
    setAdminSyncProgress(100, t("syncRankingsPhaseDone"));
    showToast(
      t("syncRankingsSummary", { synced, newCount, updated: metaUpdated, errors: metaErrors }),
      metaErrors > 0 ? "info" : "success"
    );
  } catch {
    showToast(t("syncRankingsError"), "error");
  } finally {
    state.adminSyncRunning = false;
    state.adminSyncProgressPct = 0;
    state.adminSyncProgressText = "";
    render();
  }
}

function setAdminSyncProgress(pct, text) {
  state.adminSyncProgressPct = Math.max(0, Math.min(100, Number(pct) || 0));
  state.adminSyncProgressText = String(text || "");
  const root = document.querySelector(".admin-sync-progress");
  if (!root) {
    // Fallback for first paint or when navbar has not been rendered yet.
    render();
    return;
  }
  const label = document.querySelector(".admin-sync-progress-label");
  const pctEl = document.querySelector(".admin-sync-progress-pct");
  const fill = document.querySelector(".admin-sync-progress-fill");
  const safeText = state.adminSyncProgressText.trim() || "Sync in progress";
  root.setAttribute("aria-label", safeText || `${state.adminSyncProgressPct}%`);
  if (label) label.textContent = safeText;
  if (pctEl) pctEl.textContent = `${state.adminSyncProgressPct}%`;
  if (fill) fill.style.width = `${state.adminSyncProgressPct}%`;
}

async function runSyncStageWithProgress({ startPct, endPct, text, task, minMs = 600 }) {
  const start = Math.max(0, Math.min(100, Number(startPct) || 0));
  const end = Math.max(start, Math.min(100, Number(endPct) || start));
  const startedAt = Date.now();
  setAdminSyncProgress(start, text);
  const animatedCeiling = Math.max(start, end - 1);

  const timer = window.setInterval(() => {
    const elapsed = Date.now() - startedAt;
    const ratio = Math.max(0, Math.min(0.94, elapsed / Math.max(minMs, 1)));
    const current = start + Math.floor((animatedCeiling - start) * ratio);
    if (current > state.adminSyncProgressPct) setAdminSyncProgress(current, text);
  }, 160);

  try {
    const result = await task();
    const elapsed = Date.now() - startedAt;
    if (elapsed < minMs) await new Promise((r) => setTimeout(r, minMs - elapsed));
    return result;
  } finally {
    window.clearInterval(timer);
    setAdminSyncProgress(end, text);
  }
}

function getProfileSaveInputs() {
  const p = state.profile || {};
  const px = document.querySelector("#banner-pos-x-input");
  const py = document.querySelector("#banner-pos-y-input");
  const pub = document.querySelector("#public-toggle");
  const bannerX = String(px?.value ?? p.banner_pos_x ?? 50);
  const bannerY = String(py?.value ?? p.banner_pos_y ?? 50);
  return {
    usernameInput: document.querySelector("#username-input")?.value ?? p.username ?? "",
    isPublic: pub != null ? pub.checked : Boolean(p.is_public),
    lang: state.lang,
    bioInput: document.querySelector("#bio-input")?.value ?? p.bio ?? "",
    avatarUrlInput: document.querySelector("#avatar-url-input")?.value ?? p.avatar_url ?? "",
    bannerUrlInput: document.querySelector("#banner-url-input")?.value ?? p.banner_url ?? "",
    avatarPosXInput: document.querySelector("#avatar-pos-x-input")?.value ?? String(p.avatar_pos_x ?? 50),
    avatarPosYInput: document.querySelector("#avatar-pos-y-input")?.value ?? String(p.avatar_pos_y ?? 50),
    avatarZoomInput: document.querySelector("#avatar-zoom-input")?.value ?? String(p.avatar_zoom ?? 1),
    bannerPosXInput: bannerX,
    bannerPosYInput: bannerY,
    bannerZoomInput: document.querySelector("#banner-zoom-input")?.value ?? String(p.banner_zoom ?? 1),
  };
}

async function waitForImagesInNode(root) {
  const imgs = Array.from(root.querySelectorAll("img"));
  if (!imgs.length) return;
  imgs.forEach((img) => {
    // En export offscreen, lazy puede dejar posters en blanco.
    img.loading = "eager";
    img.decoding = "sync";
    img.fetchPriority = "high";
  });
  await Promise.all(
    imgs.map((img) => {
      if (img.complete) return Promise.resolve();
      return new Promise((resolve) => {
        img.addEventListener("load", resolve, { once: true });
        img.addEventListener("error", resolve, { once: true });
      });
    }),
  );
}

function profileShareFilename(format = "post") {
  const now = new Date();
  const y = String(now.getFullYear());
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const user = String(state.profile?.username || state.session?.user?.email?.split("@")[0] || "profile")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32) || "profile";
  return `${user}-top5-${format}-${y}${m}${d}-${hh}${mm}.jpg`;
}

function setupActivityCommentsFocusTrap() {
  if (!state.activityCommentsModalTitleId) {
    activityCommentsModalReturnFocusEl = null;
    return;
  }
  const backdrop = document.querySelector("#activity-comments-backdrop");
  if (!backdrop) return;
  activityCommentsFocusTrapRelease?.({ restoreFocus: false });
  activityCommentsFocusTrapRelease = null;
  activityCommentsFocusTrapRelease = createFocusTrap(backdrop, {
    returnFocus: activityCommentsModalReturnFocusEl,
    onEscape: () => {
      state.activityCommentsModalTitleId = null;
      render();
    },
  });
}

function askProfileExportFormatModal(returnFocusEl) {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "profile-export-format-backdrop";
    backdrop.innerHTML = `
      <section class="profile-export-format-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(t("profileImageFormatTitle"))}">
        <button type="button" class="close-btn profile-export-format-close" aria-label="${escapeHtml(t("close"))}">×</button>
        <h3>${escapeHtml(t("profileImageFormatTitle"))}</h3>
        <p class="subtle profile-export-format-subtitle">${escapeHtml(t("profileImageFormatSubtitle"))}</p>
        <div class="profile-export-format-actions">
          <button type="button" class="secondary outline-btn profile-export-format-btn" data-export-format="post" data-modal-initial-focus>
            <span class="profile-export-format-preview profile-export-format-preview--post" aria-hidden="true"><span></span></span>
            <span class="profile-export-format-copy">${escapeHtml(t("profileImageFormatPost"))}</span>
          </button>
          <button type="button" class="secondary outline-btn profile-export-format-btn" data-export-format="story">
            <span class="profile-export-format-preview profile-export-format-preview--story" aria-hidden="true"><span></span></span>
            <span class="profile-export-format-copy">${escapeHtml(t("profileImageFormatStory"))}</span>
          </button>
        </div>
        <button type="button" class="secondary profile-export-format-cancel">${escapeHtml(t("cancelAction"))}</button>
      </section>
    `;
    document.body.appendChild(backdrop);

    let trapRelease = () => {};
    const finish = (value) => {
      trapRelease({ restoreFocus: true });
      backdrop.remove();
      resolve(value);
    };
    trapRelease = createFocusTrap(backdrop, {
      returnFocus: returnFocusEl instanceof HTMLElement ? returnFocusEl : null,
      onEscape: () => finish(null),
    });

    backdrop.addEventListener("click", (event) => {
      const formatBtn = event.target.closest?.("[data-export-format]");
      if (formatBtn) {
        finish(String(formatBtn.dataset.exportFormat || "post"));
        return;
      }
      if (
        event.target === backdrop
        || event.target.closest?.(".profile-export-format-close")
        || event.target.closest?.(".profile-export-format-cancel")
      ) {
        finish(null);
      }
    });
  });
}

function rewriteExportImagesThroughProxy(root) {
  const imgs = Array.from(root.querySelectorAll("img"));
  imgs.forEach((img) => {
    const src = String(img.getAttribute("src") || img.currentSrc || "").trim();
    if (!src || !src.includes("image.tmdb.org")) return;
    const proxied = `/api/image-proxy?url=${encodeURIComponent(src)}`;
    img.setAttribute("src", proxied);
    img.removeAttribute("srcset");
  });
}

async function exportProfileSnapshotJpg(format = "post") {
  const socialHeader = document.querySelector(".social-profile-panel .social-profile-header");
  if (!socialHeader) throw new Error("social-header-missing");
  const titlesById = new Map((state.titles || []).map((item) => [Number(item?.id), item]));
  const enrichTopTier = (item) => {
    const fromCatalog = titlesById.get(Number(item?.id)) || {};
    return {
      ...fromCatalog,
      ...item,
      poster_path: item?.poster_path || fromCatalog?.poster_path || "",
      title_i18n: item?.title_i18n || fromCatalog?.title_i18n || null,
      name: item?.name || fromCatalog?.name || "",
    };
  };
  const exportState = {
    ...state,
    topTiersMovies: (state.topTiersMovies || []).map(enrichTopTier),
    topTiersSeries: (state.topTiersSeries || []).map(enrichTopTier),
  };
  const topTiersMarkup = topTiersTemplate({ state: exportState, t });
  const stage = document.createElement("div");
  stage.className = "profile-share-export-stage";
  stage.innerHTML = `
    <div class="profile-share-export-canvas ${format === "story" ? "is-story" : "is-post"}">
      <section class="panel social-profile-panel profile-share-export-social">
        ${socialHeader.outerHTML}
      </section>
      <section id="top-tiers-root" class="profile-share-export-toptiers">
        ${topTiersMarkup}
      </section>
    </div>
  `;
  document.body.appendChild(stage);
  const exportRoot = stage.querySelector(".profile-share-export-canvas");
  if (!exportRoot) {
    stage.remove();
    throw new Error("export-root-missing");
  }
  try {
    rewriteExportImagesThroughProxy(exportRoot);
    await waitForImagesInNode(exportRoot);
    // Un frame extra ayuda a que el browser pinte fondos/imágenes antes del snapshot.
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    const { default: html2canvas } = await import("html2canvas");
    const scale = Math.min(4, Math.max(2, (window.devicePixelRatio || 1) * 2));
    const canvas = await html2canvas(exportRoot, {
      useCORS: true,
      backgroundColor: "#07080f",
      scale,
      logging: false,
      imageTimeout: 15000,
    });
    const jpgUrl = canvas.toDataURL("image/jpeg", 0.98);
    const a = document.createElement("a");
    a.href = jpgUrl;
    a.download = profileShareFilename(format);
    a.click();
  } finally {
    stage.remove();
  }
}

function bindProfileEvents() {
  const avatarFileInput = document.querySelector("#avatar-file-input");
  const bannerFileInput = document.querySelector("#banner-file-input");
  const avatarPosXInput = document.querySelector("#avatar-pos-x-input");
  const avatarPosYInput = document.querySelector("#avatar-pos-y-input");
  const avatarZoomInput = document.querySelector("#avatar-zoom-input");
  const bannerPosXInput = document.querySelector("#banner-pos-x-input");
  const bannerPosYInput = document.querySelector("#banner-pos-y-input");
  const bannerZoomInput = document.querySelector("#banner-zoom-input");
  const profileMsg = document.querySelector("#profile-msg");

  const syncProfileRangeOutputs = () => {
    const setText = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    const pct = (input) => {
      const n = Number(input?.value);
      return `${Number.isFinite(n) ? Math.round(n) : 0}%`;
    };
    const zm = (input) => {
      const n = Number(input?.value);
      return Number.isFinite(n) ? `${n.toFixed(2)}×` : "1.00×";
    };
    setText("banner-pos-x-out", pct(bannerPosXInput));
    setText("banner-pos-y-out", pct(bannerPosYInput));
    setText("banner-zoom-out", zm(bannerZoomInput));
    setText("avatar-pos-x-out", pct(avatarPosXInput));
    setText("avatar-pos-y-out", pct(avatarPosYInput));
    setText("avatar-zoom-out", zm(avatarZoomInput));
  };

  const applyMediaPreview = () => {
    const avatarBg = document.querySelector(".social-avatar .profile-avatar-bg");
    const bannerBg = document.querySelector(".social-banner-bg");
    const p = state.profile || {};
    const readRange = (input, key, def) => {
      if (input != null && String(input.value).length) return Number(input.value);
      const v = p[key];
      const n = Number(v);
      return Number.isFinite(n) ? n : def;
    };
    const avatarX = readRange(avatarPosXInput, "avatar_pos_x", 50);
    const avatarY = readRange(avatarPosYInput, "avatar_pos_y", 50);
    const avatarZ = readRange(avatarZoomInput, "avatar_zoom", 1);
    const bannerX = readRange(bannerPosXInput, "banner_pos_x", 50);
    const bannerY = readRange(bannerPosYInput, "banner_pos_y", 50);
    const bannerZ = readRange(bannerZoomInput, "banner_zoom", 1);
    if (avatarBg) {
      avatarBg.style.backgroundPosition = `${avatarX}% ${avatarY}%`;
      avatarBg.style.transform = `scale(${avatarZ})`;
    }
    if (bannerBg) {
      bannerBg.style.backgroundPosition = `${bannerX}% ${bannerY}%`;
      bannerBg.style.transform = `scale(${bannerZ})`;
    }
    syncProfileRangeOutputs();
  };

  const runUpload = async (kind, file) => {
    if (!file || !state.session) return;
    if (profileMsg) profileMsg.textContent = t("uploadingImage");
    try {
      const { publicUrl, error } = await withTimeout(
        uploadProfileMedia({ supabase, file, kind }),
        90000,
      );
      if (error || !publicUrl) {
        const detail = error || "";
        if (profileMsg) profileMsg.textContent = `${t("uploadImageError")}${detail ? `: ${detail}` : ""}`;
        showToast(t("uploadImageError"), "error");
        return;
      }
      const targetInput = document.querySelector(kind === "banner" ? "#banner-url-input" : "#avatar-url-input");
      if (targetInput) targetInput.value = publicUrl;
      if (profileMsg) profileMsg.textContent = t("uploadImageSuccess");
      state.profile = {
        ...(state.profile || {}),
        ...(kind === "banner" ? { banner_url: publicUrl } : { avatar_url: publicUrl }),
      };
      render();
    } catch (e) {
      const detail = e?.message || String(e);
      if (profileMsg) profileMsg.textContent = `${t("uploadImageError")}: ${detail}`;
      showToast(t("uploadImageError"), "error");
    }
  };

  document.querySelector("#change-avatar-btn")?.addEventListener("click", () => {
    avatarFileInput?.click();
  });

  document.querySelector("#change-banner-btn")?.addEventListener("click", () => {
    bannerFileInput?.click();
  });

  avatarFileInput?.addEventListener("change", async () => {
    const file = avatarFileInput.files?.[0];
    await runUpload("avatar", file);
    avatarFileInput.value = "";
  });

  bannerFileInput?.addEventListener("change", async () => {
    const file = bannerFileInput.files?.[0];
    await runUpload("banner", file);
    bannerFileInput.value = "";
  });

  [avatarPosXInput, avatarPosYInput, avatarZoomInput, bannerPosXInput, bannerPosYInput, bannerZoomInput].forEach((input) =>
    input?.addEventListener("input", applyMediaPreview),
  );
  applyMediaPreview();

  document.querySelector("#save-profile-btn")?.addEventListener("click", async () => {
    const saveBtn = document.querySelector("#save-profile-btn");
    const labelEl = document.querySelector(".save-profile-label");
    const shareBtn = document.querySelector("#share-profile-btn");
    const msg = document.querySelector("#profile-msg");
    if (!saveBtn || saveBtn.disabled) return;

    const defaultLabel = t("saveProfile");
    saveBtn.disabled = true;
    saveBtn.setAttribute("aria-busy", "true");
    if (labelEl) labelEl.textContent = t("savingProfile");
    if (shareBtn) shareBtn.disabled = true;
    if (msg) msg.textContent = "";

    let savedOk = false;
    try {
      const result = await withTimeout(
        saveProfileSettings({
          supabase,
          session: state.session,
          ...getProfileSaveInputs(),
        }),
        20000,
      );
      if (result.error) {
        if (msg) msg.textContent = result.error;
        showToast(result.error, "error");
        return;
      }
      state.profile = { ...state.profile, ...result.data };
      if (msg) msg.textContent = t("profileSaved");
      showToast(t("profileSaved"), "success");
      savedOk = true;
      render();
    } catch (e) {
      const detail = e?.message || String(e);
      if (msg) msg.textContent = `${t("profileSaveFailed")}: ${detail}`;
      showToast(t("profileSaveFailed"), "error");
    } finally {
      if (!savedOk) {
        saveBtn.disabled = false;
        saveBtn.removeAttribute("aria-busy");
        if (labelEl) labelEl.textContent = defaultLabel;
        if (shareBtn) shareBtn.disabled = false;
      }
    }
  });

  document.querySelector("#share-profile-btn")?.addEventListener("click", async () => {
    const msg = document.querySelector("#profile-msg");
    const shareBtn = document.querySelector("#share-profile-btn");
    const prevText = msg?.textContent || "";
    if (shareBtn) shareBtn.disabled = true;
    if (msg) msg.textContent = "";
    try {
      const format = await askProfileExportFormatModal(shareBtn || document.activeElement);
      if (format == null) return;
      await exportProfileSnapshotJpg(format);
      if (msg) msg.textContent = t("profileImageDownloaded");
      showToast(t("profileImageDownloaded"), "success");
    } catch (error) {
      if (msg) msg.textContent = prevText;
      showToast(t("profileImageDownloadError"), "error");
    } finally {
      if (shareBtn) shareBtn.disabled = false;
    }
  });
}

function flushPendingGridRefresh() {
  if (state.pendingGridRefresh) {
    state.pendingGridRefresh = false;
    renderGrid();
  }
}

function bindModalEvents() {
  document.querySelector("#close-modal-btn")?.addEventListener("click", () => {
    state.selectedTitleId = null;
    flushPendingGridRefresh();
    renderModal();
  });
  document.querySelector("#detail-modal-backdrop")?.addEventListener("click", (event) => {
    if (event.target.id === "detail-modal-backdrop") {
      state.selectedTitleId = null;
      flushPendingGridRefresh();
      renderModal();
    }
  });
  const watchDateInput = document.querySelector("#watch-date-input");
  const selectedTitleId = Number(state.selectedTitleId || 0);
  if (watchDateInput && selectedTitleId) {
    const current = getWatchDateInputForTitle(selectedTitleId);
    if (watchDateInput.value !== current) watchDateInput.value = current;
    watchDateInput.addEventListener("change", () => {
      setWatchDateInputForTitle(selectedTitleId, watchDateInput.value);
    });
  }
  document.querySelector("#toggle-modal-watch")?.addEventListener("click", async (event) => {
    const titleId = Number(event.currentTarget.dataset.titleId);
    const dateInput = normalizeInputDate(document.querySelector("#watch-date-input")?.value) || getWatchDateInputForTitle(titleId);
    await applyToggle(titleId, { watchedDateInput: dateInput });
    renderModal();
  });
  document.querySelector("#confirm-watched-date-btn")?.addEventListener("click", async () => {
    const titleId = Number(state.selectedTitleId || 0);
    if (!titleId || !state.session || state.publicUsername) return;
    if (!state.watchedMap.get(progressTitleKey(titleId))) {
      showToast(t("watchedDateNeedWatched"), "info");
      return;
    }
    const raw = normalizeInputDate(document.querySelector("#watch-date-input")?.value) || getWatchDateInputForTitle(titleId);
    setWatchDateInputForTitle(titleId, raw);
    const watchedDateIso = inputDateToIsoPreserveLocalDay(raw) || new Date().toISOString();
    state.ignoreRealtimeUntilMs = Date.now() + 1500;
    const { error } = await saveWatchedDateOnly({
      supabase,
      session: state.session,
      titleId,
      watchedDateIso,
      watchedDateInput: raw,
    });
    if (error) {
      showToast(t("watchedDateSaveError"), "error");
      return;
    }
    state.watchedAtMap.set(titleId, watchedDateIso);
    rebuildRecentActivity();
    await refreshActivityInteractions();
    showToast(t("watchedDateSaved"), "success");
    renderModal();
  });
  bindSeriesModalEvents();
  bindPersonalRatingEvents();
  bindPersonalNoteEvents();
}

let seriesEpisodesSaveTimer = null;
let seriesEpisodeGranularSaveTimer = null;
let seriesModalUiAbort = null;

function scheduleSeriesEpisodeGranularSave(titleId) {
  window.clearTimeout(seriesEpisodeGranularSaveTimer);
  seriesEpisodeGranularSaveTimer = window.setTimeout(async () => {
    seriesEpisodeGranularSaveTimer = null;
    const tk = progressTitleKey(titleId);
    const title = state.titles.find((x) => progressTitleKey(x.id) === tk);
    if (!title || state.publicUsername || !state.session) return;
    const raw = state.watchedEpisodesMap.get(tk);
    const normalized = raw && typeof raw === "object" ? normalizeWatchedEpisodesJson(raw) : null;
    const count = normalized ? countWatchedFromGranular(title, normalized) : 0;
    state.ignoreRealtimeUntilMs = Date.now() + 2000;
    const { error, watched } = await saveSeriesProgress({
      supabase,
      session: state.session,
      titleId,
      title,
      episodesWatched: count,
      completedSeasons: null,
      watchedEpisodes: normalized,
      watchedDateInput: getWatchDateInputForTitle(titleId),
      watchedDateIso: inputDateToIsoPreserveLocalDay(getWatchDateInputForTitle(titleId)),
    });
    if (error) {
      showToast(t("episodeProgressSaveError"), "error");
      return;
    }
    state.watchedMap.set(tk, watched);
    state.watchedAtMap.set(
      tk,
      inputDateToIsoPreserveLocalDay(getWatchDateInputForTitle(titleId)) || new Date().toISOString()
    );
    state.episodesWatchedMap.set(tk, count);
    state.completedSeasonsMap.delete(tk);
    if (normalized) state.watchedEpisodesMap.set(tk, normalized);
    else state.watchedEpisodesMap.delete(tk);
    await refreshTopTiersData(null, { fetch: false });
    rebuildRecentActivity();
    await refreshActivityInteractions();
    renderTopTiers();
    renderGrid();
    renderModal();
  }, 450);
}

function bindSeriesModalEvents() {
  seriesModalUiAbort?.abort();
  seriesModalUiAbort = new AbortController();
  const { signal } = seriesModalUiAbort;

  const modalRoot = document.querySelector("#detail-modal-root");
  if (modalRoot) {
    modalRoot.addEventListener(
      "click",
      async (e) => {
        const toggle = e.target.closest("[data-season-toggle]");
        if (!toggle) return;
        e.preventDefault();
        const tmdbId = String(toggle.dataset.tmdbId || "").trim();
        const seasonNum = Math.floor(Number(toggle.dataset.seasonNum));
        const titleId = Number(toggle.dataset.titleId);
        if (!Number.isFinite(seasonNum) || seasonNum <= 0 || !titleId) return;
        const host = document.getElementById(`series-episodes-host-${titleId}-${seasonNum}`);
        if (!host) return;
        if (!host.hidden) {
          host.hidden = true;
          toggle.setAttribute("aria-expanded", "false");
          return;
        }
        modalRoot.querySelectorAll(`[id^="series-episodes-host-${titleId}-"]`).forEach((h) => {
          if (h instanceof HTMLElement) h.hidden = true;
        });
        modalRoot.querySelectorAll(`[id^="series-season-toggle-${titleId}-"]`).forEach((b) => {
          if (b instanceof HTMLElement) b.setAttribute("aria-expanded", "false");
        });
        host.hidden = false;
        toggle.setAttribute("aria-expanded", "true");
        if (host.dataset.loaded === "1") return;
        if (!tmdbId) {
          host.innerHTML = `<p class="subtle">${escapeHtml(t("episodeListNoTmdb"))}</p>`;
          host.dataset.loaded = "1";
          return;
        }
        host.innerHTML = `<p class="subtle">${escapeHtml(t("episodeLoading"))}</p>`;
        const eps = await fetchTmdbTvSeasonClient({ tmdbId, seasonNumber: seasonNum });
        if (!eps || !eps.length) {
          host.innerHTML = `<p class="subtle">${escapeHtml(t("episodeLoadError"))}</p>`;
          host.dataset.loaded = "1";
          return;
        }
        const tk = progressTitleKey(titleId);
        const gran = state.watchedEpisodesMap.get(tk) || {};
        const sk = String(seasonNum);
        const watchedSet = new Set(gran[sk] || []);
        const readOnly = Boolean(state.publicUsername || !state.session);
        const rows = eps
          .map((ep) => {
            const n = ep.episode_number;
            const checked = watchedSet.has(n);
            const epTitle = ep.name || t("episodeUntitled");
            const ariaEp = escapeHtml(`${t("episodeWatchedLabel")}: E${n}. ${epTitle}`);
            return `<label class="series-episode-row">
  <span class="series-episode-meta"><span class="series-episode-num">E${n}.</span><span class="series-episode-name">${escapeHtml(epTitle)}</span></span>
  <input type="checkbox" class="series-episode-check" data-episode-watch ${readOnly ? "disabled" : ""} data-title-id="${titleId}" data-season="${seasonNum}" data-episode="${n}" ${checked ? "checked" : ""} aria-label="${ariaEp}" />
</label>`;
          })
          .join("");
        host.innerHTML = `<div class="series-episode-list" role="group">${rows}</div>`;
        host.dataset.loaded = "1";
      },
      { signal }
    );

    modalRoot.addEventListener(
      "change",
      (e) => {
        const inp = e.target;
        if (!(inp instanceof HTMLInputElement) || !inp.matches("[data-episode-watch]")) return;
        if (state.publicUsername || !state.session) return;
        const titleId = Number(inp.dataset.titleId);
        const seasonNum = Math.floor(Number(inp.dataset.season));
        const epNum = Math.floor(Number(inp.dataset.episode));
        if (!titleId || !Number.isFinite(seasonNum) || !Number.isFinite(epNum)) return;
        const tk = progressTitleKey(titleId);
        const title = state.titles.find((x) => progressTitleKey(x.id) === tk);
        if (!title) return;
        const m = JSON.parse(JSON.stringify(state.watchedEpisodesMap.get(tk) || {}));
        const sk = String(seasonNum);
        let arr = [...(m[sk] || [])];
        if (inp.checked) {
          if (!arr.includes(epNum)) arr.push(epNum);
        } else {
          arr = arr.filter((x) => x !== epNum);
        }
        arr.sort((a, b) => a - b);
        if (arr.length) m[sk] = arr;
        else delete m[sk];
        const norm = normalizeWatchedEpisodesJson(m);
        if (norm) state.watchedEpisodesMap.set(tk, norm);
        else state.watchedEpisodesMap.delete(tk);
        const totalEp = getTotalEpisodesForSeries(title);
        const ep = norm ? countWatchedFromGranular(title, norm) : 0;
        const input = document.querySelector("#series-episodes-input");
        const fill = document.querySelector("#series-progress-fill");
        if (input) input.value = String(ep);
        if (fill && totalEp > 0) fill.style.width = `${(ep / totalEp) * 100}%`;
        scheduleSeriesEpisodeGranularSave(titleId);
      },
      { signal }
    );
  }

  const completedRoot = document.querySelector("[data-completed-seasons-root]");
  if (completedRoot && !state.publicUsername && state.session) {
    const syncCompletedSeasonChecksVisual = () => {
      const first = completedRoot.querySelector("[data-season-complete]");
      if (!(first instanceof HTMLInputElement)) return;
      const titleId = Number(first.dataset.titleId);
      const tkey = progressTitleKey(titleId);
      const title = state.titles.find((x) => progressTitleKey(x.id) === tkey);
      if (!title) return;
      const boxes = completedRoot.querySelectorAll("[data-season-complete]");
      const numbers = [...boxes].filter((b) => b.checked).map((b) => Number(b.dataset.seasonNumber));
      const totalEp = getTotalEpisodesForSeries(title);
      let sum = sumEpisodesForCompletedSeasons(title, numbers);
      if (totalEp > 0) sum = Math.min(totalEp, sum);
      const input = document.querySelector("#series-episodes-input");
      const fill = document.querySelector("#series-progress-fill");
      if (input) input.value = String(sum);
      if (fill && totalEp > 0) fill.style.width = `${(sum / totalEp) * 100}%`;
    };

    completedRoot.addEventListener(
      "change",
      (e) => {
        const el = e.target;
        if (!(el instanceof HTMLInputElement) || !el.matches("[data-season-complete]")) return;
        syncCompletedSeasonChecksVisual();
      },
      { signal }
    );

    document.querySelector("#confirm-seasons-progress-btn")?.addEventListener(
      "click",
      async () => {
        const btn = document.querySelector("#confirm-seasons-progress-btn");
        const titleId = Number(btn?.dataset.titleId || 0);
        if (!titleId) return;
        const tkey = progressTitleKey(titleId);
        const title = state.titles.find((x) => progressTitleKey(x.id) === tkey);
        if (!title) return;

        state.ignoreRealtimeUntilMs = Date.now() + 2000;

        const boxes = completedRoot.querySelectorAll("[data-season-complete]");
        const numbers = [...boxes].filter((b) => b.checked).map((b) => Number(b.dataset.seasonNumber));
        const totalEp = getTotalEpisodesForSeries(title);
        let sum = sumEpisodesForCompletedSeasons(title, numbers);
        if (totalEp > 0) sum = Math.min(totalEp, sum);

        if (btn) {
          btn.disabled = true;
          btn.setAttribute("aria-busy", "true");
        }
        try {
          const { error, watched } = await saveSeriesProgress({
            supabase,
            session: state.session,
            titleId,
            title,
            episodesWatched: sum,
            completedSeasons: numbers.length ? numbers : null,
            watchedEpisodes: null,
            watchedDateInput: getWatchDateInputForTitle(titleId),
            watchedDateIso: inputDateToIsoPreserveLocalDay(getWatchDateInputForTitle(titleId)),
          });
          if (error) {
            showToast(t("episodeProgressSaveError"), "error");
            return;
          }
          state.watchedMap.set(tkey, watched);
          state.watchedAtMap.set(
            tkey,
            inputDateToIsoPreserveLocalDay(getWatchDateInputForTitle(titleId)) || new Date().toISOString()
          );
          state.episodesWatchedMap.set(tkey, sum);
          if (numbers.length) state.completedSeasonsMap.set(tkey, numbers);
          else state.completedSeasonsMap.delete(tkey);
          state.watchedEpisodesMap.delete(tkey);
          await refreshTopTiersData(null, { fetch: false });
          rebuildRecentActivity();
          await refreshActivityInteractions();
          renderTopTiers();
          renderGrid();
          renderModal();
          showToast(t("seasonProgressSaved"), "success");
        } finally {
          if (btn) {
            btn.disabled = false;
            btn.removeAttribute("aria-busy");
          }
        }
      },
      { signal }
    );
  }

  const epInput = document.querySelector("#series-episodes-input");
  const fill = document.querySelector("#series-progress-fill");
  if (epInput && !state.publicUsername && state.session) {
    epInput.addEventListener(
      "input",
      () => {
        const total = Number(epInput.dataset.total);
        let v = Math.floor(Number(epInput.value) || 0);
        if (v < 0) v = 0;
        if (Number.isFinite(total) && v > total) v = total;
        if (String(v) !== epInput.value) epInput.value = String(v);
        if (fill) fill.style.width = `${total > 0 ? (v / total) * 100 : 0}%`;

        window.clearTimeout(seriesEpisodesSaveTimer);
        seriesEpisodesSaveTimer = window.setTimeout(async () => {
          const titleId = Number(epInput.dataset.titleId);
          state.ignoreRealtimeUntilMs = Date.now() + 2000;
          const tk = progressTitleKey(titleId);
          const title = state.titles.find((x) => progressTitleKey(x.id) === tk);
          const { error, watched } = await saveEpisodesWatched({
            supabase,
            session: state.session,
            titleId,
            title,
            episodesWatched: v,
            watchedDateInput: getWatchDateInputForTitle(titleId),
            watchedDateIso: inputDateToIsoPreserveLocalDay(getWatchDateInputForTitle(titleId)),
          });
          if (error) {
            showToast(t("episodeProgressSaveError"), "error");
            return;
          }
          state.watchedMap.set(tk, watched);
          state.watchedAtMap.set(tk, inputDateToIsoPreserveLocalDay(getWatchDateInputForTitle(titleId)) || new Date().toISOString());
          state.episodesWatchedMap.set(tk, v);
          state.completedSeasonsMap.delete(tk);
          state.watchedEpisodesMap.delete(tk);
          document.querySelectorAll(`[data-season-complete][data-title-id="${titleId}"]`).forEach((cb) => {
            if (cb instanceof HTMLInputElement) cb.checked = false;
          });
          await refreshTopTiersData(null, { fetch: false });
          rebuildRecentActivity();
          await refreshActivityInteractions();
          renderTopTiers();
          renderGrid();
          renderModal();
        }, 450);
      },
      { signal }
    );
  }
}

const CREDITS_PREFETCH_TTL_MS = 5 * 60 * 1000;
const CREDITS_PREFETCH_HOVER_MS = 100;
/**
 * Prefetch de ficha completa al hover (más lento que créditos a 100 ms).
 * ~200 ms: más rápido que 280 ms al abrir justo después; sigue filtrando cruces rápidos del cursor.
 */
const DETAILS_PREFETCH_HOVER_MS = 200;

function scheduleCreditsPrefetch(titleId) {
  if (!import.meta.env.VITE_TMDB_API_KEY) return;
  const t = state.titles.find((x) => x.id === titleId);
  if (!t?.tmdb_id) return;
  const prev = state.creditsPrefetchCache.get(titleId);
  if (prev && Date.now() - prev.cachedAt < CREDITS_PREFETCH_TTL_MS) return;
  fetchTmdbCreditsClient({ tmdbId: t.tmdb_id, titleType: t.title_type }).then((c) => {
    if (!c || (!c.director_name && !(c.cast_top && c.cast_top.length))) return;
    state.creditsPrefetchCache.set(titleId, {
      director_name: c.director_name,
      director_profile_path: c.director_profile_path,
      cast_top: c.cast_top,
      cachedAt: Date.now(),
    });
    const idx = state.titles.findIndex((x) => x.id === titleId);
    if (idx < 0) return;
    state.titles[idx] = {
      ...state.titles[idx],
      director_name: state.titles[idx].director_name || c.director_name,
      director_profile_path: state.titles[idx].director_profile_path || c.director_profile_path,
      cast_top:
        Array.isArray(state.titles[idx].cast_top) && state.titles[idx].cast_top.length
          ? state.titles[idx].cast_top
          : c.cast_top || [],
    };
    persistTitleCreditsIfAny(titleId, idx);
    refreshPeopleFilterDropdownIfFocused();
  });
}

function takePrefetchedCredits(titleId) {
  const pref = state.creditsPrefetchCache.get(titleId);
  if (!pref || Date.now() - pref.cachedAt > CREDITS_PREFETCH_TTL_MS) return null;
  return {
    director_name: pref.director_name,
    director_profile_path: pref.director_profile_path,
    cast_top: pref.cast_top,
  };
}

function getGridEl() {
  return document.querySelector("#grid");
}

function rememberCatalogScrollForDetailModal(titleId) {
  const tid = Number(titleId);
  const p = pendingCatalogScrollForCardOpen;
  if (p && Number(p.titleId) === tid && Date.now() - p.t < 2500) {
    catalogScrollYToRestore = p.y;
  } else {
    const se = document.scrollingElement;
    catalogScrollYToRestore =
      se instanceof HTMLElement ? se.scrollTop : (window.pageYOffset || window.scrollY || 0);
  }
  pendingCatalogScrollForCardOpen = null;
}

function applyDocumentScrollY(y) {
  const top = Math.max(0, Number(y) || 0);
  window.scrollTo(0, top);
  const se = document.scrollingElement;
  if (se instanceof HTMLElement) se.scrollTop = top;
  document.documentElement.scrollTop = top;
  document.body.scrollTop = top;
}

function scheduleCatalogScrollRestore(returnFocusEl = null) {
  const y = catalogScrollYToRestore;
  if (y != null) catalogScrollYToRestore = null;
  const el = returnFocusEl instanceof HTMLElement ? returnFocusEl : null;
  if (y == null && !el) return;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (y != null) applyDocumentScrollY(y);
      if (el?.isConnected) {
        const prev = document.activeElement;
        if (prev instanceof HTMLElement && prev !== document.body) prev.blur();
        el.focus({ preventScroll: true });
      }
      if (y != null) {
        applyDocumentScrollY(y);
        requestAnimationFrame(() => {
          applyDocumentScrollY(y);
          window.setTimeout(() => {
            if (y != null) applyDocumentScrollY(y);
          }, 0);
        });
      }
    });
  });
}

let gridCardOpenPointerBound = false;
let overviewToggleDelegationBound = false;

/** «Ver más» en sinopsis: solo DOM, sin renderModal (evita recargar iframe del trailer). */
function ensureOverviewToggleDelegation() {
  if (overviewToggleDelegationBound) return;
  overviewToggleDelegationBound = true;
  document.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest?.("#toggle-overview-btn");
      if (!btn) return;
      const backdrop = document.querySelector("#detail-modal-backdrop");
      if (!backdrop || !backdrop.contains(btn)) return;
      e.preventDefault();
      const wrap = backdrop.querySelector(".overview-wrap");
      if (!wrap) return;
      const expanded = wrap.classList.toggle("is-expanded");
      btn.setAttribute("aria-expanded", expanded ? "true" : "false");
      btn.textContent = expanded ? t("viewLess") : t("viewMore");
    },
    false
  );
}

function ensureGridRootDelegation() {
  ensureOverviewToggleDelegation();
  if (!gridCardOpenPointerBound) {
    gridCardOpenPointerBound = true;
    document.addEventListener(
      "pointerdown",
      (e) => {
        const grid = getGridEl();
        const openBtn = e.target.closest?.(".card-open");
        if (!grid || !openBtn || !grid.contains(openBtn)) {
          pendingCatalogScrollForCardOpen = null;
          return;
        }
        if (e.button != null && e.button !== 0) return;
        const se = document.scrollingElement;
        const y =
          se instanceof HTMLElement ? se.scrollTop : (window.pageYOffset || window.scrollY || 0);
        pendingCatalogScrollForCardOpen = {
          y,
          titleId: Number(openBtn.dataset.titleId),
          t: Date.now(),
        };
      },
      true
    );
  }
  if (gridRootDelegationBound) return;
  gridRootDelegationBound = true;

  document.addEventListener(
    "click",
    (e) => {
      const grid = getGridEl();
      if (!grid) return;
      const watchBtn = e.target.closest?.(".watch-toggle");
      if (watchBtn && grid.contains(watchBtn)) {
        e.stopPropagation();
        const titleId = Number(watchBtn.dataset.titleId);
        void applyToggle(titleId, { watchedDateInput: getWatchDateInputForTitle(titleId) });
        return;
      }
      const openBtn = e.target.closest?.(".card-open");
      if (!openBtn || !grid.contains(openBtn)) return;
      const titleId = Number(openBtn.dataset.titleId);
      detailModalReturnFocusEl = openBtn instanceof HTMLElement ? openBtn : null;
      state.selectedTitleId = titleId;
      rememberCatalogScrollForDetailModal(titleId);
      void (async () => {
        setWatchDateInputForTitle(state.selectedTitleId, getWatchDateInputForTitle(state.selectedTitleId));
        state.detailLoading = false;
        // Antes del primer pintado: quitar S0 en memoria/caché (el primer render iba antes de ensureDetailMetadata).
        scrubSeasonZeroFromTitleAndDetailCache(state.selectedTitleId);
        renderModal();
        await ensureDetailMetadata(state.selectedTitleId);
      })();
    },
    false
  );

  document.addEventListener(
    "pointerover",
    (e) => {
      if (e.pointerType === "touch") return;
      const grid = getGridEl();
      const open = e.target.closest?.(".card-open");
      if (!grid || !open || !grid.contains(open)) return;
      const titleId = Number(open.dataset.titleId);
      if (!prefetchTimersByCardOpen.has(open)) {
        const timer = window.setTimeout(() => {
          prefetchTimersByCardOpen.delete(open);
          scheduleCreditsPrefetch(titleId);
        }, CREDITS_PREFETCH_HOVER_MS);
        prefetchTimersByCardOpen.set(open, timer);
      }
      if (!detailPrefetchTimersByCardOpen.has(open)) {
        const detailTimer = window.setTimeout(() => {
          detailPrefetchTimersByCardOpen.delete(open);
          scheduleDetailsPrefetch(titleId);
        }, DETAILS_PREFETCH_HOVER_MS);
        detailPrefetchTimersByCardOpen.set(open, detailTimer);
      }
    },
    { passive: true }
  );

  document.addEventListener(
    "pointerout",
    (e) => {
      if (e.pointerType === "touch") return;
      const grid = getGridEl();
      const open = e.target.closest?.(".card-open");
      if (!grid || !open || !grid.contains(open)) return;
      const related = e.relatedTarget;
      if (related && open.contains(related)) return;
      const t = prefetchTimersByCardOpen.get(open);
      if (t) {
        window.clearTimeout(t);
        prefetchTimersByCardOpen.delete(open);
      }
      const dt = detailPrefetchTimersByCardOpen.get(open);
      if (dt) {
        window.clearTimeout(dt);
        detailPrefetchTimersByCardOpen.delete(open);
      }
    },
    { passive: true }
  );
}

function catalogFiltersActive() {
  return Boolean(
    (state.query && String(state.query).trim()) ||
      state.filter !== "all" ||
      state.selectedGenre !== "all" ||
      (Array.isArray(state.selectedPeople) && state.selectedPeople.length > 0)
  );
}

function updateCatalogSearchHint(visible) {
  const el = document.querySelector("#catalog-search-hint");
  if (!el) return;
  if (!catalogFiltersActive()) {
    el.textContent = "";
    el.hidden = true;
    return;
  }
  el.textContent = t("catalogSearchHint", { n: visible.length });
  el.hidden = false;
}

function updateGridStatsAndProgress(visible) {
  const watchedCount = state.titles.filter((m) => state.watchedMap.get(progressTitleKey(m.id))).length;
  const totalCount = state.titles.length;
  const progress = totalCount > 0 ? Math.max(0, Math.min(100, (watchedCount / totalCount) * 100)) : 0;
  const statsLine = document.querySelector("#stats-line");
  if (statsLine) {
    statsLine.textContent = t("stats", { watched: watchedCount, total: totalCount, visible: visible.length });
  }
  const progressFill = document.querySelector("#progress-fill");
  if (progressFill) {
    progressFill.style.width = `${progress}%`;
    progressFill.setAttribute("aria-label", `${watchedCount}/${totalCount}`);
    progressFill.setAttribute("aria-valuenow", String(Math.round(progress)));
    progressFill.title = `${watchedCount}/${totalCount}`;
  }
  updateCatalogSearchHint(visible);
}

function visibleItemsIdsKey(visible) {
  return visible.map((x) => progressTitleKey(x.id)).join(",");
}

/** Si el conjunto visible no cambió, repinta solo esa tarjeta para no recargar todas las portadas. */
function tryPatchSingleGridCard(titleId) {
  const grid = document.querySelector("#grid");
  if (!grid || state.loading) return false;
  const visible = getVisibleItems({
    titles: state.titles,
    watchedMap: state.watchedMap,
    personalRatingMap: state.personalRatingMap,
    filter: state.filter,
    query: state.query,
    selectedGenre: state.selectedGenre,
    sort: state.sort,
    selectedPeopleIds: (state.selectedPeople || []).map((p) => p.id),
  });
  const newKey = visibleItemsIdsKey(visible);
  if (!lastGridVisibleIdsKey || newKey !== lastGridVisibleIdsKey) return false;
  const tid = progressTitleKey(titleId);
  const item = visible.find((x) => progressTitleKey(x.id) === tid);
  if (!item) return false;
  const card = grid.querySelector(`article.card[data-title-id="${item.id}"]`);
  if (!card) return false;
  card.outerHTML = paintSingleCard({ state, t, item });
  lastGridPaintSignature = gridPaintSignature({ state, visible });
  updateGridStatsAndProgress(visible);
  return true;
}

function renderGrid() {
  const grid = document.querySelector("#grid");
  if (!grid) return;
  ensureGridRootDelegation();
  state.availableGenres = getAvailableGenres(state.titles);
  if (state.selectedGenre !== "all" && !state.availableGenres.includes(state.selectedGenre)) {
    state.selectedGenre = "all";
  }

  if (state.loading && !state.titles.length) {
    grid.innerHTML = gridSkeletonTemplate();
    grid.setAttribute("aria-busy", "true");
    lastGridPaintSignature = "__skeleton__";
    lastGridVisibleIdsKey = "";
    const statsLine = document.querySelector("#stats-line");
    if (statsLine) statsLine.textContent = "";
    const progressFill = document.querySelector("#progress-fill");
    if (progressFill) {
      progressFill.style.width = "0%";
      progressFill.setAttribute("aria-valuenow", "0");
    }
    const searchHint = document.querySelector("#catalog-search-hint");
    if (searchHint) {
      searchHint.textContent = "";
      searchHint.hidden = true;
    }
    return;
  }
  grid.removeAttribute("aria-busy");

  const visible = getVisibleItems({
    titles: state.titles,
    watchedMap: state.watchedMap,
    personalRatingMap: state.personalRatingMap,
    filter: state.filter,
    query: state.query,
    selectedGenre: state.selectedGenre,
    sort: state.sort,
    selectedPeopleIds: (state.selectedPeople || []).map((p) => p.id),
  });
  updateGridStatsAndProgress(visible);

  const nextSig = gridPaintSignature({ state, visible });
  if (!state.loading && nextSig === lastGridPaintSignature && grid.innerHTML.length > 0) {
    return;
  }
  lastGridPaintSignature = nextSig;
  grid.innerHTML = paintGrid({ state, t, visible });
  lastGridVisibleIdsKey = visibleItemsIdsKey(visible);
}

function renderTopTiers() {
  if (state.publicUsername) return;
  const root = document.querySelector("#top-tiers-root");
  if (!root) return;
  root.innerHTML = topTiersTemplate({ state, t });
}

function syncActiveChips(selector, activeValue, dataKey) {
  document.querySelectorAll(selector).forEach((button) => {
    const isActive = button?.dataset?.[dataKey] === activeValue;
    button.classList.toggle("active", isActive);
    if (button instanceof HTMLElement && button.getAttribute("role") === "radio") {
      button.setAttribute("aria-checked", isActive ? "true" : "false");
      button.setAttribute("tabindex", isActive ? "0" : "-1");
    }
  });
}

function renderModal() {
  const modalRoot = document.querySelector("#detail-modal-root");
  if (!modalRoot) return;
  const willStayOpen = Boolean(state.selectedTitleId);
  /* Siempre false: el foco al catálogo va después de restaurar scroll (evita scrollIntoView ~1100px). */
  detailModalFocusTrapRelease?.({ restoreFocus: false });
  detailModalFocusTrapRelease = null;

  if (state.selectedTitleId) {
    setWatchDateInputForTitle(state.selectedTitleId, getWatchDateInputForTitle(state.selectedTitleId));
  }
  modalRoot.innerHTML = detailModalTemplate({ state, t });
  document.body.classList.toggle("modal-open", Boolean(state.selectedTitleId));
  bindModalEvents();

  if (state.selectedTitleId) {
    const backdrop = document.querySelector("#detail-modal-backdrop");
    if (backdrop) {
      detailModalFocusTrapRelease = createFocusTrap(backdrop, {
        returnFocus: detailModalReturnFocusEl,
        onEscape: () => {
          state.selectedTitleId = null;
          flushPendingGridRefresh();
          renderModal();
        },
      });
    }
  } else {
    const returnEl = detailModalReturnFocusEl;
    detailModalReturnFocusEl = null;
    scheduleCatalogScrollRestore(returnEl);
  }
}

function isCatalogRequestStale(requestSeq) {
  return Number(requestSeq) !== Number(state.activeCatalogRequestSeq);
}

async function drainRealtimeQueueIfIdle() {
  if (realtimeQueueDrainInFlight) return;
  if (state.loading) return;
  if (!Array.isArray(state.realtimeUserProgressQueue) || !state.realtimeUserProgressQueue.length) return;
  realtimeQueueDrainInFlight = true;
  try {
    while (!state.loading && state.realtimeUserProgressQueue.length) {
      const payload = state.realtimeUserProgressQueue.shift();
      if (!payload) continue;
      await handleUserProgressRealtime(payload);
    }
  } finally {
    realtimeQueueDrainInFlight = false;
  }
}

async function refreshCatalog() {
  const requestSeq = ++catalogRefreshRequestSeq;
  state.activeCatalogRequestSeq = requestSeq;
  const ownerId = state.publicUsername ? state.publicOwnerId : state.session?.user?.id;
  if (!ownerId) {
    if (!isCatalogRequestStale(requestSeq)) {
      state.loading = false;
      state.restorePeopleFromSessionAfterCatalog = false;
    }
    return;
  }
  state.loading = true;

  try {
    const result = await withTimeout(
      loadCatalogAndProgress({
        supabase,
        ownerId,
        listId: state.listId,
        session: state.session,
        isPublicView: Boolean(state.publicUsername),
        onLegacyMigration: async ({ titles, listId }) => {
          await migrateLegacyStorageOnce({
            supabase,
            session: state.session,
            titles,
            listId,
          });
        },
      }),
      75000
    );
    if (isCatalogRequestStale(requestSeq)) return;

    state.titles = stripSeasonsFromTitlesArray(mergeCreditsIntoTitles(result.titles));
    state.watchedMap = result.watchedMap;
    state.watchedAtMap = result.watchedAtMap || new Map();
    state.personalRatingMap = result.personalRatingMap || new Map();
    state.personalNoteMap = result.personalNoteMap || new Map();
    state.episodesWatchedMap = result.episodesWatchedMap || new Map();
    state.completedSeasonsMap = result.completedSeasonsMap || new Map();
    state.watchedEpisodesMap = result.watchedEpisodesMap || new Map();
    try {
      await withTimeout(refreshTopTiersData(ownerId), 25000);
    } catch {
      if (isCatalogRequestStale(requestSeq)) return;
      try {
        state.topTierCandidates = [];
        rebuildTopTiers();
      } catch {
        /* ignore */
      }
    }
    rebuildRecentActivity();
    try {
      await loadFollowingFeedInitial();
    } catch {
      state.followingFeedItems = [];
      state.followingFeedHasMore = false;
    }
    try {
      await withTimeout(refreshActivityInteractions(ownerId), 25000);
    } catch {
      if (isCatalogRequestStale(requestSeq)) return;
      state.activityLikes = new Set();
      state.activityCommentsByTitle = new Map();
      state.activityCountsByTitle = new Map();
    }
    try {
      state.latestSync = await withTimeout(loadLatestSync({ supabase, listId: state.listId }), 12000);
    } catch {
      if (isCatalogRequestStale(requestSeq)) return;
      state.latestSync = null;
    }
    if (isCatalogRequestStale(requestSeq)) return;
    state.errorMessage = "";
    state.catalogLoadRetryable = false;
    if (!state.titles.length && !state.query && state.filter === "all") {
      state.errorMessage = t("listEmptyData");
    }
    applySelectedPeopleAfterCatalogLoad();
    startCreditsBackfillIfNeeded();
  } catch (e) {
    const msg = String(e?.message || "");
    if (msg.includes("timeout") || msg.includes("Request timeout")) {
      throw new Error(t("listLoadTimeout"));
    }
    throw e;
  } finally {
    if (!isCatalogRequestStale(requestSeq)) {
      state.loading = false;
      await drainRealtimeQueueIfIdle();
    }
  }
}

async function safeRefreshCatalog() {
  try {
    await refreshCatalog();
    return true;
  } catch (error) {
    state.loading = false;
    state.restorePeopleFromSessionAfterCatalog = false;
    state.catalogLoadRetryable = true;
    state.errorMessage = `${t("listLoadError")} ${String(error?.message || "").trim()}`.trim();
    showToast(t("listLoadError"), "error");
    return false;
  }
}

/** Serie vista en BD pero sin episodios/temporadas en cliente — sincroniza con metadatos (p. ej. marca antigua). */
async function maybeBackfillWatchedSeriesProgress(titleId) {
  if (!state.session || state.publicUsername) return false;
  const tid = progressTitleKey(titleId);
  const idx = state.titles.findIndex((x) => progressTitleKey(x.id) === tid);
  if (idx < 0) return false;
  const title = state.titles[idx];
  if (!needsWatchedSeriesProgressBackfill(title, state)) return false;
  const snap = getFullSeriesProgressForMarkWatched(title);
  if (!snap) return false;
  state.ignoreRealtimeUntilMs = Date.now() + 2000;
  const watchedDateIso =
    inputDateToIsoPreserveLocalDay(getWatchDateInputForTitle(tid)) ||
    state.watchedAtMap.get(tid) ||
    new Date().toISOString();
  const { error, watched } = await saveSeriesProgress({
    supabase,
    session: state.session,
    titleId: tid,
    title,
    episodesWatched: snap.episodesWatched,
    completedSeasons: snap.completedSeasons,
    watchedDateIso,
    watchedDateInput: getWatchDateInputForTitle(tid),
  });
  if (error) return false;
  state.watchedMap.set(tid, watched);
  if (snap.episodesWatched != null) state.episodesWatchedMap.set(tid, snap.episodesWatched);
  if (Array.isArray(snap.completedSeasons) && snap.completedSeasons.length) {
    state.completedSeasonsMap.set(tid, snap.completedSeasons);
  } else {
    state.completedSeasonsMap.delete(tid);
  }
  return true;
}

/** Quita S0 de `state.titles` y entradas de `detailCache` del título (caché vieja o APIs sin filtrar). */
function scrubSeasonZeroFromTitleAndDetailCache(rawTitleId) {
  const tid = progressTitleKey(rawTitleId);
  const idx = state.titles.findIndex((x) => progressTitleKey(x.id) === tid);
  if (idx < 0) return;
  const row = state.titles[idx];
  if (row?.title_type !== "series") return;
  const stripped = stripSeasonZeroSeasons(row.seasons || []);
  state.titles[idx] = { ...row, seasons: stripped };
  const prefix = `${tid}:`;
  for (const key of state.detailCache.keys()) {
    if (!String(key).startsWith(prefix)) continue;
    const ent = state.detailCache.get(key);
    if (!ent || !Array.isArray(ent.seasons)) continue;
    state.detailCache.set(key, { ...ent, seasons: stripSeasonZeroSeasons(ent.seasons) });
  }
}

/** Promesas in-flight de `fetchTitleDetails`+créditos (clave `${tid}:${lang}`) para deduplicar prefetch y modal. */
const detailFetchPromises = new Map();

function seriesCompletenessForDetailTitle(t, rawTitleId) {
  if (t?.title_type !== "series") return null;
  const pk = progressTitleKey(rawTitleId);
  return isSeriesFullyWatched(t, {
    completedSeasons: state.completedSeasonsMap.get(pk),
    episodesWatched: state.episodesWatchedMap.get(pk),
  });
}

function detailCacheEntryServesModal(cached, title) {
  if (!cached) return false;
  const cachedHasProviders = Boolean(
    cached?.watch_providers_ar &&
      typeof cached.watch_providers_ar === "object" &&
      String(cached.watch_providers_ar.country || "").toUpperCase() === "AR" &&
      ((Array.isArray(cached.watch_providers_ar.providers) && cached.watch_providers_ar.providers.length > 0) ||
        (Array.isArray(cached.watch_providers_ar.flatrate) && cached.watch_providers_ar.flatrate.length > 0) ||
        (Array.isArray(cached.watch_providers_ar.rent_buy) && cached.watch_providers_ar.rent_buy.length > 0))
  );
  if (!cachedHasProviders) return false;
  const cachedCreditsOk =
    !title.tmdb_id ||
    Boolean(cached?.director_name) ||
    (Array.isArray(cached?.cast_top) && cached.cast_top.length > 0);
  return cachedCreditsOk;
}

function titleDetailIsAlreadyRich(title) {
  const hasLocalizedOverview = Boolean(title.overview);
  const hasProvidersSnapshot = Boolean(
    title.watch_providers_ar &&
      typeof title.watch_providers_ar === "object" &&
      String(title.watch_providers_ar.country || "").toUpperCase() === "AR" &&
      Array.isArray(title.watch_providers_ar.providers) &&
      title.watch_providers_ar.providers.length > 0
  );
  const hasMeaningfulCredits =
    !title.tmdb_id ||
    Boolean(title.director_name) ||
    (Array.isArray(title.cast_top) && title.cast_top.length > 0);
  return Boolean(
    hasLocalizedOverview &&
      (Array.isArray(title.genres) && title.genres.length) &&
      title.runtime_minutes &&
      title.vote_average &&
      hasProvidersSnapshot &&
      (title.title_type !== "series" ||
        (Number.isFinite(Number(title.seasons_count)) &&
          Number.isFinite(Number(title.episodes_count)) &&
          String(title.series_status || "").trim())) &&
      hasMeaningfulCredits
  );
}

/**
 * Carga detalle + créditos y fusiona en `state`/`detailCache`. Deduplicado por `cacheKey`;
 * el modal y el prefetch al hover comparten la misma promesa.
 */
async function mergeTitleDetailsFromNetwork(titleId, { fromModal = false, showFetchErrorToast = false } = {}) {
  const tid = progressTitleKey(titleId);
  const cacheKey = `${tid}:${state.lang}`;
  const existing = detailFetchPromises.get(cacheKey);
  if (existing) return existing;

  const p = (async () => {
    let idx = state.titles.findIndex((x) => progressTitleKey(x.id) === tid);
    if (idx < 0) return { shouldRefreshGrid: false };
    const snap = state.titles[idx];
    const prefCredits = takePrefetchedCredits(titleId);
    const creditsPromise = prefCredits
      ? Promise.resolve(prefCredits)
      : fetchTmdbCreditsClient({ tmdbId: snap.tmdb_id, titleType: snap.title_type }).then((c) => {
          if (c && (c.director_name || (c.cast_top && c.cast_top.length))) {
            state.creditsPrefetchCache.set(titleId, {
              director_name: c.director_name,
              director_profile_path: c.director_profile_path,
              cast_top: c.cast_top,
              cachedAt: Date.now(),
            });
          }
          return c;
        });

    const before = state.titles[idx];
    const [detailsSettled, creditsSettled] = await Promise.allSettled([
      fetchTitleDetails({ title: snap, lang: state.lang }),
      creditsPromise,
    ]);

    idx = state.titles.findIndex((x) => progressTitleKey(x.id) === tid);
    if (idx < 0) return { shouldRefreshGrid: false };

    let shouldRefreshGrid = false;

    if (detailsSettled.status === "fulfilled") {
      const details = detailsSettled.value;
      let mergedDetails = {
        ...details.title,
        metadata_source: details.source,
        overview_lang: details.title?.overview_lang || "en",
      };
      if (Array.isArray(mergedDetails.seasons)) {
        mergedDetails = { ...mergedDetails, seasons: stripSeasonZeroSeasons(mergedDetails.seasons) };
      }
      const detailBeforeFull = seriesCompletenessForDetailTitle(before, titleId);
      state.detailCache.set(cacheKey, mergedDetails);
      state.titles[idx] = { ...state.titles[idx], ...mergedDetails };
      const detailAfterFull = seriesCompletenessForDetailTitle(state.titles[idx], titleId);
      if (
        fromModal &&
        detailBeforeFull != null &&
        detailAfterFull != null &&
        detailBeforeFull !== detailAfterFull
      ) {
        showToast(t("seriesMetadataCompletenessChanged"), "info");
      }
      shouldRefreshGrid = hasCardRenderableChanges(before, state.titles[idx]);
    } else if (showFetchErrorToast) {
      showToast(t("detailsLoadError"), "error");
    }

    const creditsClient = creditsSettled.status === "fulfilled" ? creditsSettled.value : null;
    if (creditsClient && (creditsClient.director_name || (creditsClient.cast_top && creditsClient.cast_top.length))) {
      state.titles[idx] = {
        ...state.titles[idx],
        director_name: creditsClient.director_name,
        director_profile_path: state.titles[idx].director_profile_path || creditsClient.director_profile_path,
        cast_top: creditsClient.cast_top,
      };
      const prev = state.detailCache.get(cacheKey) || {};
      state.detailCache.set(cacheKey, {
        ...prev,
        director_name: creditsClient.director_name,
        director_profile_path: creditsClient.director_profile_path ?? prev.director_profile_path,
        cast_top: creditsClient.cast_top,
      });
    }

    persistTitleCreditsIfAny(titleId, idx);
    refreshPeopleFilterDropdownIfFocused();

    return { shouldRefreshGrid };
  })();

  detailFetchPromises.set(cacheKey, p);
  p.finally(() => {
    if (detailFetchPromises.get(cacheKey) === p) detailFetchPromises.delete(cacheKey);
  });
  return p;
}

function scheduleDetailsPrefetch(titleId) {
  if (state.publicUsername || state.loading) return;
  const tid = progressTitleKey(titleId);
  scrubSeasonZeroFromTitleAndDetailCache(tid);
  const idx = state.titles.findIndex((x) => progressTitleKey(x.id) === tid);
  if (idx < 0) return;
  const title = state.titles[idx];
  const cacheKey = `${tid}:${state.lang}`;
  if (detailFetchPromises.has(cacheKey)) return;
  if (titleDetailIsAlreadyRich(title)) return;
  if (state.detailCache.has(cacheKey)) {
    const cached = state.detailCache.get(cacheKey);
    if (detailCacheEntryServesModal(cached, title)) return;
  }
  void mergeTitleDetailsFromNetwork(titleId, { fromModal: false, showFetchErrorToast: false }).then(
    ({ shouldRefreshGrid }) => {
      if (!shouldRefreshGrid) return;
      if (state.selectedTitleId) state.pendingGridRefresh = true;
      else renderGrid();
    }
  );
}

async function ensureDetailMetadata(titleId, { force = false } = {}) {
  const tid = progressTitleKey(titleId);
  const idx = state.titles.findIndex((x) => progressTitleKey(x.id) === tid);
  if (idx < 0) return;
  scrubSeasonZeroFromTitleAndDetailCache(tid);
  let title = state.titles[idx];
  const cacheKey = `${tid}:${state.lang}`;
  let detailStateDirty = false;

  if (title.title_type === "series" && title.tmdb_id) {
    const needsSeasons = regularSeasonsList(title).length === 0;
    if (needsSeasons) {
      const tvBeforeFull = seriesCompletenessForDetailTitle(title, titleId);
      const tvExtra = await fetchTmdbTvDetailClient({ tmdbId: title.tmdb_id });
      if (tvExtra) {
        const nextSeasons = stripSeasonZeroSeasons(
          tvExtra.seasons?.length ? tvExtra.seasons : state.titles[idx].seasons || []
        );
        state.titles[idx] = {
          ...state.titles[idx],
          seasons: nextSeasons,
          seasons_count: tvExtra.seasons_count ?? state.titles[idx].seasons_count,
          episodes_count: tvExtra.episodes_count ?? state.titles[idx].episodes_count,
          series_status: tvExtra.series_status ?? state.titles[idx].series_status,
        };
        title = state.titles[idx];
        const tvAfterFull = seriesCompletenessForDetailTitle(title, titleId);
        if (tvBeforeFull != null && tvAfterFull != null && tvBeforeFull !== tvAfterFull) {
          showToast(t("seriesMetadataCompletenessChanged"), "info");
        }
        const prevCache = state.detailCache.get(cacheKey) || {};
        state.detailCache.set(cacheKey, {
          ...prevCache,
          seasons: title.seasons,
          seasons_count: title.seasons_count,
          episodes_count: title.episodes_count,
          series_status: title.series_status,
        });
        detailStateDirty = true;
      }
    }
  }

  if (titleDetailIsAlreadyRich(title) && !force) {
    state.detailLoading = false;
    const progressChanged = await maybeBackfillWatchedSeriesProgress(titleId);
    if ((progressChanged || detailStateDirty) && progressTitleKey(state.selectedTitleId) === tid) renderModal();
    return;
  }

  if (force) state.detailCache.delete(cacheKey);
  if (!force && state.detailCache.has(cacheKey)) {
    const cached = state.detailCache.get(cacheKey);
    if (detailCacheEntryServesModal(cached, title)) {
      const merged = { ...title, ...cached };
      if (Array.isArray(merged.seasons)) {
        merged.seasons = stripSeasonZeroSeasons(merged.seasons);
      }
      state.titles[idx] = merged;
      persistTitleCreditsIfAny(titleId, idx);
      state.detailLoading = false;
      await maybeBackfillWatchedSeriesProgress(titleId);
      renderModal();
      return;
    }
    // Drop stale cache entries that were saved before providers support.
    state.detailCache.delete(cacheKey);
  }

  state.detailLoading = true;
  if (progressTitleKey(state.selectedTitleId) === tid) renderModal();
  const { shouldRefreshGrid } = await mergeTitleDetailsFromNetwork(titleId, {
    fromModal: true,
    showFetchErrorToast: true,
  });

  state.detailLoading = false;
  if (shouldRefreshGrid) {
    if (state.selectedTitleId) state.pendingGridRefresh = true;
    else renderGrid();
  }
  await maybeBackfillWatchedSeriesProgress(titleId);
  renderModal();
}

async function applyToggle(titleId, { watchedDateInput = "" } = {}) {
  if (state.publicUsername || !state.session) return;
  const tid = progressTitleKey(titleId);
  // Ignore immediate realtime echo from our own write to avoid full app rerender flicker.
  state.ignoreRealtimeUntilMs = Date.now() + 1500;
  state.watchToggleBusyId = tid;
  if (!tryPatchSingleGridCard(titleId)) renderGrid();

  try {
    const wasWatched = Boolean(state.watchedMap.get(tid));
    let title = state.titles.find((x) => progressTitleKey(x.id) === tid);
    let seriesProgress = null;
    if (!wasWatched && title?.title_type === "series") {
      await ensureDetailMetadata(tid);
      title = state.titles.find((x) => progressTitleKey(x.id) === tid);
      seriesProgress = getFullSeriesProgressForMarkWatched(title);
    }
    const safeWatchDateInput = normalizeInputDate(watchedDateInput) || getWatchDateInputForTitle(tid);
    const watchedDateIso = inputDateToIsoPreserveLocalDay(safeWatchDateInput) || new Date().toISOString();
    setWatchDateInputForTitle(tid, safeWatchDateInput);
    const { error } = await toggleWatched({
      supabase,
      session: state.session,
      watchedMap: state.watchedMap,
      personalRatingMap: state.personalRatingMap,
      titleId: tid,
      watchedDateInput: safeWatchDateInput,
      watchedDateIso,
      seriesProgress,
    });
    if (error) {
      showToast(t("watchUpdateError"), "error");
      await refreshCatalog();
    } else {
      const nowWatched = Boolean(state.watchedMap.get(tid));
      if (!nowWatched) {
        state.watchedAtMap.delete(tid);
        state.personalNoteMap.delete(tid);
        state.noteSaveStateByTitle.delete(tid);
        state.episodesWatchedMap.delete(tid);
        state.completedSeasonsMap.delete(tid);
      } else {
        state.watchedAtMap.set(tid, watchedDateIso);
        if (seriesProgress) {
          if (seriesProgress.episodesWatched != null) state.episodesWatchedMap.set(tid, seriesProgress.episodesWatched);
          if (Array.isArray(seriesProgress.completedSeasons) && seriesProgress.completedSeasons.length) {
            state.completedSeasonsMap.set(tid, seriesProgress.completedSeasons);
          } else {
            state.completedSeasonsMap.delete(tid);
          }
        }
      }
      if (!wasWatched && nowWatched) {
        triggerWatchCelebration(tid);
      }
    }
    await refreshTopTiersData(null, { fetch: false });
    rebuildRecentActivity();
    await refreshActivityInteractions();
  } finally {
    state.watchToggleBusyId = null;
  }
  renderTopTiers();
  if (!tryPatchSingleGridCard(titleId)) {
    renderGrid();
  }
  if (progressTitleKey(state.selectedTitleId) === tid) renderModal();
}

function showToast(message, type = "info") {
  state.toast = { message, type };
  renderToast();
  window.clearTimeout(showToast._timer);
  showToast._timer = window.setTimeout(() => {
    state.toast = null;
    renderToast();
  }, 2800);
}

function renderToast() {
  const el = document.querySelector("#toast");
  if (!el) return;
  el.textContent = state.toast?.message || "";
  el.className = `toast ${state.toast ? "show" : ""} ${state.toast?.type || "info"}`.trim();
}

function bindPersonalRatingEvents() {
  const root = document.querySelector("#personal-rating");
  const titleId = Number(root?.dataset?.titleId || 0);
  const tid = progressTitleKey(titleId);
  if (!root || !titleId || !state.session) return;
  const starButtons = root.querySelectorAll("[data-rating-star]");
  if (!starButtons.length) return;
  const scoreEl = root.querySelector("[data-personal-score]");
  const saveEl = root.querySelector("[data-personal-save]");
  const inputEl = root.querySelector("[data-personal-input]");
  let committed10 = Number(state.personalRatingMap.get(tid));
  let committed5 = Number.isFinite(committed10) ? Math.max(0, Math.min(5, committed10 / 2)) : 0;
  let preview5 = committed5;
  let savingInFlight = false;

  const computeFromPointer = (event, star) => {
    const rect = star.getBoundingClientRect();
    const clientX = Number(event.clientX || 0);
    const half = clientX - rect.left < rect.width / 2;
    const starNumber = Number(star.dataset.ratingStar);
    return half ? starNumber - 0.5 : starNumber;
  };

  const paint = (value5) => {
    const normalized5 = Number.isFinite(value5) ? Math.max(0, Math.min(5, value5)) : 0;
    starButtons.forEach((star) => {
      const i = Number(star.dataset.ratingStar);
      star.classList.remove("full", "half", "star-empty");
      if (normalized5 >= i) star.classList.add("full");
      else if (normalized5 >= i - 0.5) star.classList.add("half");
      else star.classList.add("star-empty");
    });
    if (scoreEl) {
      const as10 = normalized5 > 0 ? Math.round(normalized5 * 20) / 10 : null;
      scoreEl.textContent = as10 ? `${as10.toFixed(1)} / 10` : t("notRatedYet");
    }
  };

  const setSaveState = (status) => {
    if (status) state.ratingSaveStateByTitle.set(tid, status);
    else state.ratingSaveStateByTitle.delete(tid);
    if (!saveEl) return;
    saveEl.className = `personal-rating-save ${status}`.trim();
    if (status === "saving") saveEl.textContent = t("ratingSaving");
    else if (status === "saved") saveEl.textContent = t("ratingSaved");
    else if (status === "error") saveEl.textContent = t("ratingSaveError");
    else saveEl.textContent = "";
  };

  const updateInput = (value10) => {
    if (!inputEl) return;
    inputEl.value = Number.isFinite(value10) ? value10.toFixed(1) : "";
  };

  const normalizeManualInput = (raw) => {
    const s = String(raw ?? "").trim();
    if (!s) return null;
    const value = Number(s.replace(",", "."));
    if (!Number.isFinite(value)) return null;
    return Math.max(0.1, Math.min(10, Math.round(value * 10) / 10));
  };

  const commitRating10 = async (rating10) => {
    if (!Number.isFinite(rating10) || savingInFlight) return;
    savingInFlight = true;
    setSaveState("saving");
    try {
      // Ignore realtime echo from this own write to avoid stale "saving" UI.
      state.ignoreRealtimeUntilMs = Date.now() + 2000;
      const { error } = await withTimeout(
        persistPersonalRating({
          supabase,
          session: state.session,
          titleId: tid,
          rating10,
        }),
        12000
      );
      if (error) {
        setSaveState("error");
        return;
      }
      committed10 = rating10;
      committed5 = Math.max(0, Math.min(5, committed10 / 2));
      preview5 = committed5;
      state.personalRatingMap.set(tid, committed10);
      await refreshTopTiersData(null, { fetch: false });
      renderTopTiers();
      paint(preview5);
      updateInput(committed10);
      setSaveState("saved");
      window.setTimeout(() => {
        if (state.ratingSaveStateByTitle.get(tid) === "saved") {
          setSaveState("");
        }
      }, 1600);
    } catch {
      setSaveState("error");
    } finally {
      savingInFlight = false;
    }
  };

  paint(committed5);
  updateInput(committed10);
  setSaveState(state.ratingSaveStateByTitle.get(tid) || "");

  starButtons.forEach((star) => {
    star.addEventListener("mousemove", (event) => {
      const next = computeFromPointer(event, star);
      if (!Number.isFinite(next) || next === preview5) return;
      preview5 = next;
      paint(preview5);
    });
    star.addEventListener("click", (event) => {
      const clicked5 = computeFromPointer(event, star);
      if (!Number.isFinite(clicked5)) return;
      preview5 = clicked5;
      paint(preview5);
      const rating10 = Math.max(0.1, Math.min(10, Math.round(clicked5 * 2 * 10) / 10));
      updateInput(rating10);
    });
  });

  root.addEventListener("mouseleave", () => {
    preview5 = committed5;
    paint(preview5);
  });

  inputEl?.addEventListener("input", () => {
    const parsed = normalizeManualInput(inputEl.value);
    if (!Number.isFinite(parsed)) return;
    preview5 = Math.max(0, Math.min(5, parsed / 2));
    paint(preview5);
  });

  inputEl?.addEventListener("blur", () => {
    const parsed = normalizeManualInput(inputEl.value);
    if (!Number.isFinite(parsed)) {
      updateInput(committed10);
      preview5 = committed5;
      paint(preview5);
      return;
    }
    preview5 = Math.max(0, Math.min(5, parsed / 2));
    paint(preview5);
  });

  document.querySelector("#confirm-personal-rating-btn")?.addEventListener("click", async () => {
    const parsed = normalizeManualInput(inputEl?.value);
    let rating10;
    if (Number.isFinite(parsed)) {
      rating10 = parsed;
    } else {
      if (!Number.isFinite(preview5) || preview5 <= 0) {
        showToast(t("ratingInvalid"), "error");
        return;
      }
      rating10 = Math.max(0.1, Math.min(10, Math.round(preview5 * 2 * 10) / 10));
    }
    await commitRating10(rating10);
  });
}

function bindPersonalNoteEvents() {
  const root = document.querySelector("#personal-note-block");
  const titleId = Number(root?.dataset?.titleId || 0);
  const tid = progressTitleKey(titleId);
  if (!root || !titleId || !state.session) return;
  const inputEl = root.querySelector("[data-personal-note-input]");
  const saveEl = root.querySelector("[data-personal-note-save]");
  if (!inputEl || !saveEl) return;
  let committed = String(state.personalNoteMap.get(tid) || "").trim();
  let savingInFlight = false;

  const setSaveState = (status) => {
    if (status) state.noteSaveStateByTitle.set(tid, status);
    else state.noteSaveStateByTitle.delete(tid);
    saveEl.className = `personal-note-save ${status}`.trim();
    if (status === "saving") saveEl.textContent = t("noteSaving");
    else if (status === "saved") saveEl.textContent = t("noteSaved");
    else if (status === "error") saveEl.textContent = t("noteSaveError");
    else saveEl.textContent = "";
  };

  const commitNote = async () => {
    const next = String(inputEl.value || "").trim();
    if (next === committed || savingInFlight) return;
    savingInFlight = true;
    setSaveState("saving");
    try {
      state.ignoreRealtimeUntilMs = Date.now() + 2000;
      const { error } = await withTimeout(
        persistPersonalNote({
          supabase,
          session: state.session,
          titleId: tid,
          note: next,
        }),
        12000
      );
      if (error) {
        setSaveState("error");
        return;
      }
      committed = next;
      if (next) state.personalNoteMap.set(tid, next);
      else state.personalNoteMap.delete(tid);
      await refreshTopTiersData(null, { fetch: false });
      renderTopTiers();
      setSaveState("saved");
      window.setTimeout(() => {
        if (state.noteSaveStateByTitle.get(tid) === "saved") setSaveState("");
      }, 1600);
    } catch {
      setSaveState("error");
    } finally {
      savingInFlight = false;
    }
  };

  inputEl.addEventListener("change", commitNote);
  inputEl.addEventListener("blur", commitNote);
  setSaveState(state.noteSaveStateByTitle.get(tid) || "");
}

function hasCardRenderableChanges(before, after) {
  if (!before || !after) return true;
  const normText = (value) => String(value || "").trim();
  const normNum = (value) => {
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  };
  return (
    normText(before.name) !== normText(after.name) ||
    normNum(before.release_year) !== normNum(after.release_year) ||
    normNum(before.vote_average) !== normNum(after.vote_average) ||
    normNum(before.vote_count) !== normNum(after.vote_count) ||
    normText(before.poster_path) !== normText(after.poster_path)
  );
}

function triggerWatchCelebration(titleId) {
  const tid = progressTitleKey(titleId);
  state.justWatchedIds.add(tid);
  const prevTimer = state.watchAnimTimers.get(tid);
  if (prevTimer) window.clearTimeout(prevTimer);
  const timer = window.setTimeout(() => {
    state.justWatchedIds.delete(tid);
    state.watchAnimTimers.delete(tid);
    if (!tryPatchSingleGridCard(titleId)) {
      renderGrid();
    }
    renderModal();
  }, 900);
  state.watchAnimTimers.set(tid, timer);
}

function rebuildTopTiers() {
  const byId = new Map();

  for (const item of Array.isArray(state.topTierCandidates) ? state.topTierCandidates : []) {
    if (!item?.id) continue;
    byId.set(item.id, { ...item });
  }

  // Overlay local mutable state so Top 5 updates immediately after UI edits.
  for (const title of state.titles || []) {
    const prev = byId.get(title.id) || {};
    const pk = progressTitleKey(title.id);
    const localRating = Number(state.personalRatingMap.get(pk));
    const localWatchedAt = state.watchedAtMap.get(pk);
    byId.set(title.id, {
      ...prev,
      ...title,
      watched: Boolean(state.watchedMap.get(pk) || prev.watched),
      watched_at: localWatchedAt || prev.watched_at || "",
      personal_rating: Number.isFinite(localRating) ? localRating : Number(prev.personal_rating),
      personal_note: String(state.personalNoteMap.get(pk) || prev.personal_note || "").trim(),
    });
  }

  const merged = [...byId.values()];
  state.topTiersMovies = rankTopBucket(merged, { isSeries: false }).map((title) => ({
    ...title,
    top_reason: deriveTopReason(title, { lang: state.lang, t }),
  }));
  state.topTiersSeries = rankTopBucket(merged, { isSeries: true }).map((title) => ({
    ...title,
    top_reason: deriveTopReason(title, { lang: state.lang, t }),
  }));
}

async function refreshTopTiersData(ownerIdArg = null, options = {}) {
  const ownerId = ownerIdArg || (state.publicUsername ? state.publicOwnerId : state.session?.user?.id);
  const shouldFetch = options.fetch !== false;
  if (!ownerId) {
    state.topTierCandidates = [];
    rebuildTopTiers();
    return;
  }
  if (shouldFetch) {
    try {
      state.topTierCandidates = await loadTopTierCandidates({ supabase, ownerId });
    } catch {
      state.topTierCandidates = [];
    }
  }
  rebuildTopTiers();
}

async function refreshActivityInteractions(ownerIdArg = null) {
  const ownerId = ownerIdArg || (state.publicUsername ? state.publicOwnerId : state.session?.user?.id);
  const fromRecent = (state.recentActivity || []).map((entry) => entry?.title?.id).filter(Boolean);
  const fromFollowingFeed =
    !state.publicUsername && state.session
      ? (state.followingFeedItems || []).map((entry) => entry?.title?.id).filter(Boolean)
      : [];
  const titleIds = [...new Set([...fromRecent, ...fromFollowingFeed])];
  if (!ownerId || !titleIds.length) {
    state.activityLikes = new Set();
    state.activityCommentsByTitle = new Map();
    state.activityCountsByTitle = new Map();
    return;
  }
  try {
    const payload = await loadActivityInteractions({
      supabase,
      viewerUserId: state.session?.user?.id || null,
      titleIds,
    });
    state.activityLikes = payload.likesByViewer || new Set();
    state.activityCommentsByTitle = payload.commentsByTitle || new Map();
    state.activityCountsByTitle = payload.countsByTitle || new Map();
  } catch {
    state.activityLikes = new Set();
    state.activityCommentsByTitle = new Map();
    state.activityCountsByTitle = new Map();
  }
}

function rebuildRecentActivity() {
  const byId = new Map(state.titles.map((title) => [title.id, title]));
  const items = [...state.watchedAtMap.entries()]
    .map(([titleId, watchedAt]) => ({
      title: byId.get(titleId),
      watchedAt: String(watchedAt || ""),
    }))
    .filter((item) => item.title)
    .sort((a, b) => {
      const da = Date.parse(a.watchedAt) || 0;
      const db = Date.parse(b.watchedAt) || 0;
      return db - da;
    })
    .slice(0, 3);
  state.recentActivity = items;
}

async function submitActivityCommentForTitle(titleId, draftRaw) {
  const draft = String(draftRaw ?? "").trim();
  if (!draft || !state.session || state.publicUsername) return;
  const id = Number(titleId);
  if (!id) return;
  if (state.activityCommentSubmittingIds.has(id)) return;
  state.activityCommentSubmittingIds.add(id);
  render();
  try {
    const { error } = await persistActivityComment({
      supabase,
      session: state.session,
      titleId: id,
      commentText: draft,
    });
    if (error) {
      showToast(t("activitySaveError"), "error");
      return;
    }
    state.activityCommentDraftByTitle.set(id, "");
    state.activityCommentOpenTitleId = null;
    await refreshActivityInteractions();
    showToast(t("commentAdded"), "success");
  } finally {
    state.activityCommentSubmittingIds.delete(id);
    render();
  }
}

function bindActivityEvents() {
  document.querySelectorAll("[data-activity-like]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!state.session || state.publicUsername) return;
      const titleId = Number(button.dataset.activityLike || 0);
      if (!titleId) return;
      const wasLiked = state.activityLikes.has(titleId);
      if (wasLiked) state.activityLikes.delete(titleId);
      else state.activityLikes.add(titleId);
      render();
      const { error } = await persistActivityLike({
        supabase,
        session: state.session,
        titleId,
        liked: wasLiked,
      });
      if (error) {
        if (wasLiked) state.activityLikes.add(titleId);
        else state.activityLikes.delete(titleId);
        showToast(t("activitySaveError"), "error");
      }
      await refreshActivityInteractions();
      render();
    });
  });

  document.querySelectorAll("[data-activity-comment-toggle]").forEach((button) => {
    button.addEventListener("click", () => {
      if (!state.session || state.publicUsername) return;
      const titleId = Number(button.dataset.activityCommentToggle || 0);
      if (!titleId) return;
      state.activityCommentOpenTitleId = state.activityCommentOpenTitleId === titleId ? null : titleId;
      render();
    });
  });

  document.querySelectorAll("[data-activity-comments-open]").forEach((button) => {
    button.addEventListener("click", () => {
      const titleId = Number(button.dataset.activityCommentsOpen || 0);
      if (!titleId) return;
      activityCommentsModalReturnFocusEl = button instanceof HTMLElement ? button : null;
      state.activityCommentsModalTitleId = titleId;
      render();
    });
  });

  document.querySelector("#activity-comments-close-btn")?.addEventListener("click", () => {
    state.activityCommentsModalTitleId = null;
    render();
  });

  document.querySelector("#activity-comments-backdrop")?.addEventListener("click", (event) => {
    if (event.target.id !== "activity-comments-backdrop") return;
    state.activityCommentsModalTitleId = null;
    render();
  });

  document.querySelectorAll("[data-activity-comment-input]").forEach((input) => {
    input.addEventListener("input", () => {
      const titleId = Number(input.dataset.activityCommentInput || input.getAttribute("data-activity-comment-input") || 0);
      if (!titleId) return;
      state.activityCommentDraftByTitle.set(titleId, input.value);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const titleId = Number(input.dataset.activityCommentInput || input.getAttribute("data-activity-comment-input") || 0);
      if (!titleId) return;
      void submitActivityCommentForTitle(titleId, input.value);
    });
  });

  document.querySelectorAll("[data-activity-comment-submit]").forEach((button) => {
    button.addEventListener("click", () => {
      const titleId = Number(button.getAttribute("data-activity-comment-submit") || button.dataset.activityCommentSubmit || 0);
      const composer = button.closest(".activity-comment-composer");
      const field = composer?.querySelector("[data-activity-comment-input]");
      const fromDom = String(field?.value ?? "").trim();
      const fromState = String(state.activityCommentDraftByTitle.get(titleId) ?? "").trim();
      void submitActivityCommentForTitle(titleId, fromDom || fromState);
    });
  });

  document.querySelectorAll("[data-activity-comment-delete]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!state.session || state.publicUsername) return;
      const commentId = Number(button.dataset.activityCommentDelete || 0);
      if (!commentId) return;
      const { error } = await persistDeleteActivityComment({
        supabase,
        session: state.session,
        commentId,
      });
      if (error) {
        showToast(t("activitySaveError"), "error");
        return;
      }
      await refreshActivityInteractions();
      showToast(t("commentDeleted"), "success");
      if (state.activityCommentsModalTitleId && !state.activityCommentsByTitle.get(state.activityCommentsModalTitleId)?.length) {
        state.activityCommentsModalTitleId = null;
      }
      render();
    });
  });
}

async function withTimeout(promise, ms = 12000) {
  let timeoutId;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timeoutId = window.setTimeout(() => reject(new Error("Request timeout")), ms);
      }),
    ]);
  } finally {
    if (timeoutId) window.clearTimeout(timeoutId);
  }
}

const handleUserProgressRealtime = createHandleUserProgressRealtime({
  getState: () => state,
  safeRefreshCatalog,
  render,
  rebuildRecentActivity,
  refreshTopTiersData,
  refreshActivityInteractions,
});

bootstrap();
