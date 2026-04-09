import "./style.css";
import { translate } from "./app/i18n";
import { escapeHtml } from "./app/utils";
import { buildPeopleIndex, titleMatchesPerson } from "./app/peopleFilter.js";
import { mergeCreditsIntoTitles, saveTitleCredits } from "./app/creditsStore.js";
import { authTemplate, appTemplate, detailModalTemplate, paintGrid, topTiersTemplate } from "./app/ui";
import { bindAuthEvents } from "./app/auth";
import { loadOwnProfile, loadPublicProfile, saveProfileSettings, uploadProfileMedia } from "./app/profile";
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
  addActivityComment as persistActivityComment,
  deleteActivityComment as persistDeleteActivityComment,
  migrateLegacyStorageOnce,
  savePersonalNote as persistPersonalNote,
  savePersonalRating as persistPersonalRating,
  toggleActivityLike as persistActivityLike,
  setupRealtime,
  teardownRealtime,
  toggleWatched,
  saveEpisodesWatched,
  saveSeriesProgress,
  sumEpisodesForCompletedSeasons,
} from "./app/catalog";
import { hasConfig, supabase } from "./app/supabase";

const state = {
  session: null,
  profile: null,
  listId: "imdb_top_250_movies",
  filter: "all",
  selectedGenre: "all",
  sort: "rank-asc",
  query: "",
  titles: [],
  watchedMap: new Map(),
  watchedAtMap: new Map(),
  personalRatingMap: new Map(),
  personalNoteMap: new Map(),
  episodesWatchedMap: new Map(),
  completedSeasonsMap: new Map(),
  liveChannel: null,
  selectedTitleId: null,
  latestSync: null,
  lang: localStorage.getItem("lang") || "es",
  publicUsername: new URLSearchParams(window.location.search).get("u"),
  publicOwnerId: null,
  loading: false,
  errorMessage: "",
  toast: null,
  detailLoading: false,
  detailCache: new Map(),
  overviewExpanded: false,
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
  showProfileSettings: localStorage.getItem("profileSettingsHidden") !== "1",
  showTopTiers: localStorage.getItem("topTiersHidden") !== "1",
  pendingGridRefresh: false,
  /** filtros por persona: { id, name, profile_path, role }[] */
  selectedPeople: [],
  /** tras refreshCatalog, rehidratar chips desde sessionStorage para este listId */
  restorePeopleFromSessionAfterCatalog: false,
  /** director/cast precargados al hover (titleId -> { director_name, cast_top, cachedAt }) */
  creditsPrefetchCache: new Map(),
  /** carga masiva de créditos TMDb: null | { active, done, total } */
  creditsBackfill: null,
};

let creditsBackfillAbort = null;

function t(key, vars = {}) {
  return translate(state.lang, key, vars);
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
    saveTitleCredits(titleId, { director_name: row.director_name, cast_top: row.cast_top });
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
            cast_top:
              Array.isArray(state.titles[idx].cast_top) && state.titles[idx].cast_top.length
                ? state.titles[idx].cast_top
                : c.cast_top || [],
          };
          persistTitleCreditsIfAny(title.id, idx);
          state.creditsPrefetchCache.set(title.id, {
            director_name: state.titles[idx].director_name,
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
        render();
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
      return `<img class="people-filter-option-img" src="https://image.tmdb.org/t/p/w185${escapeHtml(p.profile_path)}" alt="" loading="lazy" />`;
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
      if (dropdown.hidden) return;
      const combo = e.target.closest(".people-filter-combo");
      if (!combo) closeDropdown();
    },
    { signal }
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
  state.lang = lang;
  localStorage.setItem("lang", lang);
}

