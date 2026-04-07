import { createClient } from "@supabase/supabase-js";
import "./style.css";

const runtimeEnv = window.__APP_ENV__ || {};
const SUPABASE_URL = runtimeEnv.VITE_SUPABASE_URL || import.meta.env.VITE_SUPABASE_URL || "";
const SUPABASE_ANON_KEY = runtimeEnv.VITE_SUPABASE_ANON_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY || "";
const hasConfig = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
const supabase = hasConfig ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
const CACHE_TTL_MS = 2 * 60 * 1000;

const state = {
  session: null,
  listId: "imdb_top_250_movies",
  filter: "all",
  sort: "rank-asc",
  query: "",
  titles: [],
  watchedMap: new Map(),
  liveChannel: null,
  mounted: false,
};

async function bootstrap() {
  if (!hasConfig) {
    document.querySelector("#app").innerHTML = `
      <main class="screen center">
        <div class="card">
          <h1>Falta configuracion</h1>
          <p>Define <code>VITE_SUPABASE_URL</code> y <code>VITE_SUPABASE_ANON_KEY</code> en tu entorno.</p>
        </div>
      </main>
    `;
    return;
  }

  const { data } = await supabase.auth.getSession();
  state.session = data.session;
  render();

  supabase.auth.onAuthStateChange(async (_, session) => {
    state.session = session;
    teardownRealtime();
    state.titles = [];
    state.watchedMap.clear();
    render();
    if (session) {
      await loadCatalogAndProgress();
      setupRealtime();
      render();
    }
  });

  if (state.session) {
    await loadCatalogAndProgress();
    setupRealtime();
    render();
  }
}

function render() {
  const app = document.querySelector("#app");
  app.innerHTML = state.session ? appTemplate() : authTemplate();
  bindCommonEvents();
  if (state.session) {
    bindAppEvents();
    paintGrid();
  } else {
    bindAuthEvents();
  }
}

function authTemplate() {
  return `
    <main class="screen center">
      <section class="card auth-card">
        <h1>IMDb Tracker Social</h1>
        <p>Comparti tu progreso del Top 250 de peliculas y Top 100 de series.</p>
        <form id="auth-form" class="form">
          <label>Email
            <input required type="email" name="email" placeholder="tu@email.com" />
          </label>
          <label>Password
            <input required type="password" name="password" minlength="6" placeholder="Minimo 6 caracteres" />
          </label>
          <div class="row">
            <button type="submit" data-mode="login">Entrar</button>
            <button type="submit" data-mode="signup" class="secondary">Crear cuenta</button>
          </div>
        </form>
        <p id="auth-msg" class="muted"></p>
      </section>
    </main>
  `;
}

function appTemplate() {
  const email = state.session.user.email ?? "usuario";
  return `
    <main class="screen">
      <header class="topbar">
        <h1>IMDb Tracker Social</h1>
        <div class="right">
          <span class="muted">${email}</span>
          <button id="logout-btn" class="secondary">Salir</button>
        </div>
      </header>

      <section class="toolbar">
        <div class="row">
          <button class="chip ${state.listId === "imdb_top_250_movies" ? "active" : ""}" data-list="imdb_top_250_movies">
            Top 250 Peliculas
          </button>
          <button class="chip ${state.listId === "imdb_top_100_series" ? "active" : ""}" data-list="imdb_top_100_series">
            Top 100 Series
          </button>
        </div>
        <div class="row">
          <input id="search-input" type="search" placeholder="Buscar titulo..." value="${escapeHtml(state.query)}" />
          <select id="sort-select">
            <option value="rank-asc" ${state.sort === "rank-asc" ? "selected" : ""}>Ranking (1 a N)</option>
            <option value="rank-desc" ${state.sort === "rank-desc" ? "selected" : ""}>Ranking (N a 1)</option>
            <option value="year-desc" ${state.sort === "year-desc" ? "selected" : ""}>Ano (nuevas primero)</option>
            <option value="year-asc" ${state.sort === "year-asc" ? "selected" : ""}>Ano (clasicas primero)</option>
            <option value="title-asc" ${state.sort === "title-asc" ? "selected" : ""}>Titulo (A-Z)</option>
          </select>
        </div>
        <div class="row">
          <button class="chip ${state.filter === "all" ? "active" : ""}" data-filter="all">Todas</button>
          <button class="chip ${state.filter === "unwatched" ? "active" : ""}" data-filter="unwatched">Por ver</button>
          <button class="chip ${state.filter === "watched" ? "active" : ""}" data-filter="watched">Vistas</button>
          <button id="mark-visible" class="secondary">Marcar visibles</button>
          <button id="unmark-visible" class="secondary">Desmarcar visibles</button>
        </div>
        <p id="stats-line" class="muted"></p>
      </section>

      <section id="grid" class="grid"></section>
    </main>
  `;
}

