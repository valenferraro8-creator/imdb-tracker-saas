import { escapeHtml } from "./utils";

export function authTemplate({ state, t }) {
  return `
    <main class="screen center">
      <section class="panel auth-panel">
        <header class="panel-header">
          <h1>${t("appTitle")}</h1>
          <div class="lang-wrap">
            <label for="lang-select-auth">${t("language")}</label>
            <select id="lang-select-auth" data-lang-select>
              <option value="es" ${state.lang === "es" ? "selected" : ""}>Español</option>
              <option value="en" ${state.lang === "en" ? "selected" : ""}>English</option>
            </select>
          </div>
        </header>
        <p class="subtle">${t("authSubtitle")}</p>
        <form id="auth-form" class="form">
          <label>${t("email")}
            <input required type="email" name="email" placeholder="you@email.com" />
          </label>
          <label>${t("password")}
            <input required type="password" name="password" minlength="6" placeholder="******" />
          </label>
          <div class="row">
            <button type="submit" data-mode="login">${t("login")}</button>
            <button type="submit" data-mode="signup" class="secondary">${t("signup")}</button>
          </div>
        </form>
        <p id="auth-msg" class="subtle"></p>
      </section>
    </main>
  `;
}

export function appTemplate({ state, t }) {
  const email = state.session?.user?.email ?? "";
  const isPublic = Boolean(state.publicUsername);
  const profile = state.profile || { username: "", is_public: false };
  const shareLink = profile.username ? `${window.location.origin}${window.location.pathname}?u=${encodeURIComponent(profile.username)}` : "";
  const syncLabel = state.latestSync
    ? `${t("latestSync")}: ${state.latestSync.source} · ${new Date(state.latestSync.started_at).toLocaleString(state.lang)}`
    : "";

  return `
    <main class="screen">
      <header class="topbar">
        <div>
          <h1>${t("appTitle")}</h1>
          ${isPublic ? `<p class="subtle">${t("viewingProfile")}: @${escapeHtml(state.publicUsername)}</p>` : ""}
          ${syncLabel ? `<p class="subtle">${escapeHtml(syncLabel)}</p>` : ""}
        </div>
        <div class="right">
          <div class="lang-wrap">
            <label for="lang-select-app">${t("language")}</label>
            <select id="lang-select-app" data-lang-select>
              <option value="es" ${state.lang === "es" ? "selected" : ""}>Español</option>
              <option value="en" ${state.lang === "en" ? "selected" : ""}>English</option>
            </select>
          </div>
          ${isPublic ? `<a class="btn-link" href="${window.location.pathname}">${t("backToMyApp")}</a>` : `<span class="subtle">${escapeHtml(email)}</span>`}
          ${!isPublic ? `<button id="logout-btn" class="secondary">${t("logout")}</button>` : ""}
        </div>
      </header>

      ${!isPublic ? `
        <section class="panel profile-panel">
          <h2>${t("profile")}</h2>
          <div class="row">
            <label>${t("username")}
              <input id="username-input" type="text" value="${escapeHtml(profile.username || "")}" placeholder="valentin" />
            </label>
            <label class="inline-check">
              <input id="public-toggle" type="checkbox" ${profile.is_public ? "checked" : ""} />
              ${t("publicProfile")}
            </label>
            <button id="save-profile-btn" class="secondary">${t("saveProfile")}</button>
            <button id="share-profile-btn" class="secondary" ${shareLink ? "" : "disabled"} data-link="${escapeHtml(shareLink)}">${t("shareProfile")}</button>
          </div>
          <p id="profile-msg" class="subtle"></p>
        </section>
      ` : ""}

      <section class="panel toolbar">
        <div class="row">
          <button class="chip ${state.listId === "imdb_top_250_movies" ? "active" : ""}" data-list="imdb_top_250_movies">${t("listMovies")}</button>
          <button class="chip ${state.listId === "imdb_top_100_series" ? "active" : ""}" data-list="imdb_top_100_series">${t("listSeries")}</button>
        </div>
        <div class="row">
          <input id="search-input" type="search" placeholder="${t("searchPlaceholder")}" value="${escapeHtml(state.query)}" />
          <select id="sort-select">
            <option value="rank-asc" ${state.sort === "rank-asc" ? "selected" : ""}>${t("sortRankAsc")}</option>
            <option value="rank-desc" ${state.sort === "rank-desc" ? "selected" : ""}>${t("sortRankDesc")}</option>
            <option value="year-desc" ${state.sort === "year-desc" ? "selected" : ""}>${t("sortYearDesc")}</option>
            <option value="year-asc" ${state.sort === "year-asc" ? "selected" : ""}>${t("sortYearAsc")}</option>
            <option value="title-asc" ${state.sort === "title-asc" ? "selected" : ""}>${t("sortTitleAsc")}</option>
            <option value="rating-desc" ${state.sort === "rating-desc" ? "selected" : ""}>${t("sortRatingDesc")}</option>
          </select>
        </div>
        <div class="row">
          <button class="chip ${state.filter === "all" ? "active" : ""}" data-filter="all">${t("filterAll")}</button>
          <button class="chip ${state.filter === "unwatched" ? "active" : ""}" data-filter="unwatched">${t("filterUnwatched")}</button>
          <button class="chip ${state.filter === "watched" ? "active" : ""}" data-filter="watched">${t("filterWatched")}</button>
          ${!isPublic ? `<button id="mark-visible" class="secondary">${t("markVisible")}</button>` : ""}
          ${!isPublic ? `<button id="unmark-visible" class="secondary">${t("unmarkVisible")}</button>` : ""}
        </div>
        <p id="stats-line" class="subtle"></p>
      </section>

      <section id="grid" class="grid ${state.loading ? "loading" : ""}"></section>
      ${detailModalTemplate({ state, t })}
    </main>
  `;
}

