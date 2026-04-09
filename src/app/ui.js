import { escapeHtml } from "./utils";
import { profileAvatarTemplate } from "./profileAvatar";
import { sumEpisodesForCompletedSeasons } from "./catalog";

const RATING_BADGE_STAR_SVG = `<span class="rating-badge-star" aria-hidden="true"><svg class="rating-badge-star-icon" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" focusable="false"><path fill="currentColor" d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2l-2.81 6.63L2 9.24l5.46 4.73L5.82 21z"/></svg></span>`;

function peopleFilterChipAvatar(person) {
  if (person.profile_path) {
    return `<img class="people-filter-chip-img" src="https://image.tmdb.org/t/p/w185${person.profile_path}" alt="" loading="lazy" />`;
  }
  const initials = String(person.name || "?")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return `<span class="people-filter-chip-fallback">${escapeHtml(initials || "?")}</span>`;
}

export function peopleFilterSection({ state, t }) {
  const chips = (state.selectedPeople || [])
    .map(
      (p) => `
    <span class="people-filter-chip" data-person-id="${escapeHtml(p.id)}">
      <span class="people-filter-chip-avatar">${peopleFilterChipAvatar(p)}</span>
      <span class="people-filter-chip-name">${escapeHtml(p.name)}</span>
      <button type="button" class="people-filter-chip-remove" data-person-id="${escapeHtml(p.id)}" aria-label="${escapeHtml(t("peopleFilterRemove"))}">×</button>
    </span>`
    )
    .join("");
  return `
        <div class="toolbar-row people-filter-toolbar">
          <div class="people-filter-combo">
            <input
              type="text"
              id="people-filter-input"
              class="people-filter-input"
              placeholder="${escapeHtml(t("peopleFilterPlaceholder"))}"
              autocomplete="off"
              aria-autocomplete="list"
              aria-controls="people-filter-dropdown"
              aria-expanded="false"
            />
            <div id="people-filter-dropdown" class="people-filter-dropdown" role="listbox" hidden></div>
          </div>
          <div class="people-filter-chips" id="people-filter-chips">${chips}</div>
          ${state.creditsBackfill?.active ? `<p class="subtle credits-backfill-line" id="credits-backfill-status" aria-live="polite">${escapeHtml(t("creditsBackfillProgress", { done: state.creditsBackfill.done, total: state.creditsBackfill.total }))}</p>` : ""}
        </div>`;
}

export function authTemplate({ state, t }) {
  return `
    <main class="auth-screen">
      <div class="auth-screen__noise" aria-hidden="true"></div>
      <div class="auth-screen__inner">
        <section class="auth-card">
          <header class="auth-card__header">
            <div>
              <h1 class="app-brand app-brand--auth">${t("appTitle")}</h1>
              <p class="auth-card__subtitle">${t("authSubtitle")}</p>
            </div>
            <div class="lang-wrap auth-lang">
              <label for="lang-select-auth">${t("language")}</label>
              <select id="lang-select-auth" data-lang-select class="auth-select">
                <option value="es" ${state.lang === "es" ? "selected" : ""}>Español</option>
                <option value="en" ${state.lang === "en" ? "selected" : ""}>English</option>
              </select>
            </div>
          </header>
          <form id="auth-form" class="auth-form">
            <label class="auth-field" for="auth-email">${t("email")}</label>
            <input
              id="auth-email"
              class="auth-input"
              required
              type="email"
              name="email"
              autocomplete="email"
              placeholder="you@email.com"
            />
            <label class="auth-field" for="auth-password">${t("password")}</label>
            <input
              id="auth-password"
              class="auth-input"
              required
              type="password"
              name="password"
              minlength="6"
              autocomplete="current-password"
              placeholder="••••••"
            />
            <div class="auth-actions">
              <button type="submit" class="auth-btn auth-btn--primary" data-mode="login">${t("login")}</button>
              <button type="submit" class="auth-btn auth-btn--ghost" data-mode="signup">${t("signup")}</button>
            </div>
          </form>
          <div id="auth-msg" class="auth-feedback" role="status" aria-live="polite"></div>
        </section>
      </div>
    </main>
  `;
}

function activityCommentsModalTemplate({ state, t }) {
  const titleId = Number(state.activityCommentsModalTitleId || 0);
  if (!titleId) return "";
  const activity = (state.recentActivity || []).find((entry) => Number(entry?.title?.id) === titleId);
  const title = activity?.title || null;
  const localizedTitle = title ? resolveLocalizedTitle(title, state.lang) : "";
  const comments = state.activityCommentsByTitle?.get?.(titleId) || [];
  return `
    <div class="activity-comments-backdrop" id="activity-comments-backdrop">
      <section class="activity-comments-modal">
        <button type="button" class="close-btn activity-comments-close" id="activity-comments-close-btn" aria-label="${t("close")}">×</button>
        <h3>${t("commentsTitle")}${localizedTitle ? ` · ${escapeHtml(localizedTitle)}` : ""}</h3>
        ${
          comments.length
            ? `
              <div class="activity-comments-list">
                ${comments.map((comment) => `
                  <div class="activity-comment-line">
                    <span class="activity-comment-avatar">${escapeHtml(String(comment.author_initials || "U"))}</span>
                    <p class="activity-comment-text">"${escapeHtml(String(comment.text || ""))}"</p>
                    ${comment.can_delete ? `<button type="button" class="activity-comment-delete" data-activity-comment-delete="${comment.id}" aria-label="${t("deleteComment")}">×</button>` : ""}
                  </div>
                `).join("")}
              </div>
            `
            : `<p class="subtle">${t("noCommentsYet")}</p>`
        }
      </section>
    </div>
  `;
}