async function bootstrap() {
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

  const { data } = await supabase.auth.getSession();
  state.session = data.session;

  if (state.session && !state.publicUsername) {
    state.profile = await loadOwnProfile({ supabase, session: state.session, lang: state.lang, setLang });
    state.restorePeopleFromSessionAfterCatalog = true;
    await safeRefreshCatalog();
    state.liveChannel = setupRealtime({
      supabase,
      userId: state.session.user.id,
      onChange: async () => {
        if (state.loading) return;
        if (Date.now() < state.ignoreRealtimeUntilMs) return;
        await safeRefreshCatalog();
        render();
      },
    });
  } else if (state.publicUsername) {
    const publicProfile = await loadPublicProfile({ supabase, username: state.publicUsername });
    if (publicProfile) {
      state.publicOwnerId = publicProfile.id;
      state.profile = publicProfile;
      setLang(publicProfile.preferred_language || state.lang);
      state.restorePeopleFromSessionAfterCatalog = true;
      await safeRefreshCatalog();
    } else {
      state.publicUsername = null;
    }
  }

  render();

  supabase.auth.onAuthStateChange(async (_, session) => {
    state.session = session;
    teardownRealtime({ supabase, channel: state.liveChannel });
    state.liveChannel = null;
    state.selectedTitleId = null;

    if (state.publicUsername) return;

    if (session) {
      state.profile = await loadOwnProfile({ supabase, session, lang: state.lang, setLang });
      state.restorePeopleFromSessionAfterCatalog = true;
      await safeRefreshCatalog();
      state.liveChannel = setupRealtime({
        supabase,
        userId: session.user.id,
        onChange: async () => {
          if (state.loading) return;
          if (Date.now() < state.ignoreRealtimeUntilMs) return;
          await safeRefreshCatalog();
          render();
        },
      });
    } else {
      abortCreditsBackfill();
      state.profile = null;
      state.titles = [];
      state.watchedMap = new Map();
      state.episodesWatchedMap = new Map();
      state.completedSeasonsMap = new Map();
    }
    render();
  });
}

function render() {
  const app = document.querySelector("#app");
  if (!state.session && !state.publicUsername) {
    app.innerHTML = authTemplate({ state, t });
    bindAuthEvents({ formSelector: "#auth-form", messageSelector: "#auth-msg", t, supabase });
    bindLangEvents();
    return;
  }

  app.innerHTML = appTemplate({ state, t });
  bindLangEvents();
  bindSharedEvents();
  bindPeopleFilterEvents();
  bindActivityEvents();
  if (!state.publicUsername) bindProfileEvents();
  renderTopTiers();
  renderGrid();
  renderModal();
  renderToast();
}

function bindLangEvents() {
  document.querySelectorAll("[data-lang-select]").forEach((select) => {
    select.addEventListener("change", async (event) => {
      setLang(event.target.value);
      if (state.session && state.profile) {
        await supabase.from("profiles").update({ preferred_language: state.lang }).eq("id", state.session.user.id);
      }
      if (state.selectedTitleId) {
        await ensureDetailMetadata(state.selectedTitleId, { force: true });
      }
      render();
    });
  });
}

