import "./style.css";
import { translate } from "./app/i18n";
import { authTemplate, appTemplate, paintGrid } from "./app/ui";
import { bindAuthEvents } from "./app/auth";
import { loadOwnProfile, loadPublicProfile, saveProfileSettings } from "./app/profile";
import {
  getVisibleItems,
  loadCatalogAndProgress,
  loadLatestSync,
  markVisible,
  migrateLegacyStorageOnce,
  setupRealtime,
  teardownRealtime,
  toggleWatched,
} from "./app/catalog";
import { hasConfig, supabase } from "./app/supabase";

const state = {
  session: null,
  profile: null,
  listId: "imdb_top_250_movies",
  filter: "all",
  sort: "rank-asc",
  query: "",
  titles: [],
  watchedMap: new Map(),
  liveChannel: null,
  selectedTitleId: null,
  latestSync: null,
  lang: localStorage.getItem("lang") || "es",
  publicUsername: new URLSearchParams(window.location.search).get("u"),
  publicOwnerId: null,
  loading: false,
};

function t(key, vars = {}) {
  return translate(state.lang, key, vars);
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
    await refreshCatalog();
    state.liveChannel = setupRealtime({
      supabase,
      userId: state.session.user.id,
      onChange: async () => {
        await refreshCatalog();
        render();
      },
    });
  } else if (state.publicUsername) {
    const publicProfile = await loadPublicProfile({ supabase, username: state.publicUsername });
    if (publicProfile) {
      state.publicOwnerId = publicProfile.id;
      state.profile = publicProfile;
      setLang(publicProfile.preferred_language || state.lang);
      await refreshCatalog();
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
      await refreshCatalog();
      state.liveChannel = setupRealtime({
        supabase,
        userId: session.user.id,
        onChange: async () => {
          await refreshCatalog();
          render();
        },
      });
    } else {
      state.profile = null;
      state.titles = [];
      state.watchedMap = new Map();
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
  bindModalEvents();
  if (!state.publicUsername) bindProfileEvents();
  renderGrid();
}

function bindLangEvents() {
  document.querySelectorAll("[data-lang-select]").forEach((select) => {
    select.addEventListener("change", async (event) => {
      setLang(event.target.value);
      if (state.session && state.profile) {
        await supabase.from("profiles").update({ preferred_language: state.lang }).eq("id", state.session.user.id);
      }
      render();
    });
  });
}

function bindSharedEvents() {
  document.querySelectorAll("[data-list]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.listId = btn.dataset.list;
      await refreshCatalog();
      render();
    });
  });
  document.querySelectorAll("[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filter = btn.dataset.filter;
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
  document.querySelector("#logout-btn")?.addEventListener("click", async () => {
    await supabase.auth.signOut();
  });
  document.querySelector("#mark-visible")?.addEventListener("click", async () => {
    await applyVisible(true);
  });
  document.querySelector("#unmark-visible")?.addEventListener("click", async () => {
    await applyVisible(false);
  });
}

function bindProfileEvents() {
  document.querySelector("#save-profile-btn")?.addEventListener("click", async () => {
    const result = await saveProfileSettings({
      supabase,
      session: state.session,
      usernameInput: document.querySelector("#username-input")?.value || "",
      isPublic: document.querySelector("#public-toggle")?.checked,
      lang: state.lang,
    });
    const msg = document.querySelector("#profile-msg");
    if (result.error) msg.textContent = result.error;
    else {
      state.profile = { ...state.profile, ...result.data };
      msg.textContent = t("profileSaved");
      render();
    }
  });

  document.querySelector("#share-profile-btn")?.addEventListener("click", async (event) => {
    const link = event.currentTarget.dataset.link;
    if (!link) return;
    await navigator.clipboard.writeText(link);
    const msg = document.querySelector("#profile-msg");
    if (msg) msg.textContent = link;
  });
}

function bindModalEvents() {
  document.querySelectorAll(".card-open").forEach((button) => {
    button.addEventListener("click", () => {
      state.selectedTitleId = Number(button.dataset.titleId);
      render();
    });
  });
  document.querySelectorAll(".watch-toggle").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.stopPropagation();
      await applyToggle(Number(button.dataset.titleId));
    });
  });
  document.querySelector("#close-modal-btn")?.addEventListener("click", () => {
    state.selectedTitleId = null;
    render();
  });
  document.querySelector("#detail-modal-backdrop")?.addEventListener("click", (event) => {
    if (event.target.id === "detail-modal-backdrop") {
      state.selectedTitleId = null;
      render();
    }
  });
  document.querySelector("#toggle-modal-watch")?.addEventListener("click", async (event) => {
    await applyToggle(Number(event.currentTarget.dataset.titleId));
    render();
  });
}

function renderGrid() {
  const grid = document.querySelector("#grid");
  if (!grid) return;

  const visible = getVisibleItems({
    titles: state.titles,
    watchedMap: state.watchedMap,
    filter: state.filter,
    query: state.query,
    sort: state.sort,
  });
  const watchedCount = state.titles.filter((m) => state.watchedMap.get(m.id)).length;
  const statsLine = document.querySelector("#stats-line");
  if (statsLine) {
    statsLine.textContent = t("stats", { watched: watchedCount, total: state.titles.length, visible: visible.length });
  }

  grid.innerHTML = paintGrid({ state, t, visible });
  bindModalEvents();
}

async function refreshCatalog() {
  const ownerId = state.publicUsername ? state.publicOwnerId : state.session?.user?.id;
  if (!ownerId) return;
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

  state.titles = result.titles;
  state.watchedMap = result.watchedMap;
  state.latestSync = await loadLatestSync({ supabase, listId: state.listId });
  state.loading = false;
}

async function applyToggle(titleId) {
  if (state.publicUsername || !state.session) return;
  const { error } = await toggleWatched({
    supabase,
    session: state.session,
    watchedMap: state.watchedMap,
    titleId,
  });
  if (error) await refreshCatalog();
  renderGrid();
}

async function applyVisible(value) {
  if (state.publicUsername || !state.session) return;
  const ids = getVisibleItems({
    titles: state.titles,
    watchedMap: state.watchedMap,
    filter: state.filter,
    query: state.query,
    sort: state.sort,
  }).map((x) => x.id);
  if (!ids.length) return;
  await markVisible({
    supabase,
    session: state.session,
    ids,
    watchedMap: state.watchedMap,
    value,
  });
  renderGrid();
}

bootstrap();