function socialProfileTemplate({
  state, t, displayName, avatarInitials, email, avatarUrl, bannerUrl,
  avatarPosX, avatarPosY, avatarZoom, bannerPosX, bannerPosY, bannerZoom,
}) {
  const activity = Array.isArray(state.recentActivity) ? state.recentActivity.slice(0, 3) : [];
  const url = String(bannerUrl || "").trim();
  /* style debe ir entre comillas simples: url("...") lleva comillas dobles y si el atributo es style="..." rompe el HTML */
  const bannerBgStyle = url
    ? `background-image:url(${JSON.stringify(url)});background-size:cover;background-position:${bannerPosX}% ${bannerPosY}%;background-repeat:no-repeat;transform:scale(${bannerZoom});transform-origin:center center;`
    : "";
  const bannerBlock = url
    ? `
        <div class="social-banner social-banner--has-image" aria-hidden="true">
          <div class="social-banner-bg" style='${bannerBgStyle}'></div>
          <div class="social-banner-readability"></div>
        </div>
      `
    : `<div class="social-banner social-banner--empty" aria-hidden="true"></div>`;

  const avatarBlock = profileAvatarTemplate({
    userProfilePhotoUrl: avatarUrl,
    initials: avatarInitials,
    displayName: displayName || "User",
    posX: avatarPosX,
    posY: avatarPosY,
    zoom: avatarZoom,
    size: "md",
    rootClass: "social-avatar",
  });

  return `
    <section class="panel social-profile-panel">
      <div class="social-profile-header">
        ${bannerBlock}
        ${avatarBlock}
        <div class="social-user">
          <h2>${escapeHtml(displayName || "User")}</h2>
          <p class="subtle">${escapeHtml(state.publicUsername ? `@${state.publicUsername}` : email || "")}</p>
        </div>
      </div>

      <div class="social-activity">
        <h3>${t("recentActivity")}</h3>
        ${
          activity.length
            ? `
              <div class="activity-timeline">
                ${activity.map((entry) => activityItemTemplate({ entry, state, t })).join("")}
              </div>
            `
            : `<p class="subtle">${t("noRecentActivity")}</p>`
        }
      </div>
    </section>
  `;
}

function activityItemTemplate({ entry, state, t }) {
  const title = entry.title;
  if (!title) return "";
  const localizedTitle = resolveLocalizedTitle(title, state.lang);
  const titleId = Number(title.id);
  const watchedAt = Date.parse(String(entry.watchedAt || ""));
  const whenText = Number.isFinite(watchedAt)
    ? new Date(watchedAt).toLocaleDateString(state.lang, { day: "2-digit", month: "short", year: "numeric" })
    : "—";
  const liked = state.activityLikes?.has?.(titleId);
  const comments = state.activityCommentsByTitle?.get?.(titleId) || [];
  const counts = state.activityCountsByTitle?.get?.(titleId) || { likes: 0, comments: comments.length };
  const commentsCount = Number(counts.comments || comments.length || 0);
  const likesCount = Number(counts.likes || 0);
  const canInteract = Boolean(state.session && !state.publicUsername);
  const showComposer = state.activityCommentOpenTitleId === titleId;
  const draft = String(state.activityCommentDraftByTitle?.get?.(titleId) || "");
  return `
    <article class="activity-item">
      <div class="activity-dot" aria-hidden="true"></div>
      <div class="activity-content">
        <p class="activity-title">${escapeHtml(localizedTitle)}</p>
        <p class="subtle activity-date">${escapeHtml(whenText)}</p>
        <div class="activity-actions">
          <button type="button" class="activity-btn ${liked ? "is-active" : ""}" data-activity-like="${titleId}" ${canInteract ? "" : "disabled"}>${t("like")} (${likesCount})${liked ? " ✓" : ""}</button>
          <button type="button" class="activity-btn" data-activity-comment-toggle="${titleId}" ${canInteract ? "" : "disabled"}>${t("comment")}${commentsCount ? ` (${commentsCount})` : ""}</button>
        </div>
        ${commentsCount ? `
          <div class="activity-comments">
            ${comments.slice(0, 2).map((comment) => `
              <div class="activity-comment-line">
                <span class="activity-comment-avatar">${escapeHtml(String(comment.author_initials || "U"))}</span>
                <p class="activity-comment-text">"${escapeHtml(String(comment.text || ""))}"</p>
                ${comment.can_delete ? `<button type="button" class="activity-comment-delete" data-activity-comment-delete="${comment.id}" aria-label="${t("deleteComment")}">×</button>` : ""}
              </div>
            `).join("")}
            ${commentsCount > 2 ? `<button type="button" class="activity-view-all-btn" data-activity-comments-open="${titleId}">${t("viewAllComments")}</button>` : ""}
          </div>
        ` : ""}
        ${showComposer && canInteract ? `
          <div class="activity-comment-composer">
            <input
              type="text"
              class="activity-comment-input"
              data-activity-comment-input="${titleId}"
              value="${escapeHtml(draft)}"
              placeholder="${escapeHtml(t("commentPlaceholder"))}"
              maxlength="160"
            />
            <button type="button" class="activity-btn" data-activity-comment-submit="${titleId}">${t("send")}</button>
          </div>
        ` : ""}
      </div>
    </article>
  `;
}

function getAvatarInitials(value) {
  const clean = String(value || "").trim();
  if (!clean) return "U";
  const words = clean
    .replace(/[_\-.]+/g, " ")
    .split(/\s+/)
    .map((word) => word.trim())
    .filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  const one = words[0] || clean;
  const letters = one.replace(/[^A-Za-z0-9]/g, "");
  if (letters.length >= 2) return `${letters[0]}${letters[1]}`.toUpperCase();
  return letters.slice(0, 1).toUpperCase() || "U";
}

function personalNoteTemplate({ titleId, savedNote, saveState, t }) {
  const saveText = saveState === "saving"
    ? t("noteSaving")
    : saveState === "saved"
      ? t("noteSaved")
      : saveState === "error"
        ? t("noteSaveError")
        : "";
  return `
    <div class="personal-note-block" id="personal-note-block" data-title-id="${titleId}">
      <div class="personal-note-head">
        <h3>${t("topTierReasonLabel")}</h3>
      </div>
      <textarea
        data-personal-note-input
        class="personal-note-input"
        rows="3"
        maxlength="280"
        placeholder="${escapeHtml(t("personalNotePlaceholder"))}"
      >${escapeHtml(savedNote || "")}</textarea>
      <p class="personal-note-save ${saveState}" data-personal-note-save>${escapeHtml(saveText)}</p>
    </div>
  `;
}