function bindSharedEvents() {
  document.querySelectorAll("[data-list]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (state.loading) return;
      const nextListId = btn.dataset.list;
      if (nextListId === state.listId) return;
      const previousList = state.listId;
      abortCreditsBackfill();
      state.errorMessage = "";
      state.selectedTitleId = null;
      state.listId = nextListId;
      state.restorePeopleFromSessionAfterCatalog = true;
      state.loading = true;
      render();

      const ok = await safeRefreshCatalog();
      if (!ok) {
        state.listId = previousList;
        state.restorePeopleFromSessionAfterCatalog = true;
        await safeRefreshCatalog();
      } else {
        showToast(nextListId === "imdb_top_100_series" ? t("listSeries") : t("listMovies"), "info");
      }
      render();
    });
  });
  document.querySelectorAll("[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filter = btn.dataset.filter;
      syncActiveChips("[data-filter]", state.filter, "filter");
      renderGrid();
    });
  });
  document.querySelector("#search-input")?.addEventListener("input", (event) => {
    state.query = event.target.value.trim().toLowerCase();
    renderGrid();
  });
  document.querySelector("#sort-select")?.addEventListener("change", (event) => {
    state.sort = event.target.value;
    renderGrid();
  });
  document.querySelector("#genre-select")?.addEventListener("change", (event) => {
    state.selectedGenre = event.target.value || "all";
    renderGrid();
  });
  document.querySelector("#toggle-top-tiers-btn")?.addEventListener("click", () => {
    state.showTopTiers = !state.showTopTiers;
    localStorage.setItem("topTiersHidden", state.showTopTiers ? "0" : "1");
    render();
  });
  document.querySelector("#toggle-profile-settings-btn")?.addEventListener("click", () => {
    state.showProfileSettings = !state.showProfileSettings;
    localStorage.setItem("profileSettingsHidden", state.showProfileSettings ? "0" : "1");
    render();
  });
  document.querySelector("#logout-btn")?.addEventListener("click", async () => {
    await supabase.auth.signOut();
  });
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
        if (shareBtn) {
          const link = shareBtn.dataset.link;
          shareBtn.disabled = !link;
        }
      }
    }
  });

  document.querySelector("#share-profile-btn")?.addEventListener("click", async (event) => {
    const link = event.currentTarget.dataset.link;
    if (!link) return;
    await navigator.clipboard.writeText(link);
    const msg = document.querySelector("#profile-msg");
    if (msg) msg.textContent = link;
    showToast(t("profileLinkCopied"), "success");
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
  document.querySelector("#toggle-modal-watch")?.addEventListener("click", async (event) => {
    await applyToggle(Number(event.currentTarget.dataset.titleId));
    renderModal();
  });
  document.querySelector("#toggle-overview-btn")?.addEventListener("click", () => {
    state.overviewExpanded = !state.overviewExpanded;
    renderModal();
  });
  bindSeriesModalEvents();
  bindPersonalRatingEvents();
  bindPersonalNoteEvents();
}

let seriesEpisodesSaveTimer = null;
let seriesModalUiAbort = null;
function bindSeriesModalEvents() {
  seriesModalUiAbort?.abort();
  seriesModalUiAbort = new AbortController();
  const { signal } = seriesModalUiAbort;

  const seasonsBtn = document.querySelector("#series-seasons-btn");
  const seasonsMenu = document.querySelector("#series-seasons-menu");
  if (seasonsBtn && seasonsMenu) {
    const closeMenu = () => {
      seasonsMenu.hidden = true;
      seasonsBtn.setAttribute("aria-expanded", "false");
    };
    const toggleMenu = () => {
      const open = seasonsMenu.hidden;
      seasonsMenu.hidden = !open;
      seasonsBtn.setAttribute("aria-expanded", open ? "true" : "false");
    };
    seasonsBtn.addEventListener(
      "click",
      (e) => {
        e.stopPropagation();
        toggleMenu();
      },
      { signal }
    );
    document.addEventListener(
      "click",
      (e) => {
        if (e.target.closest?.("#series-seasons-btn")) return;
        if (!seasonsMenu.hidden && !e.target.closest?.(".series-seasons-wrap")) closeMenu();
      },
      { signal }
    );
  }

  const completedRoot = document.querySelector("[data-completed-seasons-root]");
  if (completedRoot && !state.publicUsername && state.session) {
    completedRoot.addEventListener(
      "change",
      async (e) => {
        const el = e.target;
        if (!(el instanceof HTMLInputElement) || !el.matches("[data-season-complete]")) return;
        const titleId = Number(el.dataset.titleId);
        const title = state.titles.find((x) => x.id === titleId);
        if (!title) return;

        state.ignoreRealtimeUntilMs = Date.now() + 2000;

        const boxes = completedRoot.querySelectorAll("[data-season-complete]");
        const numbers = [...boxes].filter((b) => b.checked).map((b) => Number(b.dataset.seasonNumber));
        const totalEp = Number.isFinite(Number(title.episodes_count)) ? Math.floor(Number(title.episodes_count)) : 0;
        let sum = sumEpisodesForCompletedSeasons(title, numbers);
        if (totalEp > 0) sum = Math.min(totalEp, sum);

        const input = document.querySelector("#series-episodes-input");
        const fill = document.querySelector("#series-progress-fill");
        if (input) input.value = String(sum);
        if (fill && totalEp > 0) fill.style.width = `${(sum / totalEp) * 100}%`;

        const { error } = await saveSeriesProgress({
          supabase,
          session: state.session,
          titleId,
          episodesWatched: sum,
          completedSeasons: numbers.length ? numbers : null,
        });
        if (error) {
          showToast(t("episodeProgressSaveError"), "error");
          return;
        }
        state.episodesWatchedMap.set(titleId, sum);
        if (numbers.length) state.completedSeasonsMap.set(titleId, numbers);
        else state.completedSeasonsMap.delete(titleId);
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
          const { error } = await saveEpisodesWatched({
            supabase,
            session: state.session,
            titleId,
            episodesWatched: v,
          });
          if (error) {
            showToast(t("episodeProgressSaveError"), "error");
            return;
          }
          state.episodesWatchedMap.set(titleId, v);
          state.completedSeasonsMap.delete(titleId);
          document.querySelectorAll(`[data-season-complete][data-title-id="${titleId}"]`).forEach((cb) => {
            if (cb instanceof HTMLInputElement) cb.checked = false;
          });
        }, 450);
      },
      { signal }
    );
  }
}