function bindCommonEvents() {
  document.querySelectorAll("[data-list]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.listId = btn.dataset.list;
      await loadCatalogAndProgress();
      render();
    });
  });
  document.querySelectorAll("[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filter = btn.dataset.filter;
      paintGrid();
    });
  });
}

function bindAuthEvents() {
  const form = document.querySelector("#auth-form");
  const msg = document.querySelector("#auth-msg");
  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = event.submitter;
    const mode = button?.dataset.mode ?? "login";
    const fd = new FormData(form);
    const email = String(fd.get("email") || "").trim();
    const password = String(fd.get("password") || "");

    msg.textContent = "Procesando...";

// Ejecutamos la función directamente acá:
const { error } = mode === "signup" 
  ? await supabase.auth.signUp({ email, password }) 
  : await supabase.auth.signInWithPassword({ email, password });

msg.textContent = error
  ? error.message
  : mode === "signup"
    ? "Cuenta creada. Revisa tu correo para confirmar si tu proyecto lo requiere."
    : "Sesion iniciada.";
    });
  }

function bindAppEvents() {
  document.querySelector("#logout-btn")?.addEventListener("click", async () => {
    await supabase.auth.signOut();
  });

  document.querySelector("#search-input")?.addEventListener("input", (event) => {
    state.query = event.target.value.trim().toLowerCase();
    paintGrid();
  });

  document.querySelector("#sort-select")?.addEventListener("change", (event) => {
    state.sort = event.target.value;
    paintGrid();
  });

  document.querySelector("#mark-visible")?.addEventListener("click", async () => {
    await markVisible(true);
  });

  document.querySelector("#unmark-visible")?.addEventListener("click", async () => {
    await markVisible(false);
  });
}

async function loadCatalogAndProgress() {
  if (!state.session) return;

  const cacheKey = getCacheKey();
  const cached = readCache(cacheKey);
  if (cached) {
    state.titles = cached.titles;
    state.watchedMap = new Map(cached.watchedEntries);
    paintGrid();
  }

  const listResponse = await supabase
    .from("list_items")
    .select("rank,title:titles(id,imdb_id,name,release_year,poster_path,title_type)")
    .eq("list_id", state.listId)
    .order("rank", { ascending: true });

  if (listResponse.error) {
    throw listResponse.error;
  }

  const titles = (listResponse.data || [])
    .filter((row) => row.title)
    .map((row) => ({ rank: row.rank, ...row.title }));

  const ids = titles.map((t) => t.id);
  let progressRows = [];
  if (ids.length) {
    const progressResponse = await supabase
      .from("user_progress")
      .select("title_id,watched")
      .eq("user_id", state.session.user.id)
      .in("title_id", ids);

    if (progressResponse.error) {
      throw progressResponse.error;
    }
    progressRows = progressResponse.data || [];
  }

  state.titles = titles;
  state.watchedMap = new Map(progressRows.map((r) => [r.title_id, r.watched]));
  await migrateLegacyStorageOnce();
  writeCache(cacheKey, {
    titles: state.titles,
    watchedEntries: [...state.watchedMap.entries()],
  });
}