export function topTiersTemplate({ state, t }) {
  const movieTiers = Array.isArray(state.topTiersMovies) ? state.topTiersMovies.slice(0, 5) : [];
  const seriesTiers = Array.isArray(state.topTiersSeries) ? state.topTiersSeries.slice(0, 5) : [];
  const empty = !movieTiers.length && !seriesTiers.length;
  return `
    <section class="panel top-tiers-panel">
      <div class="top-tiers-head">
        <h2>${t("topTiersTitle")}</h2>
        <p class="subtle">${t("topTiersSubtitle")}</p>
      </div>
      ${
        empty
          ? `<p class="subtle">${t("topTierEmpty")}</p>`
          : `
            <div class="top-tiers-groups">
              ${topTierGroupTemplate({ items: movieTiers, title: t("topTiersMoviesTitle"), state, t })}
              ${topTierGroupTemplate({ items: seriesTiers, title: t("topTiersSeriesTitle"), state, t })}
            </div>
          `
      }
    </section>
  `;
}

function topTierGroupTemplate({ items, title, state, t }) {
  return `
    <div class="top-tiers-group">
      <h3 class="top-tiers-group-title">${title}</h3>
      ${
        !items.length
          ? `<p class="subtle">${t("topTierEmpty")}</p>`
          : `
            <div class="top-tiers-stack">
              ${items.map((item, idx) => {
                const localizedTitle = resolveLocalizedTitle(item, state.lang);
                const poster = item.poster_path
                  ? `<img class="top-tier-poster" src="https://image.tmdb.org/t/p/w500${item.poster_path}" alt="${escapeHtml(localizedTitle)}" loading="lazy" />`
                  : `<div class="top-tier-poster placeholder">${escapeHtml(localizedTitle)}</div>`;
                return `
                  <article class="top-tier-card" data-top-tier-id="${item.id}">
                    ${poster}
                    <span class="top-tier-rank">#${idx + 1}</span>
                    <div class="top-tier-bottom">
                      <strong>${escapeHtml(localizedTitle)}</strong>
                    </div>
                  </article>
                `;
              }).join("")}
            </div>
          `
      }
    </div>
  `;
}

function resolveLocalizedTitle(title, lang) {
  const localized = title?.title_i18n;
  if (localized && typeof localized === "object") {
    const preferred = lang?.startsWith("es") ? "es" : "en";
    const byEnglish = String(localized.en || "").trim();
    const byPreferred = String(localized[preferred] || "").trim();
    if (preferred === "es") {
      if (isSafeSpanishDisplayTitle(byPreferred, byEnglish)) return byPreferred;
    } else if (byPreferred) {
      return byPreferred;
    }
    if (byEnglish) return byEnglish;
  }
  return String(title?.name || "").trim();
}

function isSafeSpanishDisplayTitle(candidate, englishFallback) {
  const text = String(candidate || "").trim();
  if (!text) return false;
  const normalized = normalizeComparableText(text);
  const blocked = new Set([
    "es",
    "es ar",
    "es es",
    "spanish",
    "espanol",
    "español",
    "castellano",
    "latino",
    "latin spanish",
  ]);
  if (blocked.has(normalized)) return false;
  if (containsNonLatinScript(text)) return false;
  if (sameComparableText(text, englishFallback)) return false;
  return true;
}