const CREDITS_PREFETCH_TTL_MS = 5 * 60 * 1000;
const CREDITS_PREFETCH_HOVER_MS = 100;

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
      cast_top: c.cast_top,
      cachedAt: Date.now(),
    });
    const idx = state.titles.findIndex((x) => x.id === titleId);
    if (idx < 0) return;
    state.titles[idx] = {
      ...state.titles[idx],
      director_name: state.titles[idx].director_name || c.director_name,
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
  return { director_name: pref.director_name, cast_top: pref.cast_top };
}

function bindGridEvents() {
  document.querySelectorAll(".card-open").forEach((button) => {
    let hoverTimer = null;
    button.addEventListener("pointerenter", () => {
      const titleId = Number(button.dataset.titleId);
      if (hoverTimer) window.clearTimeout(hoverTimer);
      hoverTimer = window.setTimeout(() => {
        hoverTimer = null;
        scheduleCreditsPrefetch(titleId);
      }, CREDITS_PREFETCH_HOVER_MS);
    });
    button.addEventListener("pointerleave", () => {
      if (hoverTimer) {
        window.clearTimeout(hoverTimer);
        hoverTimer = null;
      }
    });
    button.addEventListener("click", async () => {
      state.selectedTitleId = Number(button.dataset.titleId);
      state.overviewExpanded = false;
      state.detailLoading = false;
      renderModal();
      await ensureDetailMetadata(state.selectedTitleId);
    });
  });
  document.querySelectorAll(".watch-toggle").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.stopPropagation();
      await applyToggle(Number(button.dataset.titleId));
    });
  });
}

function renderGrid() {
  const grid = document.querySelector("#grid");
  if (!grid) return;
  state.availableGenres = getAvailableGenres(state.titles);
  if (state.selectedGenre !== "all" && !state.availableGenres.includes(state.selectedGenre)) {
    state.selectedGenre = "all";
  }

  const visible = getVisibleItems({
    titles: state.titles,
    watchedMap: state.watchedMap,
    filter: state.filter,
    query: state.query,
    selectedGenre: state.selectedGenre,
    sort: state.sort,
    selectedPeopleIds: (state.selectedPeople || []).map((p) => p.id),
  });
  const watchedCount = state.titles.filter((m) => state.watchedMap.get(m.id)).length;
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
    progressFill.title = `${watchedCount}/${totalCount}`;
  }

  grid.innerHTML = paintGrid({ state, t, visible });
  bindGridEvents();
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
  });
}

function renderModal() {
  const modalRoot = document.querySelector("#detail-modal-root");
  if (!modalRoot) return;
  modalRoot.innerHTML = detailModalTemplate({ state, t });
  document.body.classList.toggle("modal-open", Boolean(state.selectedTitleId));
  bindModalEvents();
}