function setupRealtime() {
  if (!state.session) return;
  state.liveChannel = supabase
    .channel(`progress:${state.session.user.id}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "user_progress", filter: `user_id=eq.${state.session.user.id}` },
      (payload) => {
        if (payload.eventType === "DELETE") {
          state.watchedMap.delete(payload.old.title_id);
        } else if (payload.new) {
          state.watchedMap.set(payload.new.title_id, payload.new.watched);
        }
        writeCache(getCacheKey(), {
          titles: state.titles,
          watchedEntries: [...state.watchedMap.entries()],
        });
        paintGrid();
      }
    )
    .subscribe();
}

function teardownRealtime() {
  if (state.liveChannel) {
    supabase.removeChannel(state.liveChannel);
    state.liveChannel = null;
  }
}

function getVisibleItems() {
  let list = [...state.titles];
  if (state.filter === "watched") {
    list = list.filter((m) => state.watchedMap.get(m.id));
  } else if (state.filter === "unwatched") {
    list = list.filter((m) => !state.watchedMap.get(m.id));
  }

  if (state.query) {
    list = list.filter((m) => m.name.toLowerCase().includes(state.query));
  }

  list.sort((a, b) => {
    if (state.sort === "rank-desc") return b.rank - a.rank;
    if (state.sort === "year-desc") return (b.release_year || 0) - (a.release_year || 0);
    if (state.sort === "year-asc") return (a.release_year || 0) - (b.release_year || 0);
    if (state.sort === "title-asc") return a.name.localeCompare(b.name);
    return a.rank - b.rank;
  });
  return list;
}

function paintGrid() {
  const grid = document.querySelector("#grid");
  if (!grid) return;

  const visible = getVisibleItems();
  const watchedCount = state.titles.filter((m) => state.watchedMap.get(m.id)).length;
  const statsLine = document.querySelector("#stats-line");
  if (statsLine) {
    statsLine.textContent = `${watchedCount}/${state.titles.length} vistas · ${visible.length} visibles`;
  }

  if (!visible.length) {
    grid.innerHTML = `<p class="empty">Sin resultados para la combinacion actual.</p>`;
    return;
  }

  grid.innerHTML = visible.map((item) => {
    const watched = Boolean(state.watchedMap.get(item.id));
    const poster = item.poster_path
      ? `<img src="https://image.tmdb.org/t/p/w342${item.poster_path}" alt="${escapeHtml(item.name)}" loading="lazy" />`
      : `<div class="placeholder">${escapeHtml(item.name)}</div>`;

    return `
      <button class="card ${watched ? "watched" : ""}" data-title-id="${item.id}" aria-pressed="${watched}">
        ${poster}
        <span class="rank">#${item.rank}</span>
        <span class="meta">${escapeHtml(item.name)}${item.release_year ? ` (${item.release_year})` : ""}</span>
      </button>
    `;
  }).join("");

  grid.querySelectorAll("[data-title-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await toggleWatched(Number(btn.dataset.titleId));
    });
  });
}

async function toggleWatched(titleId) {
  const watched = Boolean(state.watchedMap.get(titleId));
  state.watchedMap.set(titleId, !watched);
  paintGrid();

  const table = "user_progress";
  if (watched) {
    const { error } = await supabase
      .from(table)
      .delete()
      .eq("user_id", state.session.user.id)
      .eq("title_id", titleId);
    if (error) {
      state.watchedMap.set(titleId, true);
      paintGrid();
    }
  } else {
    const { error } = await supabase.from(table).upsert({
      user_id: state.session.user.id,
      title_id: titleId,
      watched: true,
      watched_at: new Date().toISOString(),
    });
    if (error) {
      state.watchedMap.delete(titleId);
      paintGrid();
    }
  }

  writeCache(getCacheKey(), {
    titles: state.titles,
    watchedEntries: [...state.watchedMap.entries()],
  });
}

async function markVisible(value) {
  const visible = getVisibleItems();
  if (!visible.length) return;

  const rows = visible.map((item) => ({
    user_id: state.session.user.id,
    title_id: item.id,
    watched: true,
    watched_at: new Date().toISOString(),
  }));

  if (value) {
    rows.forEach((r) => state.watchedMap.set(r.title_id, true));
    paintGrid();
    const { error } = await supabase.from("user_progress").upsert(rows);
    if (error) {
      await loadCatalogAndProgress();
      paintGrid();
    }
  } else {
    visible.forEach((item) => state.watchedMap.delete(item.id));
    paintGrid();
    const ids = visible.map((v) => v.id);
    const { error } = await supabase
      .from("user_progress")
      .delete()
      .eq("user_id", state.session.user.id)
      .in("title_id", ids);
    if (error) {
      await loadCatalogAndProgress();
      paintGrid();
    }
  }
}

async function migrateLegacyStorageOnce() {
  if (!state.session) return;
  const key = `legacy-migrated:${state.session.user.id}:${state.listId}`;
  if (localStorage.getItem(key) === "1") return;

  const legacyWatched = JSON.parse(localStorage.getItem("watched") || "[]");
  if (!Array.isArray(legacyWatched) || !legacyWatched.length) {
    localStorage.setItem(key, "1");
    return;
  }

  const byImdb = new Map(state.titles.map((t) => [t.imdb_id, t.id]));
  const rows = legacyWatched
    .map((imdb) => byImdb.get(imdb))
    .filter(Boolean)
    .map((titleId) => ({
      user_id: state.session.user.id,
      title_id: titleId,
      watched: true,
      watched_at: new Date().toISOString(),
    }));

  if (rows.length) {
    await supabase.from("user_progress").upsert(rows);
    rows.forEach((r) => state.watchedMap.set(r.title_id, true));
  }
  localStorage.setItem(key, "1");
}

function getCacheKey() {
  return `cache:${state.session.user.id}:${state.listId}`;
}

function readCache(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "null");
    if (!raw) return null;
    if (Date.now() - raw.cachedAt > CACHE_TTL_MS) return null;
    return raw.payload;
  } catch {
    return null;
  }
}

function writeCache(key, payload) {
  localStorage.setItem(
    key,
    JSON.stringify({
      cachedAt: Date.now(),
      payload,
    })
  );
}

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

bootstrap();