export function detailModalTemplate({ state, t }) {
  const title = state.titles.find((x) => x.id === state.selectedTitleId);
  if (!title) return "";

  const watched = Boolean(state.watchedMap.get(title.id));
  const rating = title.vote_average ? Number(title.vote_average).toFixed(1) : "-";
  const votes = title.vote_count ? new Intl.NumberFormat(state.lang).format(title.vote_count) : "-";
  const genres = Array.isArray(title.genres) ? title.genres.join(", ") : "-";
  const runtime = title.runtime_minutes ? `${title.runtime_minutes} min` : "-";
  const imdbUrl = title.imdb_id?.startsWith("tt") ? `https://www.imdb.com/title/${title.imdb_id}/` : null;
  const tmdbPath = title.title_type === "movie" ? "movie" : "tv";
  const tmdbUrl = title.tmdb_id ? `https://www.themoviedb.org/${tmdbPath}/${title.tmdb_id}` : null;

  return `
    <div class="modal-backdrop" id="detail-modal-backdrop">
      <section class="modal-card">
        <button class="close-btn" id="close-modal-btn" aria-label="${t("close")}">×</button>
        <h2>${escapeHtml(title.name)} ${title.release_year ? `(${title.release_year})` : ""}</h2>
        <p class="subtle">IMDb ID: ${escapeHtml(title.imdb_id || "-")}</p>
        <div class="meta-grid">
          <div><strong>Rating:</strong> ${rating} (${votes} ${t("votes")})</div>
          <div><strong>${t("genres")}:</strong> ${escapeHtml(genres)}</div>
          <div><strong>${t("duration")}:</strong> ${runtime}</div>
          <div><strong>${t("watched")}:</strong> ${watched ? t("watched") : t("notWatched")}</div>
        </div>
        <h3>${t("overview")}</h3>
        <p>${escapeHtml(title.overview || "-")}</p>
        <div class="row">
          ${!state.publicUsername ? `<button id="toggle-modal-watch" data-title-id="${title.id}">${watched ? t("unmarkVisible") : t("markVisible")}</button>` : ""}
          ${imdbUrl ? `<a class="btn-link" target="_blank" rel="noreferrer" href="${imdbUrl}">${t("openImdb")}</a>` : ""}
          ${tmdbUrl ? `<a class="btn-link" target="_blank" rel="noreferrer" href="${tmdbUrl}">${t("openTmdb")}</a>` : ""}
        </div>
      </section>
    </div>
  `;
}

export function paintGrid({ state, t, visible }) {
  if (!visible.length) {
    return `<p class="empty">${t("noResults")}</p>`;
  }

  return visible.map((item) => {
    const watched = Boolean(state.watchedMap.get(item.id));
    const rating = item.vote_average ? Number(item.vote_average).toFixed(1) : "-";
    const poster = item.poster_path
      ? `<img src="https://image.tmdb.org/t/p/w342${item.poster_path}" alt="${escapeHtml(item.name)}" loading="lazy" />`
      : `<div class="placeholder">${escapeHtml(item.name)}</div>`;
    return `
      <article class="card ${watched ? "is-watched" : ""}">
        <button class="card-open" data-title-id="${item.id}">
          ${poster}
          <span class="rank">#${item.rank}</span>
          <span class="rating">${rating}</span>
        </button>
        <div class="meta">
          <strong>${escapeHtml(item.name)}</strong>
          <span>${item.release_year || "-"}</span>
        </div>
        ${state.publicUsername ? "" : `<button class="watch-toggle ${watched ? "active" : ""}" data-title-id="${item.id}">${watched ? t("watched") : t("notWatched")}</button>`}
      </article>
    `;
  }).join("");
}