async function refreshCatalog() {
  const ownerId = state.publicUsername ? state.publicOwnerId : state.session?.user?.id;
  if (!ownerId) {
    state.loading = false;
    state.restorePeopleFromSessionAfterCatalog = false;
    return;
  }
  state.loading = true;

  const result = await loadCatalogAndProgress({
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
  });

  state.titles = mergeCreditsIntoTitles(result.titles);
  state.watchedMap = result.watchedMap;
  state.watchedAtMap = result.watchedAtMap || new Map();
  state.personalRatingMap = result.personalRatingMap || new Map();
  state.personalNoteMap = result.personalNoteMap || new Map();
  state.episodesWatchedMap = result.episodesWatchedMap || new Map();
  state.completedSeasonsMap = result.completedSeasonsMap || new Map();
  await refreshTopTiersData(ownerId);
  rebuildRecentActivity();
  await refreshActivityInteractions(ownerId);
  state.latestSync = await loadLatestSync({ supabase, listId: state.listId });
  state.loading = false;
  state.errorMessage = "";
  if (!state.titles.length && !state.query && state.filter === "all") {
    state.errorMessage = t("listEmptyData");
  }
  applySelectedPeopleAfterCatalogLoad();
  startCreditsBackfillIfNeeded();
}

async function safeRefreshCatalog() {
  try {
    await refreshCatalog();
    return true;
  } catch (error) {
    state.loading = false;
    state.restorePeopleFromSessionAfterCatalog = false;
    state.errorMessage = `${t("listLoadError")} ${String(error?.message || "").trim()}`.trim();
    showToast(t("listLoadError"), "error");
    return false;
  }
}

async function ensureDetailMetadata(titleId, { force = false } = {}) {
  const idx = state.titles.findIndex((x) => x.id === titleId);
  if (idx < 0) return;
  let title = state.titles[idx];
  const cacheKey = `${titleId}:${state.lang}`;

  if (title.title_type === "series" && title.tmdb_id) {
    const needsSeasons = !Array.isArray(title.seasons) || title.seasons.length === 0;
    if (needsSeasons) {
      const tvExtra = await fetchTmdbTvDetailClient({ tmdbId: title.tmdb_id });
      if (tvExtra) {
        state.titles[idx] = {
          ...state.titles[idx],
          seasons: tvExtra.seasons?.length ? tvExtra.seasons : state.titles[idx].seasons || [],
          seasons_count: tvExtra.seasons_count ?? state.titles[idx].seasons_count,
          episodes_count: tvExtra.episodes_count ?? state.titles[idx].episodes_count,
          series_status: tvExtra.series_status ?? state.titles[idx].series_status,
        };
        title = state.titles[idx];
        const prevCache = state.detailCache.get(cacheKey) || {};
        state.detailCache.set(cacheKey, {
          ...prevCache,
          seasons: title.seasons,
          seasons_count: title.seasons_count,
          episodes_count: title.episodes_count,
          series_status: title.series_status,
        });
        renderModal();
      }
    }
  }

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
  const alreadyRich = Boolean(
    hasLocalizedOverview &&
    (Array.isArray(title.genres) && title.genres.length) &&
    title.runtime_minutes &&
    title.vote_average &&
    hasProvidersSnapshot &&
    (
      title.title_type !== "series" ||
      (
        Number.isFinite(Number(title.seasons_count)) &&
        Number.isFinite(Number(title.episodes_count)) &&
        String(title.series_status || "").trim()
      )
    ) &&
    hasMeaningfulCredits
  );
  if (alreadyRich && !force) {
    state.detailLoading = false;
    return;
  }

  if (force) state.detailCache.delete(cacheKey);
  if (!force && state.detailCache.has(cacheKey)) {
    const cached = state.detailCache.get(cacheKey);
    const cachedHasProviders = Boolean(
      cached?.watch_providers_ar &&
      typeof cached.watch_providers_ar === "object" &&
      String(cached.watch_providers_ar.country || "").toUpperCase() === "AR" &&
      (
        (Array.isArray(cached.watch_providers_ar.providers) && cached.watch_providers_ar.providers.length > 0) ||
        (Array.isArray(cached.watch_providers_ar.flatrate) && cached.watch_providers_ar.flatrate.length > 0) ||
        (Array.isArray(cached.watch_providers_ar.rent_buy) && cached.watch_providers_ar.rent_buy.length > 0)
      )
    );
    if (cachedHasProviders) {
      const cachedCreditsOk =
        !title.tmdb_id ||
        Boolean(cached?.director_name) ||
        (Array.isArray(cached?.cast_top) && cached.cast_top.length > 0);
      if (cachedCreditsOk) {
        state.titles[idx] = { ...title, ...cached };
        persistTitleCreditsIfAny(titleId, idx);
        renderModal();
        return;
      }
    }
    // Drop stale cache entries that were saved before providers support.
    state.detailCache.delete(cacheKey);
  }

  const snap = state.titles[idx];
  const prefCredits = takePrefetchedCredits(titleId);
  const creditsPromise = prefCredits
    ? Promise.resolve(prefCredits)
    : fetchTmdbCreditsClient({ tmdbId: snap.tmdb_id, titleType: snap.title_type }).then((c) => {
        if (c && (c.director_name || (c.cast_top && c.cast_top.length))) {
          state.creditsPrefetchCache.set(titleId, {
            director_name: c.director_name,
            cast_top: c.cast_top,
            cachedAt: Date.now(),
          });
        }
        return c;
      });

  let shouldRefreshGrid = false;
  const before = state.titles[idx];
  const [detailsSettled, creditsSettled] = await Promise.allSettled([
    fetchTitleDetails({ title: snap, lang: state.lang }),
    creditsPromise,
  ]);

  if (detailsSettled.status === "fulfilled") {
    const details = detailsSettled.value;
    const mergedDetails = {
      ...details.title,
      metadata_source: details.source,
      overview_lang: details.title?.overview_lang || "en",
    };
    state.detailCache.set(cacheKey, mergedDetails);
    state.titles[idx] = { ...state.titles[idx], ...mergedDetails };
    shouldRefreshGrid = hasCardRenderableChanges(before, state.titles[idx]);
  } else {
    showToast(t("detailsLoadError"), "error");
  }

  const creditsClient = creditsSettled.status === "fulfilled" ? creditsSettled.value : null;
  if (creditsClient && (creditsClient.director_name || (creditsClient.cast_top && creditsClient.cast_top.length))) {
    state.titles[idx] = {
      ...state.titles[idx],
      director_name: creditsClient.director_name,
      cast_top: creditsClient.cast_top,
    };
    const prev = state.detailCache.get(cacheKey) || {};
    state.detailCache.set(cacheKey, { ...prev, director_name: creditsClient.director_name, cast_top: creditsClient.cast_top });
  }

  persistTitleCreditsIfAny(titleId, idx);

  state.detailLoading = false;
  if (shouldRefreshGrid) {
    if (state.selectedTitleId) state.pendingGridRefresh = true;
    else renderGrid();
  }
  renderModal();
}