function containsNonLatinScript(value) {
  return /[\u0400-\u04FF\u0600-\u06FF\u0590-\u05FF\u0900-\u097F\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/.test(String(value || ""));
}

function normalizeComparableText(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

function sameComparableText(a, b) {
  const left = normalizeComparableText(a);
  const right = normalizeComparableText(b);
  return Boolean(left && right && left === right);
}

function personalRatingTemplate({ titleId, value5, saved10, saveState, t }) {
  const stars = [];
  for (let i = 1; i <= 5; i += 1) {
    if (value5 >= i) stars.push("full");
    else if (value5 >= i - 0.5) stars.push("half");
    else stars.push("star-empty");
  }
  const scoreText = Number.isFinite(saved10) ? `${saved10.toFixed(1)} / 10` : t("notRatedYet");
  const saveText = saveState === "saving"
    ? t("ratingSaving")
    : saveState === "saved"
      ? t("ratingSaved")
      : saveState === "error"
        ? t("ratingSaveError")
        : "";
  return `
    <div class="personal-rating-block" id="personal-rating" data-title-id="${titleId}">
      <div class="personal-rating-head">
        <h3>${t("yourRating")}</h3>
        <span class="personal-rating-score" data-personal-score>${escapeHtml(scoreText)}</span>
      </div>
      <div class="personal-rating-stars" role="slider" aria-label="${t("yourRating")}" aria-valuemin="0" aria-valuemax="5" aria-valuenow="${Number(value5 || 0).toFixed(1)}">
        ${stars.map((stateClass, idx) => `
          <button type="button" class="personal-star ${stateClass}" data-rating-star="${idx + 1}" aria-label="${(idx + 1) * 2} / 10">★</button>
        `).join("")}
      </div>
      <div class="personal-rating-manual">
        <label for="personal-rating-input-${titleId}" class="subtle">${t("manualRatingLabel")}</label>
        <input
          id="personal-rating-input-${titleId}"
          data-personal-input
          type="number"
          min="0.1"
          max="10"
          step="0.1"
          value="${Number.isFinite(saved10) ? saved10.toFixed(1) : ""}"
          placeholder="0.1 - 10.0"
          inputmode="decimal"
        />
      </div>
      <p class="personal-rating-save ${saveState}" data-personal-save>${escapeHtml(saveText)}</p>
    </div>
  `;
}

function resolveSeriesStatusLabel(status, t) {
  const normalized = String(status || "").trim().toLowerCase();
  if (!normalized) return "";
  if (normalized === "ended") return t("statusEnded");
  if (normalized === "returning series") return t("statusReturning");
  if (normalized === "in production") return t("statusInProduction");
  if (normalized === "planned") return t("statusPlanned");
  if (normalized === "canceled") return t("statusCanceled");
  if (normalized === "pilot") return t("statusPilot");
  return status;
}

function resolveSeriesStatusClass(status) {
  const normalized = String(status || "").trim().toLowerCase();
  if (normalized === "ended") return "ended";
  if (normalized === "returning series") return "returning";
  if (normalized === "in production" || normalized === "planned") return "production";
  if (normalized === "canceled") return "canceled";
  return "neutral";
}

function getSeriesEpisodeProgressEp(title, state) {
  const totalEp =
    Number.isFinite(Number(title.episodes_count)) && Number(title.episodes_count) > 0
      ? Math.floor(Number(title.episodes_count))
      : 0;
  const completed = state.completedSeasonsMap?.get(title.id);
  const seasons = Array.isArray(title.seasons) ? title.seasons : [];
  if (Array.isArray(completed) && completed.length && seasons.length) {
    const sum = sumEpisodesForCompletedSeasons(title, completed);
    return Math.max(0, Math.min(totalEp, sum));
  }
  const raw = state.episodesWatchedMap?.get(title.id);
  return Number.isFinite(Number(raw)) ? Math.max(0, Math.min(totalEp, Math.floor(Number(raw)))) : 0;
}

function seriesCompletedSeasonsSection({ title, state, t }) {
  const seasons = Array.isArray(title.seasons) ? title.seasons : [];
  if (!seasons.length || state.publicUsername) return "";
  const completed = new Set(state.completedSeasonsMap?.get(title.id) || []);
  const rows = seasons
    .map((s) => {
      const sn = s.season_number;
      const checked = completed.has(sn);
      return `<label class="series-season-complete-row">
        <span class="series-season-complete-body">
          <span class="series-season-complete-text">
            <span class="series-seasons-num">S${Number(sn)}</span>
            <span class="series-season-complete-name">${escapeHtml(s.name)}</span>
          </span>
          <span class="series-season-complete-ep">${s.episode_count}</span>
        </span>
        <input type="checkbox" data-season-complete data-season-number="${sn}" data-title-id="${title.id}" ${checked ? "checked" : ""} />
      </label>`;
    })
    .join("");
  return `
    <div class="series-completed-block meta-grid-full">
      <div class="series-completed-heading">${escapeHtml(t("completedSeasonsHeading"))}</div>
      <p class="subtle series-completed-hint">${escapeHtml(t("completedSeasonsHint"))}</p>
      <div class="series-completed-list" data-completed-seasons-root>${rows}</div>
    </div>`;
}

function seriesSeasonsSection({ title, t }) {
  const seasonsValue =
    Number.isFinite(Number(title.seasons_count)) && Number(title.seasons_count) > 0
      ? String(title.seasons_count)
      : "–";
  const episodesValue =
    Number.isFinite(Number(title.episodes_count)) && Number(title.episodes_count) > 0
      ? String(title.episodes_count)
      : "–";
  const hasSeriesCounts = seasonsValue !== "–" || episodesValue !== "–";
  const seasonsList = Array.isArray(title.seasons) ? title.seasons : [];
  if (!seasonsList.length) {
    return `
      <div class="series-counts-row meta-grid-full">
        <strong>${t("seasons")}:</strong> ${seasonsValue} · <strong>${t("episodes")}:</strong> ${episodesValue}
        ${hasSeriesCounts ? "" : `<span class="subtle series-counts-fallback">(${t("metadataPending")})</span>`}
      </div>`;
  }
  const items = seasonsList
    .map(
      (s) => `
    <div class="series-seasons-item" role="option">
      <span class="series-seasons-name">
        <span class="series-seasons-num" aria-hidden="true">S${Number(s.season_number)}</span>
        <span class="series-seasons-title">${escapeHtml(s.name)}</span>
      </span>
      <span class="series-seasons-ep">${s.episode_count}</span>
    </div>`
    )
    .join("");
  return `
    <div class="series-seasons-wrap meta-grid-full">
      <button type="button" id="series-seasons-btn" class="series-seasons-trigger" aria-expanded="false" aria-haspopup="listbox">
        <span><strong>${t("seasons")}:</strong> ${seasonsValue} · <strong>${t("episodes")}:</strong> ${episodesValue}</span>
        <span class="series-seasons-chevron" aria-hidden="true">▾</span>
      </button>
      <div id="series-seasons-menu" class="series-seasons-menu" hidden role="listbox">${items}</div>
    </div>`;
}

function seriesProgressSection({ title, state, t }) {
  const totalEp =
    Number.isFinite(Number(title.episodes_count)) && Number(title.episodes_count) > 0
      ? Math.floor(Number(title.episodes_count))
      : 0;
  if (totalEp <= 0) {
    return `<div class="series-progress-placeholder meta-grid-full"><span class="subtle">${t("metadataPending")}</span></div>`;
  }
  const ep = getSeriesEpisodeProgressEp(title, state);
  const pct = totalEp > 0 ? Math.min(100, (ep / totalEp) * 100) : 0;
  if (state.publicUsername) {
    return `
      <div class="series-progress-block meta-grid-full">
        <div class="series-progress-label-row"><strong>${t("progress")}:</strong> <span>${ep} / ${totalEp}</span></div>
        <div class="series-progress-track"><div class="series-progress-fill" style="width:${pct}%"></div></div>
      </div>`;
  }
  return `
    <div class="series-progress-block meta-grid-full">
      <div class="series-progress-label-row">
        <strong>${t("progress")}:</strong>
        <span class="series-progress-input-wrap">
          <input type="number" id="series-episodes-input" min="0" max="${totalEp}" value="${ep}" inputmode="numeric" class="series-episodes-input" data-title-id="${title.id}" data-total="${totalEp}" aria-label="${escapeHtml(t("progress"))}" />
          <span class="series-progress-total">/ ${totalEp}</span>
        </span>
      </div>
      <div class="series-progress-track" aria-hidden="true"><div id="series-progress-fill" class="series-progress-fill" style="width:${pct}%"></div></div>
    </div>`;
}

function normalizeProvidersSnapshot(value) {
  const src = value && typeof value === "object" ? value : {};
  const legacyProviders = [
    ...(Array.isArray(src.flatrate) ? src.flatrate : []),
    ...(Array.isArray(src.rent_buy) ? src.rent_buy : []),
  ];
  const baseProviders = Array.isArray(src.providers) ? src.providers : legacyProviders;
  const dedup = new Set();
  const providers = baseProviders
    .filter((provider) => String(provider?.logo_path || "").trim())
    .filter((provider) => {
      const id = Number(provider?.provider_id);
      if (!Number.isFinite(id) || dedup.has(id)) return false;
      dedup.add(id);
      return true;
    });
  return {
    country: String(src.country || "AR").toUpperCase(),
    source: String(src.source || "none"),
    providers,
  };
}

function providersTemplate({ providersSnapshot }) {
  return `
    <div class="providers-wrap">
      ${providersSnapshot.providers.map((provider) => providerLogoTemplate(provider)).join("")}
    </div>
  `;
}

function providerLogoTemplate(provider) {
  const path = String(provider?.logo_path || "").trim();
  if (!path) return "";
  const name = escapeHtml(String(provider?.provider_name || "Provider"));
  return `
    <img
      class="provider-logo"
      src="https://image.tmdb.org/t/p/w185${path}"
      srcset="https://image.tmdb.org/t/p/w185${path} 1x, https://image.tmdb.org/t/p/w300${path} 2x"
      alt="${name}"
      title="${name}"
      loading="lazy"
      decoding="async"
    />
  `;
}


function resolveLocalizedOverview(title, lang) {
  const localized = title?.overview_i18n;
  if (localized && typeof localized === "object") {
    const preferred = lang?.startsWith("es") ? "es" : "en";
    const byPreferred = String(localized[preferred] || "").trim();
    if (byPreferred) return byPreferred;
    const byEnglish = String(localized.en || "").trim();
    if (byEnglish) return byEnglish;
  }
  return String(title?.overview || "").trim();
}

export function appTemplate({ state, t }) {
  const email = state.session?.user?.email ?? "";
  const isPublic = Boolean(state.publicUsername);
  const profile = state.profile || { username: "", is_public: false };
  const isAdmin = String(email || "").trim().toLowerCase() === "valenferraro8@gmail.com";
  const shareLink = profile.username ? `${window.location.origin}${window.location.pathname}?u=${encodeURIComponent(profile.username)}` : "";
  const displayName = String(profile.username || (email ? email.split("@")[0] : state.publicUsername || "user")).trim();
  const avatarInitials = getAvatarInitials(displayName || email || "U");
  const avatarUrl = String(profile.avatar_url || "").trim();
  const bannerUrl = String(profile.banner_url || "").trim();
  const bioText = String(profile.bio || "").trim();
  const avatarPosX = Number.isFinite(Number(profile.avatar_pos_x)) ? Number(profile.avatar_pos_x) : 50;
  const avatarPosY = Number.isFinite(Number(profile.avatar_pos_y)) ? Number(profile.avatar_pos_y) : 50;
  const avatarZoom = Number.isFinite(Number(profile.avatar_zoom)) ? Number(profile.avatar_zoom) : 1;
  const bannerPosX = Number.isFinite(Number(profile.banner_pos_x)) ? Number(profile.banner_pos_x) : 50;
  const bannerPosY = Number.isFinite(Number(profile.banner_pos_y)) ? Number(profile.banner_pos_y) : 50;
  const bannerZoom = Number.isFinite(Number(profile.banner_zoom)) ? Number(profile.banner_zoom) : 1;
  const syncLabel = isAdmin && state.latestSync
    ? `${t("latestSync")}: ${state.latestSync.source} · ${new Date(state.latestSync.started_at).toLocaleString(state.lang)}`
    : "";

  return `
    <nav class="app-navbar">
      <div class="app-navbar-inner">
        <h1 class="app-brand">${t("appTitle")}</h1>
        <div class="right navbar-controls">
          <div class="lang-wrap">
            <label for="lang-select-app">${t("language")}</label>
            <select id="lang-select-app" data-lang-select>
              <option value="es" ${state.lang === "es" ? "selected" : ""}>Español</option>
              <option value="en" ${state.lang === "en" ? "selected" : ""}>English</option>
            </select>
          </div>
          ${!isPublic ? `<button id="toggle-profile-settings-btn" class="secondary outline-btn">${state.showProfileSettings ? t("hideProfileSettings") : t("showProfileSettings")}</button>` : ""}
          ${!isPublic ? `<button id="toggle-top-tiers-btn" class="secondary outline-btn">${state.showTopTiers ? t("hideTopTiers") : t("showTopTiers")}</button>` : ""}
          ${isPublic ? `<a class="btn-link" href="${window.location.pathname}">${t("backToMyApp")}</a>` : `<span class="subtle navbar-email">${escapeHtml(email)}</span>`}
          ${!isPublic ? `<button id="logout-btn" class="secondary">${t("logout")}</button>` : ""}
        </div>
      </div>
    </nav>
    <main class="screen app-content">
      ${isPublic ? `<p class="subtle">${t("viewingProfile")}: @${escapeHtml(state.publicUsername)}</p>` : ""}
      ${syncLabel ? `<p class="subtle nav-sync-line">${escapeHtml(syncLabel)}</p>` : ""}
      ${socialProfileTemplate({
        state, t, displayName, avatarInitials, email, avatarUrl, bannerUrl,
        avatarPosX, avatarPosY, avatarZoom, bannerPosX, bannerPosY, bannerZoom,
      })}

      ${!isPublic && state.showProfileSettings ? `
        <section class="panel profile-panel">
          <h2>${t("profileSettings")}</h2>
          <div class="profile-grid">
            <div class="profile-media-actions">
              <button id="change-avatar-btn" type="button" class="secondary outline-btn">${t("changeProfilePhoto")}</button>
              <button id="change-banner-btn" type="button" class="secondary outline-btn">${t("changeBanner")}</button>
            </div>
            <input id="avatar-file-input" type="file" accept="image/*" class="hidden-file-input" />
            <input id="banner-file-input" type="file" accept="image/*" class="hidden-file-input" />
            <input id="avatar-url-input" type="hidden" value="${escapeHtml(avatarUrl)}" />
            <input id="banner-url-input" type="hidden" value="${escapeHtml(bannerUrl)}" />
            <div class="media-adjust-grid">
              <label>${t("bannerAdjustX")}
                <input id="banner-pos-x-input" type="range" min="0" max="100" step="1" value="${bannerPosX}" />
              </label>
              <label>${t("bannerAdjustY")}
                <input id="banner-pos-y-input" type="range" min="0" max="100" step="1" value="${bannerPosY}" />
              </label>
              <label>${t("bannerAdjustZoom")}
                <input id="banner-zoom-input" type="range" min="1" max="2" step="0.01" value="${bannerZoom}" />
              </label>
              <label>${t("avatarAdjustX")}
                <input id="avatar-pos-x-input" type="range" min="0" max="100" step="1" value="${avatarPosX}" />
              </label>
              <label>${t("avatarAdjustY")}
                <input id="avatar-pos-y-input" type="range" min="0" max="100" step="1" value="${avatarPosY}" />
              </label>
              <label>${t("avatarAdjustZoom")}
                <input id="avatar-zoom-input" type="range" min="1" max="2" step="0.01" value="${avatarZoom}" />
              </label>
            </div>
            <label class="username-label">${t("username")}
              <div class="username-field">
                <span class="edit-icon" aria-hidden="true">✎</span>
                <input id="username-input" type="text" value="${escapeHtml(profile.username || "")}" placeholder="valentin" />
              </div>
            </label>
            <label class="bio-label">${t("bio")}
              <textarea id="bio-input" rows="3" maxlength="280" placeholder="${escapeHtml(t("bio"))}">${escapeHtml(bioText)}</textarea>
            </label>
            <label class="inline-check">
              <input id="public-toggle" type="checkbox" ${profile.is_public ? "checked" : ""} />
              ${t("publicProfile")}
            </label>
            <div class="profile-actions-row">
              <button id="save-profile-btn">${t("saveProfile")}</button>
              <button id="share-profile-btn" class="secondary share-profile-btn" ${shareLink ? "" : "disabled"} data-link="${escapeHtml(shareLink)}">
                <span class="share-icon" aria-hidden="true">🔗</span>${t("shareProfile")}
              </button>
            </div>
          </div>
          <p id="profile-msg" class="subtle"></p>
        </section>
      ` : ""}

      <section class="panel toolbar">
        <div class="row toolbar-row toolbar-primary">
          <div class="segmented segmented-lists" role="tablist" aria-label="List type">
            <button class="chip ${state.listId === "imdb_top_250_movies" ? "active" : ""}" data-list="imdb_top_250_movies">${t("listMovies")}</button>
            <button class="chip ${state.listId === "imdb_top_100_series" ? "active" : ""}" data-list="imdb_top_100_series">${t("listSeries")}</button>
          </div>
          <div class="toolbar-search-wrap">
            <input id="search-input" type="search" placeholder="${t("searchPlaceholder")}" value="${escapeHtml(state.query)}" />
            <select id="genre-select" class="genre-select">
              <option value="all" ${state.selectedGenre === "all" ? "selected" : ""}>${t("allGenres")}</option>
              ${(state.availableGenres || []).map((genre) => `
                <option value="${escapeHtml(genre)}" ${state.selectedGenre === genre ? "selected" : ""}>${escapeHtml(genre)}</option>
              `).join("")}
            </select>
          </div>
        </div>
        <div class="row toolbar-row toolbar-filters">
          <div class="segmented segmented-filters" role="tablist" aria-label="Watch filter">
            <button class="chip ${state.filter === "all" ? "active" : ""}" data-filter="all">${t("filterAll")}</button>
            <button class="chip ${state.filter === "unwatched" ? "active" : ""}" data-filter="unwatched">${t("filterUnwatched")}</button>
            <button class="chip ${state.filter === "watched" ? "active" : ""}" data-filter="watched">${t("filterWatched")}</button>
          </div>
          <select id="sort-select">
            <option value="rank-asc" ${state.sort === "rank-asc" ? "selected" : ""}>${t("sortRankAsc")}</option>
            <option value="rank-desc" ${state.sort === "rank-desc" ? "selected" : ""}>${t("sortRankDesc")}</option>
            <option value="year-desc" ${state.sort === "year-desc" ? "selected" : ""}>${t("sortYearDesc")}</option>
            <option value="year-asc" ${state.sort === "year-asc" ? "selected" : ""}>${t("sortYearAsc")}</option>
            <option value="title-asc" ${state.sort === "title-asc" ? "selected" : ""}>${t("sortTitleAsc")}</option>
            <option value="rating-desc" ${state.sort === "rating-desc" ? "selected" : ""}>${t("sortRatingDesc")}</option>
          </select>
        </div>
        ${peopleFilterSection({ state, t })}
        ${state.loading ? `<p class="subtle status-line">${t("loadingList")}</p>` : ""}
        ${state.errorMessage ? `<p class="error-line">${escapeHtml(state.errorMessage)}</p>` : ""}
        <p id="stats-line" class="subtle"></p>
        <div class="progress-track" aria-hidden="true">
          <div id="progress-fill" class="progress-fill"></div>
        </div>
      </section>

      ${state.publicUsername || !state.showTopTiers ? "" : `
        <section id="top-tiers-root">
          ${topTiersTemplate({ state, t })}
        </section>
      `}

      <section id="grid" class="grid ${state.loading ? "loading" : ""} ${state.selectedPeople?.length ? "grid-filtered" : ""}"></section>
      <div id="detail-modal-root">${detailModalTemplate({ state, t })}</div>
      <div id="activity-comments-modal-root">${activityCommentsModalTemplate({ state, t })}</div>
      <div id="toast" class="toast ${state.toast ? "show" : ""} ${state.toast?.type || "info"}">${escapeHtml(state.toast?.message || "")}</div>
    </main>
  `;
}

function actorInitials(name) {
  const parts = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function modalDirectorCastSection({ title, t }) {
  const director = title.director_name ? String(title.director_name).trim() : "";
  const cast = Array.isArray(title.cast_top) ? title.cast_top : [];
  if (!director && !cast.length) return "";

  const directorBlock = director
    ? `
    <div class="modal-director">
      <span class="modal-director-label">${escapeHtml(t("directedBy"))}</span>
      <p class="modal-director-name">${escapeHtml(director)}</p>
    </div>`
    : "";

  const castItems = cast
    .slice(0, 4)
    .map((actor) => {
      const name = actor.name || "";
      const path = actor.profile_path;
      const inner = path
        ? `<img class="modal-cast-avatar-img" src="https://image.tmdb.org/t/p/w185${path}" alt="" loading="lazy" />`
        : `<span class="modal-cast-avatar-fallback">${escapeHtml(actorInitials(name))}</span>`;
      return `
      <div class="modal-cast-member modal-cast-member--card" role="group" tabindex="0" title="${escapeHtml(name)}">
        <div class="modal-cast-avatar-wrap">
          <span class="modal-cast-tooltip" role="tooltip">${escapeHtml(name)}</span>
          <div class="modal-cast-avatar">${inner}</div>
        </div>
        <span class="modal-cast-name">${escapeHtml(name)}</span>
      </div>`;
    })
    .join("");

  const castBlock = castItems
    ? `
    <div class="modal-cast">
      <span class="modal-cast-label">${escapeHtml(t("principalCast"))}</span>
      <div class="modal-cast-grid">${castItems}</div>
    </div>`
    : "";

  return `<div class="modal-media-below">${directorBlock}${castBlock}</div>`;
}

export function detailModalTemplate({ state, t }) {
  const title = state.titles.find((x) => x.id === state.selectedTitleId);
  if (!title) return "";
  const localizedTitle = resolveLocalizedTitle(title, state.lang);

  const watched = Boolean(state.watchedMap.get(title.id));
  const personalRating10 = Number(state.personalRatingMap?.get(title.id));
  const personalNote = String(state.personalNoteMap?.get(title.id) || "").trim();
  const personalRating5 = Number.isFinite(personalRating10) ? Math.max(0, Math.min(5, personalRating10 / 2)) : 0;
  const ratingSaveState = state.ratingSaveStateByTitle?.get(title.id) || "";
  const noteSaveState = state.noteSaveStateByTitle?.get(title.id) || "";
  const rating = title.vote_average ? Number(title.vote_average).toFixed(1) : "–";
  const modalRatingStars = starRatingTemplate(title.vote_average, "modal");
  const votes = title.vote_count ? new Intl.NumberFormat(state.lang).format(title.vote_count) : "–";
  const genres = Array.isArray(title.genres) && title.genres.length ? title.genres.join(", ") : "–";
  const isSeries = title.title_type === "series";
  const runtime = title.runtime_minutes ? `${title.runtime_minutes} min` : "–";
  const runtimeLabel = isSeries ? t("avgEpisodeDuration") : t("duration");
  const seriesStatus = isSeries ? resolveSeriesStatusLabel(title.series_status, t) : null;
  const seriesStatusClass = isSeries ? resolveSeriesStatusClass(title.series_status) : "";
  const providersSnapshot = normalizeProvidersSnapshot(title.watch_providers_ar || title.watch_providers);
  const hasProviders = providersSnapshot.providers.length > 0;
  const trailerYoutubeKey = String(title.trailer_youtube_key || title.trailer_key || "").trim();
  const overview = resolveLocalizedOverview(title, state.lang) || t("noOverview");
  const hasLongOverview = overview.length > 200;
  const sourceKey = title.metadata_source === "wikipedia"
    ? "sourceWikipedia"
    : title.metadata_source === "imdb"
      ? "sourceImdb"
    : title.metadata_source === "omdb"
      ? "sourceOmdb"
    : title.metadata_source === "tmdb"
      ? "sourceTmdb"
      : title.overview
        ? "sourceDatabase"
        : "";
  const imdbUrl = title.imdb_id?.startsWith("tt") ? `https://www.imdb.com/title/${title.imdb_id}/` : null;
  const tmdbPath = title.title_type === "movie" ? "movie" : "tv";
  const tmdbUrl = title.tmdb_id ? `https://www.themoviedb.org/${tmdbPath}/${title.tmdb_id}` : null;
  const backdropStyle = title.backdrop_path
    ? `style="--modal-backdrop:url('https://image.tmdb.org/t/p/original${title.backdrop_path}');"`
    : "";
  const posterBlock = title.poster_path
    ? `<img class="modal-poster" src="https://image.tmdb.org/t/p/w342${title.poster_path}" alt="${escapeHtml(localizedTitle)}" loading="lazy" />`
    : `<div class="modal-poster placeholder">${escapeHtml(localizedTitle)}</div>`;

  return `
    <div class="modal-backdrop" id="detail-modal-backdrop">
      <section class="modal-card cinematic-modal" ${backdropStyle} aria-busy="${state.detailLoading ? "true" : "false"}">
        <button type="button" class="close-btn" id="close-modal-btn" aria-label="${t("close")}">×</button>
        <div class="modal-scroll-fade top" aria-hidden="true"></div>
        <div class="modal-scroll-fade bottom" aria-hidden="true"></div>
        <div class="modal-layout">
          <div class="modal-media">
            ${posterBlock}
            ${modalDirectorCastSection({ title, t })}
          </div>
          <div class="modal-content">
            <h2>${escapeHtml(localizedTitle)} ${title.release_year ? `(${title.release_year})` : ""}</h2>
            <p class="subtle">IMDb ID: ${escapeHtml(title.imdb_id || "-")}</p>
            ${sourceKey ? `<p class="subtle"><span class="source-badge">${t("source")}: ${t(sourceKey)}</span></p>` : ""}
            <div class="meta-grid">
              <div><strong>Rating:</strong> ${rating} (${votes} ${t("votes")})</div>
              <div class="rating-stars-inline">${modalRatingStars}</div>
              <div><strong>${t("genres")}:</strong> ${escapeHtml(genres)}</div>
              <div><strong>${runtimeLabel}:</strong> ${runtime}</div>
              <div class="streaming-row">
                <strong>${t("availableOn")}:</strong>
                ${hasProviders ? providersTemplate({ providersSnapshot }) : `<span class="subtle">${t("noLocalPlatforms")}</span>`}
              </div>
              ${!isSeries ? `<div><strong>${t("watched")}:</strong> ${watched ? t("watched") : t("notWatched")}</div>` : ""}
              ${isSeries ? seriesProgressSection({ title, state, t }) : ""}
              ${isSeries ? seriesCompletedSeasonsSection({ title, state, t }) : ""}
              ${isSeries ? seriesSeasonsSection({ title, t }) : ""}
              ${isSeries ? `
                <div class="series-status-row meta-grid-full">
                  <strong>${t("seriesStatus")}:</strong>
                  <span class="series-status-badge ${seriesStatusClass}">${escapeHtml(seriesStatus || "–")}</span>
                </div>
              ` : ""}
            </div>
            <h3>${t("overview")}</h3>
            <div class="overview-wrap ${state.overviewExpanded ? "is-expanded" : ""}">
              <p class="overview-text">${escapeHtml(overview)}</p>
              <div class="overview-fade" aria-hidden="true"></div>
            </div>
            ${hasLongOverview ? `<button type="button" id="toggle-overview-btn" class="secondary overview-toggle">${state.overviewExpanded ? t("viewLess") : t("viewMore")}</button>` : ""}
            ${!state.publicUsername && watched ? personalRatingTemplate({ titleId: title.id, value5: personalRating5, saved10: personalRating10, saveState: ratingSaveState, t }) : ""}
            ${!state.publicUsername && watched ? personalNoteTemplate({ titleId: title.id, savedNote: personalNote, saveState: noteSaveState, t }) : ""}
            <div class="trailer-section">
              <h3>${t("trailer")}</h3>
              ${trailerYoutubeKey
                ? `
                  <div class="trailer-embed-wrap">
                    <iframe
                      class="trailer-embed"
                      src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(trailerYoutubeKey)}"
                      title="${escapeHtml(`${localizedTitle} trailer`)}"
                      loading="lazy"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowfullscreen
                    ></iframe>
                  </div>
                `
                : `<p class="subtle">${t("noTrailerAvailable")}</p>`
              }
            </div>
            <div class="row modal-actions">
              ${!state.publicUsername ? `<button type="button" id="toggle-modal-watch" class="${state.justWatchedIds?.has(title.id) ? "celebrate" : ""}" data-title-id="${title.id}">${watched ? t("unmarkVisible") : t("markVisible")}</button>` : ""}
              ${imdbUrl ? `<a class="btn-link" target="_blank" rel="noreferrer" href="${imdbUrl}">${t("openImdb")}</a>` : ""}
              ${tmdbUrl ? `<a class="btn-link" target="_blank" rel="noreferrer" href="${tmdbUrl}">${t("openTmdb")}</a>` : ""}
            </div>
          </div>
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
    const localizedTitle = resolveLocalizedTitle(item, state.lang);
    const watched = Boolean(state.watchedMap.get(item.id));
    const justWatched = Boolean(state.justWatchedIds?.has(item.id));
    const rating = item.vote_average ? Number(item.vote_average).toFixed(1) : "-";
    const hasVote = item.vote_average != null && Number.isFinite(Number(item.vote_average));
    const scoreStarSuffix = hasVote ? RATING_BADGE_STAR_SVG : "";
    const cardRatingStars = starRatingTemplate(item.vote_average, "card");
    const watchLabel = watched ? `${t("watched")} ✓` : t("notWatched");
    const poster = item.poster_path
      ? `<img class="card-poster ${watched ? "is-watched" : ""}" src="https://image.tmdb.org/t/p/w342${item.poster_path}" alt="${escapeHtml(localizedTitle)}" loading="lazy" />`
      : `<div class="placeholder">${escapeHtml(localizedTitle)}</div>`;
    return `
      <article class="card ${watched ? "is-watched" : ""} ${justWatched ? "just-watched" : ""}">
        <button type="button" class="card-open" data-title-id="${item.id}">
          ${poster}
          <span class="rank">#${item.rank}</span>
          <span class="rating">
            <span class="rating-badge-inner">
              <span class="rating-badge-score">${rating}</span>${scoreStarSuffix}
            </span>
          </span>
        </button>
        <div class="meta">
          <strong>${escapeHtml(localizedTitle)}</strong>
          <span>${item.release_year || "-"}</span>
          <div class="card-rating-line">
            <span class="rating-number">${rating}</span>
            ${cardRatingStars}
          </div>
        </div>
        ${state.publicUsername ? "" : `<button type="button" class="watch-toggle ${watched ? "is-watched" : "is-pending"} ${justWatched ? "celebrate" : ""}" data-title-id="${item.id}">${watchLabel}</button>`}
      </article>
    `;
  }).join("");
}

function starRatingTemplate(voteAverage, variant = "card") {
  const numeric = Number(voteAverage);
  const safe = Number.isFinite(numeric) ? Math.max(0, Math.min(10, numeric)) : 0;
  const starsRounded = Math.round((safe / 2) * 2) / 2; // 0..5 in 0.5 steps
  const label = Number.isFinite(numeric) ? `${numeric.toFixed(1)} / 10` : "No rating";
  const stars = [];
  for (let i = 1; i <= 5; i += 1) {
    if (starsRounded >= i) {
      stars.push(`<span class="star-char full" aria-hidden="true">★</span>`);
    } else if (starsRounded >= i - 0.5) {
      stars.push(`<span class="star-char half" aria-hidden="true">★</span>`);
    } else {
      stars.push(`<span class="star-char star-empty" aria-hidden="true">★</span>`);
    }
  }
  return `
    <span class="star-rating ${variant}" aria-label="${label}">
      ${stars.join("")}
    </span>
  `;
}