async function applyToggle(titleId) {
  if (state.publicUsername || !state.session) return;
  // Ignore immediate realtime echo from our own write to avoid full app rerender flicker.
  state.ignoreRealtimeUntilMs = Date.now() + 1500;
  const wasWatched = Boolean(state.watchedMap.get(titleId));
  const { error } = await toggleWatched({
    supabase,
    session: state.session,
    watchedMap: state.watchedMap,
    personalRatingMap: state.personalRatingMap,
    titleId,
  });
  if (error) {
    showToast(t("watchUpdateError"), "error");
    await refreshCatalog();
  } else {
    const nowWatched = Boolean(state.watchedMap.get(titleId));
    if (!nowWatched) {
      state.watchedAtMap.delete(titleId);
      state.personalNoteMap.delete(titleId);
      state.noteSaveStateByTitle.delete(titleId);
      state.episodesWatchedMap.delete(titleId);
      state.completedSeasonsMap.delete(titleId);
    } else {
      state.watchedAtMap.set(titleId, new Date().toISOString());
    }
    if (!wasWatched && nowWatched) {
      triggerWatchCelebration(titleId);
    }
  }
  await refreshTopTiersData();
  rebuildRecentActivity();
  await refreshActivityInteractions();
  renderTopTiers();
  renderGrid();
}

function showToast(message, type = "info") {
  state.toast = { message, type };
  renderToast();
  window.clearTimeout(showToast._timer);
  showToast._timer = window.setTimeout(() => {
    state.toast = null;
    renderToast();
  }, 2200);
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
  if (!root || !titleId || !state.session) return;
  const starButtons = root.querySelectorAll("[data-rating-star]");
  if (!starButtons.length) return;
  const scoreEl = root.querySelector("[data-personal-score]");
  const saveEl = root.querySelector("[data-personal-save]");
  const inputEl = root.querySelector("[data-personal-input]");
  let committed10 = Number(state.personalRatingMap.get(titleId));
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
    if (status) state.ratingSaveStateByTitle.set(titleId, status);
    else state.ratingSaveStateByTitle.delete(titleId);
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
    const value = Number(String(raw || "").replace(",", "."));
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
          titleId,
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
      state.personalRatingMap.set(titleId, committed10);
      await refreshTopTiersData();
      renderTopTiers();
      paint(preview5);
      updateInput(committed10);
      setSaveState("saved");
      window.setTimeout(() => {
        if (state.ratingSaveStateByTitle.get(titleId) === "saved") {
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
  setSaveState(state.ratingSaveStateByTitle.get(titleId) || "");

  starButtons.forEach((star) => {
    star.addEventListener("mousemove", (event) => {
      const next = computeFromPointer(event, star);
      if (!Number.isFinite(next) || next === preview5) return;
      preview5 = next;
      paint(preview5);
    });
    star.addEventListener("click", async (event) => {
      const clicked5 = computeFromPointer(event, star);
      if (!Number.isFinite(clicked5)) return;
      preview5 = clicked5;
      paint(preview5);
      const rating10 = Math.max(0.1, Math.min(10, Math.round(clicked5 * 2 * 10) / 10));
      await commitRating10(rating10);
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

  inputEl?.addEventListener("change", async () => {
    const parsed = normalizeManualInput(inputEl.value);
    if (!Number.isFinite(parsed)) {
      updateInput(committed10);
      preview5 = committed5;
      paint(preview5);
      return;
    }
    await commitRating10(parsed);
  });

  inputEl?.addEventListener("blur", async () => {
    const parsed = normalizeManualInput(inputEl.value);
    if (!Number.isFinite(parsed)) {
      updateInput(committed10);
      preview5 = committed5;
      paint(preview5);
      return;
    }
    if (parsed !== committed10) {
      await commitRating10(parsed);
    } else {
      updateInput(committed10);
    }
  });
}

function bindPersonalNoteEvents() {
  const root = document.querySelector("#personal-note-block");
  const titleId = Number(root?.dataset?.titleId || 0);
  if (!root || !titleId || !state.session) return;
  const inputEl = root.querySelector("[data-personal-note-input]");
  const saveEl = root.querySelector("[data-personal-note-save]");
  if (!inputEl || !saveEl) return;
  let committed = String(state.personalNoteMap.get(titleId) || "").trim();
  let savingInFlight = false;

  const setSaveState = (status) => {
    if (status) state.noteSaveStateByTitle.set(titleId, status);
    else state.noteSaveStateByTitle.delete(titleId);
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
          titleId,
          note: next,
        }),
        12000
      );
      if (error) {
        setSaveState("error");
        return;
      }
      committed = next;
      if (next) state.personalNoteMap.set(titleId, next);
      else state.personalNoteMap.delete(titleId);
      await refreshTopTiersData();
      renderTopTiers();
      setSaveState("saved");
      window.setTimeout(() => {
        if (state.noteSaveStateByTitle.get(titleId) === "saved") setSaveState("");
      }, 1600);
    } catch {
      setSaveState("error");
    } finally {
      savingInFlight = false;
    }
  };

  inputEl.addEventListener("change", commitNote);
  inputEl.addEventListener("blur", commitNote);
  setSaveState(state.noteSaveStateByTitle.get(titleId) || "");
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
  state.justWatchedIds.add(titleId);
  const prevTimer = state.watchAnimTimers.get(titleId);
  if (prevTimer) window.clearTimeout(prevTimer);
  const timer = window.setTimeout(() => {
    state.justWatchedIds.delete(titleId);
    state.watchAnimTimers.delete(titleId);
    renderGrid();
    renderModal();
  }, 900);
  state.watchAnimTimers.set(titleId, timer);
}

function rebuildTopTiers() {
  const base = Array.isArray(state.topTierCandidates) && state.topTierCandidates.length
    ? state.topTierCandidates
    : state.titles
        .filter((title) => state.watchedMap.get(title.id))
        .map((title) => ({
          ...title,
          personal_rating: Number(state.personalRatingMap.get(title.id)),
          personal_note: String(state.personalNoteMap.get(title.id) || "").trim(),
        }));

  const ranked = base
    .filter((title) => Number.isFinite(title.personal_rating) && title.personal_rating >= 0.1)
    .sort((a, b) => {
      const byPersonal = (b.personal_rating || 0) - (a.personal_rating || 0);
      if (byPersonal !== 0) return byPersonal;
      const byGlobal = (b.vote_average || 0) - (a.vote_average || 0);
      if (byGlobal !== 0) return byGlobal;
      return (a.rank || 9999) - (b.rank || 9999);
    })
    .slice(0, 5)
    .map((title) => ({
      ...title,
      top_reason: deriveTopReason(title),
    }));
  state.topTiersMovies = ranked.filter((title) => title.title_type !== "series").slice(0, 5);
  state.topTiersSeries = ranked.filter((title) => title.title_type === "series").slice(0, 5);
}

async function refreshTopTiersData(ownerIdArg = null) {
  const ownerId = ownerIdArg || (state.publicUsername ? state.publicOwnerId : state.session?.user?.id);
  if (!ownerId) {
    state.topTierCandidates = [];
    rebuildTopTiers();
    return;
  }
  try {
    state.topTierCandidates = await loadTopTierCandidates({ supabase, ownerId });
  } catch {
    state.topTierCandidates = [];
  }
  rebuildTopTiers();
}

async function refreshActivityInteractions(ownerIdArg = null) {
  const ownerId = ownerIdArg || (state.publicUsername ? state.publicOwnerId : state.session?.user?.id);
  const titleIds = (state.recentActivity || []).map((entry) => entry?.title?.id).filter(Boolean);
  if (!ownerId || !titleIds.length) {
    state.activityLikes = new Set();
    state.activityCommentsByTitle = new Map();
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
      const titleId = Number(input.dataset.activityCommentInput || 0);
      if (!titleId) return;
      state.activityCommentDraftByTitle.set(titleId, input.value);
    });
  });

  document.querySelectorAll("[data-activity-comment-submit]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!state.session || state.publicUsername) return;
      const titleId = Number(button.dataset.activityCommentSubmit || 0);
      if (!titleId) return;
      const draft = String(state.activityCommentDraftByTitle.get(titleId) || "").trim();
      if (!draft) return;
      const { error } = await persistActivityComment({
        supabase,
        session: state.session,
        titleId,
        commentText: draft,
      });
      if (error) {
        showToast(t("activitySaveError"), "error");
        return;
      }
      state.activityCommentDraftByTitle.set(titleId, "");
      state.activityCommentOpenTitleId = null;
      await refreshActivityInteractions();
      showToast(t("commentAdded"), "success");
      render();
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

function deriveTopReason(title) {
  const personalNote = String(title.personal_note || "").trim();
  if (personalNote) return truncateText(personalNote, 170);
  const overview = resolveOverviewByLang(title, state.lang);
  if (overview) {
    const firstSentence = overview.split(/(?<=[.!?])\s+/).find((part) => String(part || "").trim());
    if (firstSentence) {
      return truncateText(firstSentence, 170);
    }
    return truncateText(overview, 170);
  }
  const genres = Array.isArray(title.genres) ? title.genres.slice(0, 2).join(", ") : "";
  if (genres) return `${genres}.`;
  return t("topTierFallbackReason");
}

function resolveOverviewByLang(title, lang) {
  const i18n = title?.overview_i18n;
  if (i18n && typeof i18n === "object") {
    const preferred = lang?.startsWith("es") ? "es" : "en";
    const byPreferred = String(i18n[preferred] || "").trim();
    if (byPreferred) return byPreferred;
    const byEnglish = String(i18n.en || "").trim();
    if (byEnglish) return byEnglish;
  }
  return String(title?.overview || "").trim();
}

function truncateText(text, maxLen) {
  const value = String(text || "").trim();
  if (!value) return "";
  if (value.length <= maxLen) return value;
  return `${value.slice(0, maxLen).trim()}...`;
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

bootstrap();
