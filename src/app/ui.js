import { escapeHtml } from "./utils";
import { profileAvatarTemplate } from "./profileAvatar";
import { isAdminEmail } from "./admin";
import {
  getTotalEpisodesForSeries,
  progressTitleKey,
  regularSeasonsList,
  seasonRowIndex,
  stripSeasonZeroSeasons,
  sumEpisodesForCompletedSeasons,
  catalogListMaxRank,
  getFullSeriesProgressForMarkWatched,
  countWatchedFromGranular,
} from "./catalog";

const RATING_BADGE_STAR_SVG = `<span class="rating-badge-star" aria-hidden="true"><svg class="rating-badge-star-icon" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" focusable="false"><path fill="currentColor" d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2l-2.81 6.63L2 9.24l5.46 4.73L5.82 21z"/></svg></span>`;

const NAV_SYNC_ICON_VISIBLE = `<svg class="nav-sync-svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
const NAV_SYNC_ICON_HIDDEN = `<svg class="nav-sync-svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;

function appBrandHomeHref() {
  try {
    const u = new URL(window.location.href);
    u.search = "";
    u.hash = "";
    return u.pathname || "/";
  } catch {
    return "/";
  }
}

/** Marca en tres partes + enlace al inicio (equivalente a Tailwind: sans, tracking-tight, jerarquía de peso/color). */
export function appBrandMarkup({ t, variant = "", linkId = "" }) {
  const href = appBrandHomeHref();
  const variantClass = variant ? ` ${variant}` : "";
  const idAttr = linkId ? ` id="${escapeHtml(linkId)}"` : "";
  return `<a href="${escapeHtml(href)}"${idAttr} class="app-brand-link${variantClass}" aria-label="${escapeHtml(t("appTitle"))}">
      <span class="app-brand-part app-brand-part--imdb">${escapeHtml(t("appTitlePart1"))}</span>
      <span class="app-brand-part app-brand-part--tracker">${escapeHtml(t("appTitlePart2"))}</span>
      <span class="app-brand-part app-brand-part--social"><span class="app-brand-social-text">${escapeHtml(t("appTitlePart3"))}</span><span class="app-brand-dot" aria-hidden="true">.</span></span>
    </a>`;
}

/** Tiempo relativo en pasado (último sync admin); tooltip con fecha absoluta en `syncTitle`. */
function formatRelativePastIso(iso, lang) {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "";
  const loc = lang?.startsWith("es") ? "es" : "en";
  const rtf = new Intl.RelativeTimeFormat(loc, { numeric: "auto" });
  const diffSec = Math.round((Date.now() - then) / 1000);
  if (diffSec < 45) return lang?.startsWith("es") ? "hace un momento" : "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return rtf.format(-diffMin, "minute");
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return rtf.format(-diffHr, "hour");
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return rtf.format(-diffDay, "day");
  const diffWeek = Math.floor(diffDay / 7);
  if (diffWeek < 8) return rtf.format(-diffWeek, "week");
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return rtf.format(-diffMonth, "month");
  const diffYear = Math.floor(diffDay / 365);
  return rtf.format(-diffYear, "year");
}

function navSyncRowMarkup({ state, t, syncLabel, syncTitle }) {
  const hidden = Boolean(state.navSyncHidden);
  const label = hidden ? t("toggleNavSyncShow") : t("toggleNavSyncHide");
  const icon = hidden ? NAV_SYNC_ICON_HIDDEN : NAV_SYNC_ICON_VISIBLE;
  const titleAttr = syncTitle ? ` title="${escapeHtml(syncTitle)}"` : "";
  return `
    <div class="nav-sync-row">
      <button type="button" id="toggle-nav-sync-visibility" class="nav-sync-toggle" aria-label="${escapeHtml(label)}" aria-pressed="${hidden ? "true" : "false"}">
        ${icon}
      </button>
      <p class="subtle nav-sync-line${hidden ? " nav-sync-line--hidden" : ""}"${titleAttr}>${escapeHtml(syncLabel)}</p>
    </div>`;
}

function adminSyncProgressMarkup({ state }) {
  if (!state.adminSyncRunning) return "";
  const pct = Math.max(0, Math.min(100, Number(state.adminSyncProgressPct) || 0));
  const text = String(state.adminSyncProgressText || "").trim();
  return `
    <div class="admin-sync-progress" role="status" aria-live="polite" aria-label="${escapeHtml(text || `${pct}%`)}">
      <div class="admin-sync-progress-top">
        <span class="admin-sync-progress-label">${escapeHtml(text || "Sync in progress")}</span>
        <span class="admin-sync-progress-pct">${pct}%</span>
      </div>
      <div class="admin-sync-progress-track">
        <div class="admin-sync-progress-fill" style="width:${pct}%"></div>
      </div>
    </div>
  `;
}

function peopleFilterChipAvatar(person) {
  if (person.profile_path) {
    const initials = String(person.name || "?")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase();
    return `<img class="people-filter-chip-img" src="https://image.tmdb.org/t/p/w185${person.profile_path}" alt="" loading="lazy" data-img-fallback-class="people-filter-chip-fallback" data-img-fallback-text="${escapeHtml(initials || "?")}" />`;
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
          ${(state.selectedPeople || []).length >= 2 ? `<p class="subtle people-filter-multi-hint" id="people-filter-multi-hint">${escapeHtml(t("peopleFilterMultiAnd"))}</p>` : ""}
          ${state.creditsBackfill?.active ? `<p class="subtle credits-backfill-line" id="credits-backfill-status" aria-live="polite">${escapeHtml(t("creditsBackfillProgress", { done: state.creditsBackfill.done, total: state.creditsBackfill.total }))}</p>` : ""}
        </div>`;
}

export function authSessionCheckTemplate({ t }) {
  return `
    <main class="auth-screen">
      <div class="auth-screen__noise" aria-hidden="true"></div>
      <div class="auth-screen__inner">
        <section class="auth-card auth-card--session-check" aria-busy="true">
          <p class="auth-session-check__text">${t("authCheckingSession")}</p>
        </section>
      </div>
    </main>
  `;
}

const googleIconSvg = `
  <svg class="auth-btn-google__icon" width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#FFC107" d="M43.611 20.083H42V20H24v8h11.303C33.42 32.58 29.288 36 24 36c-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.047 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z"/>
    <path fill="#FF3D00" d="m6.306 14.691 6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.047 6.053 29.268 4 24 4 16.318 4 9.656 8.337 6.306 14.691z"/>
    <path fill="#4CAF50" d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238A11.91 11.91 0 0 1 24 36c-5.202 0-9.619-3.317-11.283-7.946l-6.522 5.025C9.505 39.556 16.227 44 24 44z"/>
    <path fill="#1976D2" d="M43.611 20.083H42V20H24v8h11.303a12.04 12.04 0 0 1-4.087 5.571l.003-.002 6.19 5.238C36.037 39.795 44 34 44 24c0-1.341-.138-2.65-.389-3.917z"/>
  </svg>
`;

export function authTemplate({ state, t }) {
  return `
    <main class="auth-screen">
      <div class="auth-screen__noise" aria-hidden="true"></div>
      <div class="auth-screen__inner">
        <section class="auth-card">
          <header class="auth-card__header">
            <div>
              <h1 class="app-brand-heading app-brand-heading--auth">${appBrandMarkup({ t, variant: "app-brand-link--auth" })}</h1>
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
          <button type="button" class="auth-btn auth-btn--google" id="auth-google-btn">
            ${googleIconSvg}
            <span>${t("continueWithGoogle")}</span>
          </button>
          <div class="auth-or-divider" role="presentation">
            <div class="auth-or-divider__line" aria-hidden="true"></div>
            <div class="auth-or-divider__label">
              <span>${t("orContinueWithEmail")}</span>
            </div>
          </div>
          <form id="auth-form" class="auth-form" novalidate>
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
            <div class="auth-forgot-row">
              <button type="button" class="auth-forgot-link" id="auth-forgot-link">${t("forgotPassword")}</button>
            </div>
            <div id="auth-msg" class="auth-feedback" role="status" aria-live="polite"></div>
            <div class="auth-actions">
              <button type="button" class="auth-btn auth-btn--primary" id="auth-btn-login" data-mode="login">${t("login")}</button>
              <button type="button" class="auth-btn auth-btn--ghost" id="auth-btn-signup" data-mode="signup">${t("signup")}</button>
            </div>
          </form>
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
      <section class="activity-comments-modal" role="dialog" aria-modal="true" aria-labelledby="activity-comments-heading">
        <button type="button" class="close-btn activity-comments-close" id="activity-comments-close-btn" aria-label="${t("close")}">×</button>
        <h3 id="activity-comments-heading">${t("commentsTitle")}${localizedTitle ? ` · ${escapeHtml(localizedTitle)}` : ""}</h3>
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

function publicProfileHref(username) {
  const u = String(username || "").trim();
  if (!u) return "#";
  try {
    const url = new URL(window.location.href);
    url.searchParams.set("u", u);
    return `${url.pathname}${url.search}`;
  } catch {
    return `?u=${encodeURIComponent(u)}`;
  }
}

function socialDiscoverySection({ state, t }) {
  const iconEyeOpen = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="social-panel-visibility-icon" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
  const iconEyeOff = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="social-panel-visibility-icon" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;

  if (!state.showSocialPanel) {
    return `
    <section class="panel social-discovery-panel social-discovery-panel--collapsed" aria-label="${escapeHtml(t("socialSectionTitle"))}">
      <div class="social-discovery-collapsed-row">
        <span class="subtle social-discovery-collapsed-hint">${escapeHtml(t("socialPanelCollapsedHint"))}</span>
        <button type="button" class="social-panel-visibility-btn" data-social-panel-toggle aria-label="${escapeHtml(t("socialPanelShow"))}" title="${escapeHtml(t("socialPanelShow"))}">
          ${iconEyeOpen}
        </button>
      </div>
    </section>`;
  }

  const following = Array.isArray(state.followingProfiles) ? state.followingProfiles : [];
  const loading = Boolean(state.socialSearchLoading);
  const results = state.socialSearchResults;
  const q = String(state.socialSearchQuery || "");
  const resultRows =
    Array.isArray(results) && results.length
      ? results
          .map((row) => {
            const un = String(row.username || "").trim();
            if (!un) return "";
            const myId = state.session?.user?.id;
            const isSelf = myId && row.id === myId;
            const isF = state.followingIds && typeof state.followingIds.has === "function" && state.followingIds.has(row.id);
            const bio = row.bio ? String(row.bio).trim() : "";
            return `
            <li class="social-search-result">
              <div class="social-search-result-main">
                <span class="social-search-result-name">@${escapeHtml(un)}</span>
                ${bio ? `<span class="social-search-result-bio subtle">${escapeHtml(bio)}</span>` : ""}
              </div>
              <div class="social-search-result-actions">
                <a class="btn-link social-open-profile-link" href="${escapeHtml(publicProfileHref(un))}">${escapeHtml(t("socialViewProfile"))}</a>
                ${
                  isSelf
                    ? ""
                    : `<button type="button" class="secondary outline-btn social-follow-btn" data-follow-toggle data-user-id="${escapeHtml(String(row.id))}" aria-pressed="${isF ? "true" : "false"}">${escapeHtml(isF ? t("socialUnfollow") : t("socialFollow"))}</button>`
                }
              </div>
            </li>`;
          })
          .join("")
      : "";

  const followingRows = following
    .map((p) => {
      const un = String(p.username || "").trim();
      if (!un) return "";
      return `
      <li class="social-following-item">
        <a class="social-following-link" href="${escapeHtml(publicProfileHref(un))}">
          <span class="social-following-name">@${escapeHtml(un)}</span>
          <span class="social-following-hint subtle">${escapeHtml(t("socialViewProfile"))}</span>
        </a>
      </li>`;
    })
    .join("");

  return `
    <section class="panel social-discovery-panel" aria-labelledby="social-discovery-heading">
      <div class="social-discovery-head">
        <h2 id="social-discovery-heading" class="social-discovery-title">${escapeHtml(t("socialSectionTitle"))}</h2>
        <button type="button" class="social-panel-visibility-btn" data-social-panel-toggle aria-label="${escapeHtml(t("socialPanelHide"))}" title="${escapeHtml(t("socialPanelHide"))}">
          ${iconEyeOff}
        </button>
      </div>
      <div class="social-discovery-search">
        <label class="social-search-label" for="social-search-input">${escapeHtml(t("socialSearchLabel"))}</label>
        <div class="social-search-row">
          <input id="social-search-input" type="search" autocomplete="off" placeholder="${escapeHtml(t("socialSearchPlaceholder"))}" value="${escapeHtml(q)}" />
          <button type="button" id="social-search-btn" class="secondary outline-btn">${escapeHtml(t("socialSearchButton"))}</button>
        </div>
      </div>
      <div class="social-discovery-results" aria-live="polite">
        ${
          loading
            ? `<p class="subtle">${escapeHtml(t("loadingList"))}</p>`
            : results === null
              ? `<p class="subtle">${escapeHtml(t("socialSearchEmpty"))}</p>`
              : Array.isArray(results) && results.length === 0
                ? `<p class="subtle">${escapeHtml(t("socialSearchNoResults"))}</p>`
                : `<ul class="social-search-results">${resultRows}</ul>`
        }
      </div>
      <div class="social-following-block">
        <h3 class="social-following-title">${escapeHtml(t("socialFollowingTitle"))}</h3>
        ${
          following.length
            ? `<ul class="social-following-list">${followingRows}</ul>`
            : `<p class="subtle">${escapeHtml(t("socialFollowingEmpty"))}</p>`
        }
      </div>
      <div class="social-following-feed-block">
        <h3 class="social-following-feed-heading">${escapeHtml(t("socialFollowingFeedTitle"))}</h3>
        ${
          state.followingFeedLoading && !(state.followingFeedItems || []).length
            ? `<p class="subtle">${escapeHtml(t("loadingList"))}</p>`
            : (state.followingFeedItems || []).length
              ? `
          <div class="activity-timeline activity-timeline--social-feed" aria-label="${escapeHtml(t("socialFollowingFeedTitle"))}">
            ${(state.followingFeedItems || [])
              .map((entry) =>
                activityItemTemplate({
                  entry: {
                    title: entry.title,
                    watchedAt: entry.watchedAt,
                    actorUsername: entry.actorUsername,
                  },
                  state,
                  t,
                  isOwnProfile: false,
                  showActor: true,
                }),
              )
              .join("")}
          </div>
          ${
            state.followingFeedHasMore
              ? `<button type="button" id="social-feed-load-more" class="secondary outline-btn social-feed-load-more" ${state.followingFeedLoading ? "disabled" : ""}>${escapeHtml(t("socialFollowingFeedLoadMore"))}</button>`
              : ""
          }`
              : `<p class="subtle">${escapeHtml(t("socialFollowingFeedEmpty"))}</p>`
        }
      </div>
    </section>
  `;
}

function socialProfileTemplate({
  state, t, displayName, avatarInitials, email, avatarUrl, bannerUrl,
  avatarPosX, avatarPosY, avatarZoom, bannerPosX, bannerPosY, bannerZoom,
}) {
  const activity = Array.isArray(state.recentActivity) ? state.recentActivity.slice(0, 3) : [];
  const showFollow = Boolean(
    state.session &&
      state.publicUsername &&
      state.publicOwnerId &&
      state.session.user?.id &&
      state.session.user.id !== state.publicOwnerId,
  );
  const isFollowing =
    showFollow &&
    state.followingIds &&
    typeof state.followingIds.has === "function" &&
    state.followingIds.has(state.publicOwnerId);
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
          ${
            state.profileFollowCounts
              ? `<p class="subtle social-profile-counts" aria-label="${escapeHtml(t("socialFollowersCount", { n: state.profileFollowCounts.followers }))}">${escapeHtml(t("socialFollowersCount", { n: state.profileFollowCounts.followers }))} · ${escapeHtml(t("socialFollowingCount", { n: state.profileFollowCounts.following }))}</p>`
              : ""
          }
        </div>
        ${
          showFollow
            ? `
        <div class="social-profile-follow">
          <button type="button" class="secondary outline-btn social-follow-btn" data-follow-toggle data-user-id="${escapeHtml(String(state.publicOwnerId))}" aria-pressed="${isFollowing ? "true" : "false"}">${escapeHtml(isFollowing ? t("socialUnfollow") : t("socialFollow"))}</button>
        </div>`
            : ""
        }
      </div>

      <div class="social-activity">
        <div class="social-activity-head">
          <h3>${t("recentActivity")}</h3>
          ${state.isOwnProfile ? `<button type="button" class="activity-ghost-toggle" data-activity-visibility-toggle>${state.isActivityVisible ? t("hideActivity") : t("showActivity")}</button>` : ""}
        </div>
        ${
          !state.isActivityVisible
            ? `
              <div class="activity-privacy-banner" role="status">
                <span class="activity-privacy-chip">${escapeHtml(t("activityPrivacyLabel"))}</span>
                <p class="activity-privacy-hint">${escapeHtml(state.isOwnProfile ? t("activityHiddenHint") : t("activityHiddenPublicHint"))}</p>
              </div>
            `
            : activity.length
            ? `
              <div class="activity-timeline" aria-label="${escapeHtml(t("recentActivity"))}">
                ${activity.map((entry) => activityItemTemplate({ entry, state, t, isOwnProfile: state.isOwnProfile })).join("")}
              </div>
            `
            : `<p class="subtle" role="status">${t("noRecentActivity")}</p>`
        }
      </div>
    </section>
  `;
}

function activityItemTemplate({ entry, state, t, isOwnProfile = false, showActor = false }) {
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
  const commentSubmitting = Boolean(state.activityCommentSubmittingIds?.has?.(titleId));
  const actorLine =
    showActor && entry.actorUsername
      ? `<p class="activity-actor subtle">@${escapeHtml(entry.actorUsername)}</p>`
      : "";
  return `
    <article class="activity-item${showActor ? " activity-item--from-feed" : ""}">
      <div class="activity-dot" aria-hidden="true"></div>
      <div class="activity-content">
        ${actorLine}
        <p class="activity-title">${escapeHtml(localizedTitle)}</p>
        <p class="subtle activity-date">${escapeHtml(whenText)}</p>
        <div class="activity-actions">
          ${isOwnProfile ? "" : `<button type="button" class="activity-btn ${liked ? "is-active" : ""}" data-activity-like="${titleId}" ${canInteract ? "" : "disabled"}>${t("like")} (${likesCount})${liked ? " ✓" : ""}</button>`}
          <button type="button" class="activity-btn activity-btn-comment" data-activity-comment-toggle="${titleId}" ${canInteract ? "" : "disabled"}>${t("comment")}${commentsCount ? ` (${commentsCount})` : ""}</button>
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
              ${commentSubmitting ? "disabled aria-busy=\"true\"" : ""}
            />
            <button type="button" class="activity-btn activity-btn-comment" data-activity-comment-submit="${titleId}" ${commentSubmitting ? "disabled" : ""}>${t("send")}</button>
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
    <section class="top-tiers-showcase panel">
      <header class="top-tiers-showcase__head">
        <h2 class="top-tiers-showcase__title">${t("topTiersTitlePremium")}</h2>
        <p class="top-tiers-showcase__subtitle">${t("topTiersSubtitle")}</p>
      </header>
      ${
        empty
          ? `<p class="subtle top-tiers-showcase__empty">${t("topTierEmpty")}</p>`
          : `
        <div class="top-tiers-groups">
          ${topTierGroupTemplate({ items: movieTiers, title: t("topTiersMoviesTitle"), state, t })}
          ${topTierGroupTemplate({ items: seriesTiers, title: t("topTiersSeriesTitle"), state, t })}
        </div>
        <div class="top-tiers-showcase__divider" aria-hidden="true"></div>
      `
      }
    </section>
  `;
}

function topTierGroupTemplate({ items, title, state, t }) {
  return `
    <div class="top-tiers-group">
      <h3 class="top-tiers-group-title">${escapeHtml(title)}</h3>
      ${
        !items.length
          ? `<p class="subtle top-tiers-group-empty">${t("topTierEmpty")}</p>`
          : `
        <div class="top-tiers-stack" role="list">
          ${items
            .map((item, idx) => {
              const localizedTitle = resolveLocalizedTitle(item, state.lang);
              const poster = item.poster_path
                ? `<img class="top-tier-poster" src="https://image.tmdb.org/t/p/w780${item.poster_path}" alt="${escapeHtml(localizedTitle)}" loading="lazy" data-img-fallback-class="top-tier-poster placeholder" data-img-fallback-text="${escapeHtml(localizedTitle)}" />`
                : `<div class="top-tier-poster placeholder">${escapeHtml(localizedTitle)}</div>`;
              return `
            <article class="top-tier-card" role="listitem" data-top-tier-id="${item.id}">
              ${poster}
              <span class="top-tier-rank" aria-label="#${idx + 1}">#${idx + 1}</span>
              <div class="top-tier-bottom">
                <strong>${escapeHtml(localizedTitle)}</strong>
              </div>
            </article>`;
            })
            .join("")}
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
      <div class="personal-rating-actions">
        <button type="button" class="secondary outline-btn modal-confirm-btn" id="confirm-personal-rating-btn">${escapeHtml(t("confirmRating"))}</button>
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
  const pk = progressTitleKey(title.id);
  const totalEp = getTotalEpisodesForSeries(title);
  const granular = state.watchedEpisodesMap?.get(pk);
  if (granular && typeof granular === "object" && Object.keys(granular).length) {
    return Math.max(0, Math.min(totalEp, countWatchedFromGranular(title, granular)));
  }
  if (state.watchedMap?.get(pk) && totalEp > 0) {
    const full = getFullSeriesProgressForMarkWatched(title);
    if (full?.episodesWatched != null) {
      return Math.max(0, Math.min(totalEp, Math.floor(Number(full.episodesWatched))));
    }
  }
  const completed = state.completedSeasonsMap?.get(pk);
  const seasons = regularSeasonsList(title);
  if (Array.isArray(completed) && completed.length && seasons.length) {
    const sum = sumEpisodesForCompletedSeasons(title, completed);
    return Math.max(0, Math.min(totalEp, sum));
  }
  const raw = state.episodesWatchedMap?.get(pk);
  return Number.isFinite(Number(raw)) ? Math.max(0, Math.min(totalEp, Math.floor(Number(raw)))) : 0;
}

/** Porcentaje 0–100 para barra de progreso y efecto de póster (serie). */
export function seriesPosterProgressPct(title, state) {
  if (title?.title_type !== "series") return 0;
  const totalEp = getTotalEpisodesForSeries(title);
  if (totalEp <= 0) return 0;
  const ep = getSeriesEpisodeProgressEp(title, state);
  return Math.min(100, (ep / totalEp) * 100);
}

function seriesCompletedSeasonsSection({ title, state, t }) {
  const temporadasFiltradas = stripSeasonZeroSeasons(Array.isArray(title?.seasons) ? title.seasons : []);
  if (!temporadasFiltradas.length || state.publicUsername) return "";
  const pk = progressTitleKey(title.id);
  const granular = state.watchedEpisodesMap?.get(pk);
  if (granular && typeof granular === "object" && Object.keys(granular).length) {
    return `<div class="series-completed-block meta-grid-full"><p class="subtle">${escapeHtml(t("completedSeasonsDisabledByEpisodes"))}</p></div>`;
  }
  const completed = state.watchedMap?.get(pk)
    ? new Set(
        temporadasFiltradas
          .map((s) => seasonRowIndex(s))
          .filter((n) => Number.isFinite(n) && n > 0)
      )
    : new Set(
        (state.completedSeasonsMap?.get(pk) || []).map((n) => Number(n)).filter((n) => Number.isFinite(n))
      );
  const rows = temporadasFiltradas
    .map((s) => {
      const sn = seasonRowIndex(s);
      const checked = completed.has(Number(sn));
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
      <div class="series-completed-actions">
        <button type="button" class="secondary modal-confirm-btn" id="confirm-seasons-progress-btn" data-title-id="${title.id}">${escapeHtml(t("confirmSeasonProgress"))}</button>
      </div>
    </div>`;
}

function seriesSeasonsSection({ title, state, t }) {
  const seasonsValue =
    Number.isFinite(Number(title.seasons_count)) && Number(title.seasons_count) > 0
      ? String(title.seasons_count)
      : "–";
  const temporadasFiltradas = stripSeasonZeroSeasons(Array.isArray(title?.seasons) ? title.seasons : []);
  const totalEpForUi = temporadasFiltradas.length ? getTotalEpisodesForSeries(title) : 0;
  const episodesValue =
    totalEpForUi > 0
      ? String(totalEpForUi)
      : Number.isFinite(Number(title.episodes_count)) && Number(title.episodes_count) > 0
        ? String(title.episodes_count)
        : "–";
  const hasSeriesCounts = seasonsValue !== "–" || episodesValue !== "–";
  const tmdbId = title.tmdb_id ? String(title.tmdb_id).trim() : "";
  if (!temporadasFiltradas.length) {
    return `
      <div class="series-counts-row meta-grid-full">
        <strong>${t("seasons")}:</strong> ${seasonsValue} · <strong>${t("episodes")}:</strong> ${episodesValue}
        ${hasSeriesCounts ? "" : `<span class="subtle series-counts-fallback">(${t("metadataPending")})</span>`}
      </div>`;
  }
  const items = temporadasFiltradas
    .map((s) => {
      const sn = seasonRowIndex(s);
      return `
    <div class="series-season-accordion-item" data-season-accordion="${sn}">
      <button type="button" class="series-season-accordion-toggle" id="series-season-toggle-${title.id}-${sn}" aria-expanded="false" aria-controls="series-episodes-host-${title.id}-${sn}" data-season-toggle data-tmdb-id="${escapeHtml(tmdbId)}" data-season-num="${sn}" data-title-id="${title.id}">
        <span class="series-season-accordion-label">
          <span class="series-seasons-num" aria-hidden="true">S${Number(sn)}</span>
          <span class="series-seasons-title">${escapeHtml(s.name)}</span>
        </span>
        <span class="series-seasons-ep">${s.episode_count}</span>
        <span class="series-season-accordion-chevron" aria-hidden="true">▾</span>
      </button>
      <div class="series-season-episodes-host" id="series-episodes-host-${title.id}-${sn}" hidden data-episodes-host data-season-num="${sn}" data-title-id="${title.id}" data-tmdb-id="${escapeHtml(tmdbId)}"></div>
    </div>`;
    })
    .join("");
  return `
    <div class="series-seasons-wrap meta-grid-full">
      <p class="series-seasons-summary"><strong>${t("seasons")}:</strong> ${seasonsValue} · <strong>${t("episodes")}:</strong> ${episodesValue}</p>
      ${!tmdbId ? `<p class="subtle series-episodes-no-tmdb">${escapeHtml(t("episodeListNoTmdb"))}</p>` : ""}
      <div class="series-seasons-accordion" role="region" aria-label="${escapeHtml(t("seasons"))}">${items}</div>
    </div>`;
}

function seriesProgressSection({ title, state, t }) {
  const totalEp = getTotalEpisodesForSeries(title);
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

function formatProfileRangePercent(n) {
  const v = Number(n);
  return `${Number.isFinite(v) ? Math.round(v) : 0}%`;
}

function formatProfileRangeZoom(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "1.00×";
  return `${v.toFixed(2)}×`;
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
  const isAdmin = isAdminEmail(email);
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
  const syncSourceRaw = String(state.latestSync?.source || "").trim();
  const imdbOrderSources = new Set([
    "imdb_chart",
    "imdb_api_provider",
    "imdb_api_recovery",
    "imdb_html_recovery",
    "imdb_bundled_snapshot",
  ]);
  const syncSourceLabel = syncSourceRaw === "tmdb_top_rated_fallback"
    ? t("syncSourceTmdbFallback")
    : imdbOrderSources.has(syncSourceRaw)
      ? t("syncSourceImdb")
      : syncSourceRaw
        ? syncSourceRaw
        : t("syncSourceUnknown");
  const syncProvisionalMark = syncSourceRaw === "tmdb_top_rated_fallback" ? ` · ${t("syncProvisional")}` : "";
  const syncAbs = isAdmin && state.latestSync ? new Date(state.latestSync.started_at).toLocaleString(state.lang) : "";
  const syncRelative = isAdmin && state.latestSync ? formatRelativePastIso(state.latestSync.started_at, state.lang) : "";
  const syncLabel = isAdmin && state.latestSync
    ? `${t("latestSync")}: ${syncSourceLabel}${syncProvisionalMark} · ${syncRelative}`
    : "";
  const syncTitle = syncAbs;

  return `
    <nav class="app-navbar">
      <div class="app-navbar-inner">
        <h1 class="app-brand-heading">${appBrandMarkup({ t, linkId: "app-brand-home-link" })}</h1>
        <div class="right navbar-controls">
          <div class="lang-wrap">
            <label for="lang-select-app">${t("language")}</label>
            <select id="lang-select-app" data-lang-select>
              <option value="es" ${state.lang === "es" ? "selected" : ""}>Español</option>
              <option value="en" ${state.lang === "en" ? "selected" : ""}>English</option>
            </select>
          </div>
          ${!isPublic ? `<button id="toggle-top-tiers-btn" class="secondary outline-btn">${state.showTopTiers ? t("hideTopTiers") : t("showTopTiers")}</button>` : ""}
          ${!isPublic && isAdmin ? `<div class="admin-actions-wrap">
            <details class="admin-actions-panel">
              <summary class="admin-actions-summary">
                <span class="admin-actions-summary-text">${escapeHtml(t("adminActionsTitle"))}</span>
                <span class="admin-actions-chevron" aria-hidden="true"></span>
              </summary>
              <div class="admin-actions-dropdown">
                <div class="admin-actions-grid">
                  <article class="admin-action-card">
                    <div class="admin-action-card-body">
                      <h4>${escapeHtml(t("syncRankingsNow"))}</h4>
                      <p>${escapeHtml(t("adminActionSyncHelp"))}</p>
                    </div>
                    <button type="button" id="sync-rankings-btn" class="secondary outline-btn admin-action-run" aria-label="${escapeHtml(t("syncRankingsNow"))}" ${state.adminSyncRunning ? "disabled" : ""}>${state.adminSyncRunning ? escapeHtml(t("adminActionWorking")) : escapeHtml(t("adminActionRun"))}</button>
                  </article>
                  <article class="admin-action-card">
                    <div class="admin-action-card-body">
                      <h4>${escapeHtml(t("importSnapshotNow"))}</h4>
                      <p>${escapeHtml(t("adminActionImportHelp"))}</p>
                    </div>
                    <button type="button" id="import-imdb-snapshot-btn" class="secondary outline-btn admin-action-run" aria-label="${escapeHtml(t("importSnapshotNow"))}" ${state.adminSyncRunning ? "disabled" : ""}>${state.adminSyncRunning ? escapeHtml(t("adminActionWorking")) : escapeHtml(t("adminActionRun"))}</button>
                  </article>
                  <article class="admin-action-card">
                    <div class="admin-action-card-body">
                      <h4>${escapeHtml(t("refreshSnapshotNow"))}</h4>
                      <p>${escapeHtml(t("adminActionRefreshHelp"))}</p>
                    </div>
                    <button type="button" id="refresh-imdb-snapshot-btn" class="secondary outline-btn admin-action-run" aria-label="${escapeHtml(t("refreshSnapshotNow"))}" ${state.adminSyncRunning ? "disabled" : ""}>${state.adminSyncRunning ? escapeHtml(t("adminActionWorking")) : escapeHtml(t("adminActionRun"))}</button>
                  </article>
                  <article class="admin-action-card">
                    <div class="admin-action-card-body">
                      <h4>${escapeHtml(t("repairCatalogNow"))}</h4>
                      <p>${escapeHtml(t("adminActionRepairHelp"))}</p>
                    </div>
                    <button type="button" id="repair-catalog-btn" class="secondary outline-btn admin-action-run" aria-label="${escapeHtml(t("repairCatalogNow"))}" ${state.adminSyncRunning ? "disabled" : ""}>${state.adminSyncRunning ? escapeHtml(t("adminActionWorking")) : escapeHtml(t("adminActionRun"))}</button>
                  </article>
                  <article class="admin-action-card">
                    <div class="admin-action-card-body">
                      <h4>${escapeHtml(t("rehydrateEmptyNow"))}</h4>
                      <p>${escapeHtml(t("adminActionRehydrateHelp"))}</p>
                    </div>
                    <button type="button" id="rehydrate-empty-btn" class="secondary outline-btn admin-action-run" aria-label="${escapeHtml(t("rehydrateEmptyNow"))}" ${state.adminSyncRunning ? "disabled" : ""}>${state.adminSyncRunning ? escapeHtml(t("adminActionWorking")) : escapeHtml(t("adminActionRun"))}</button>
                  </article>
                  <article class="admin-action-card">
                    <div class="admin-action-card-body">
                      <h4>${escapeHtml(t("auditCatalogNow"))}</h4>
                      <p>${escapeHtml(t("adminActionAuditHelp"))}</p>
                    </div>
                    <button type="button" id="audit-catalog-btn" class="secondary outline-btn admin-action-run" aria-label="${escapeHtml(t("auditCatalogNow"))}" ${state.adminSyncRunning ? "disabled" : ""}>${state.adminSyncRunning ? escapeHtml(t("adminActionWorking")) : escapeHtml(t("adminActionAuditRun"))}</button>
                  </article>
                </div>
              </div>
            </details>
          </div>` : ""}
          ${isPublic ? `<a class="btn-link" href="${window.location.pathname}">${t("backToMyApp")}</a>` : `<span class="subtle navbar-email">${escapeHtml(email)}</span>`}
          ${!isPublic ? `<button id="logout-btn" class="secondary">${t("logout")}</button>` : ""}
        </div>
      </div>
    </nav>
    <main class="screen app-content">
      ${isPublic ? `
        <div class="public-view-banner" role="status">
          <span class="public-view-badge">${escapeHtml(t("publicViewBadge"))}</span>
          <span class="public-view-user">@${escapeHtml(state.publicUsername)}</span>
        </div>` : ""}
      ${syncLabel ? navSyncRowMarkup({ state, t, syncLabel, syncTitle }) : ""}
      ${!isPublic && isAdmin ? adminSyncProgressMarkup({ state }) : ""}
      ${!isPublic ? `
        <section class="panel profile-panel">
          <div class="profile-panel-header">
            <h2 class="profile-panel-title">${t("profileSettings")}</h2>
            <button type="button" class="secondary outline-btn profile-panel-toggle" data-action="toggle-profile-settings" aria-expanded="${state.showProfileSettings ? "true" : "false"}">${state.showProfileSettings ? t("hideProfileSettings") : t("showProfileSettings")}</button>
          </div>
          ${state.showProfileSettings ? `
          <div class="profile-grid">
            <div class="profile-media-actions">
              <button id="change-avatar-btn" type="button" class="secondary outline-btn">${t("changeProfilePhoto")}</button>
              <button id="change-banner-btn" type="button" class="secondary outline-btn">${t("changeBanner")}</button>
            </div>
            <input id="avatar-file-input" type="file" accept="image/*" class="hidden-file-input" />
            <input id="banner-file-input" type="file" accept="image/*" class="hidden-file-input" />
            <input id="avatar-url-input" type="hidden" value="${escapeHtml(avatarUrl)}" />
            <input id="banner-url-input" type="hidden" value="${escapeHtml(bannerUrl)}" />
            <div class="media-adjust-wrap">
              <div class="media-adjust-section">
                <h3 class="media-adjust-heading">${escapeHtml(t("profileSectionBanner"))}</h3>
                <div class="media-adjust-grid">
                  <label class="media-adjust-field">
                    <span class="media-adjust-label-row">
                      <span class="media-adjust-label-text">${t("bannerAdjustX")}</span>
                      <span class="media-adjust-value" id="banner-pos-x-out">${formatProfileRangePercent(bannerPosX)}</span>
                    </span>
                    <input id="banner-pos-x-input" type="range" min="0" max="100" step="1" value="${bannerPosX}" />
                  </label>
                  <label class="media-adjust-field">
                    <span class="media-adjust-label-row">
                      <span class="media-adjust-label-text">${t("bannerAdjustY")}</span>
                      <span class="media-adjust-value" id="banner-pos-y-out">${formatProfileRangePercent(bannerPosY)}</span>
                    </span>
                    <input id="banner-pos-y-input" type="range" min="0" max="100" step="1" value="${bannerPosY}" />
                  </label>
                  <label class="media-adjust-field">
                    <span class="media-adjust-label-row">
                      <span class="media-adjust-label-text">${t("bannerAdjustZoom")}</span>
                      <span class="media-adjust-value" id="banner-zoom-out">${formatProfileRangeZoom(bannerZoom)}</span>
                    </span>
                    <input id="banner-zoom-input" type="range" min="1" max="2" step="0.01" value="${bannerZoom}" />
                  </label>
                </div>
              </div>
              <div class="media-adjust-section">
                <h3 class="media-adjust-heading">${escapeHtml(t("profileSectionPhoto"))}</h3>
                <div class="media-adjust-grid">
                  <label class="media-adjust-field">
                    <span class="media-adjust-label-row">
                      <span class="media-adjust-label-text">${t("avatarAdjustX")}</span>
                      <span class="media-adjust-value" id="avatar-pos-x-out">${formatProfileRangePercent(avatarPosX)}</span>
                    </span>
                    <input id="avatar-pos-x-input" type="range" min="0" max="100" step="1" value="${avatarPosX}" />
                  </label>
                  <label class="media-adjust-field">
                    <span class="media-adjust-label-row">
                      <span class="media-adjust-label-text">${t("avatarAdjustY")}</span>
                      <span class="media-adjust-value" id="avatar-pos-y-out">${formatProfileRangePercent(avatarPosY)}</span>
                    </span>
                    <input id="avatar-pos-y-input" type="range" min="0" max="100" step="1" value="${avatarPosY}" />
                  </label>
                  <label class="media-adjust-field">
                    <span class="media-adjust-label-row">
                      <span class="media-adjust-label-text">${t("avatarAdjustZoom")}</span>
                      <span class="media-adjust-value" id="avatar-zoom-out">${formatProfileRangeZoom(avatarZoom)}</span>
                    </span>
                    <input id="avatar-zoom-input" type="range" min="1" max="2" step="0.01" value="${avatarZoom}" />
                  </label>
                </div>
              </div>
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
              <button id="share-profile-btn" type="button" class="secondary share-profile-btn">${t("shareProfile")}</button>
            </div>
          </div>
          <p id="profile-msg" class="subtle"></p>
          ` : ""}
        </section>
      ` : ""}
      ${!isPublic && state.session ? socialDiscoverySection({ state, t }) : ""}
      ${socialProfileTemplate({
        state, t, displayName, avatarInitials, email, avatarUrl, bannerUrl,
        avatarPosX, avatarPosY, avatarZoom, bannerPosX, bannerPosY, bannerZoom,
      })}

      <section class="panel toolbar" aria-busy="${state.loading ? "true" : "false"}">
        <div class="toolbar-row toolbar-primary">
          <div class="toolbar-group toolbar-group--lists">
            <div class="segmented segmented-lists" role="radiogroup" aria-label="${escapeHtml(t("toolbarAriaListMode"))}">
              <button type="button" role="radio" class="chip ${state.listId === "imdb_top_250_movies" ? "active" : ""}" data-list="imdb_top_250_movies" aria-checked="${state.listId === "imdb_top_250_movies" ? "true" : "false"}" tabindex="${state.listId === "imdb_top_250_movies" ? "0" : "-1"}">${t("listMovies")}</button>
              <button type="button" role="radio" class="chip ${state.listId === "imdb_top_100_series" ? "active" : ""}" data-list="imdb_top_100_series" aria-checked="${state.listId === "imdb_top_100_series" ? "true" : "false"}" tabindex="${state.listId === "imdb_top_100_series" ? "0" : "-1"}">${t("listSeries")}</button>
            </div>
          </div>
          <div class="toolbar-group toolbar-group--search">
            <div class="toolbar-search-wrap">
              <input id="search-input" type="search" placeholder="${t("searchPlaceholder")}" value="${escapeHtml(state.query)}" />
              <select id="genre-select" class="genre-select">
                <option value="all" ${state.selectedGenre === "all" ? "selected" : ""}>${t("allGenres")}</option>
                ${(state.availableGenres || []).map((genre) => `
                  <option value="${escapeHtml(genre)}" ${state.selectedGenre === genre ? "selected" : ""}>${escapeHtml(genre)}</option>
                `).join("")}
              </select>
              <div id="catalog-search-hint" class="catalog-search-hint" hidden aria-live="polite"></div>
            </div>
          </div>
        </div>
        <div class="toolbar-row toolbar-filters">
          <div class="toolbar-group toolbar-group--filters">
            <div class="segmented segmented-filters" role="radiogroup" aria-label="${escapeHtml(t("toolbarAriaWatchFilter"))}">
              <button type="button" role="radio" class="chip ${state.filter === "all" ? "active" : ""}" data-filter="all" aria-checked="${state.filter === "all" ? "true" : "false"}" tabindex="${state.filter === "all" ? "0" : "-1"}">${t("filterAll")}</button>
              <button type="button" role="radio" class="chip ${state.filter === "unwatched" ? "active" : ""}" data-filter="unwatched" aria-checked="${state.filter === "unwatched" ? "true" : "false"}" tabindex="${state.filter === "unwatched" ? "0" : "-1"}">${t("filterUnwatched")}</button>
              <button type="button" role="radio" class="chip ${state.filter === "watched" ? "active" : ""}" data-filter="watched" aria-checked="${state.filter === "watched" ? "true" : "false"}" tabindex="${state.filter === "watched" ? "0" : "-1"}">${t("filterWatched")}</button>
              <button type="button" role="radio" class="chip ${state.filter === "watched-unrated" ? "active" : ""}" data-filter="watched-unrated" aria-checked="${state.filter === "watched-unrated" ? "true" : "false"}" tabindex="${state.filter === "watched-unrated" ? "0" : "-1"}">${t("filterWatchedUnrated")}</button>
            </div>
          </div>
          <div class="toolbar-group toolbar-group--sort">
            <select id="sort-select">
              <option value="rank-asc" ${state.sort === "rank-asc" ? "selected" : ""}>${t("sortRankAsc", { n: catalogListMaxRank(state.listId) })}</option>
              <option value="rank-desc" ${state.sort === "rank-desc" ? "selected" : ""}>${t("sortRankDesc", { n: catalogListMaxRank(state.listId) })}</option>
              <option value="year-desc" ${state.sort === "year-desc" ? "selected" : ""}>${t("sortYearDesc")}</option>
              <option value="year-asc" ${state.sort === "year-asc" ? "selected" : ""}>${t("sortYearAsc")}</option>
              <option value="title-asc" ${state.sort === "title-asc" ? "selected" : ""}>${t("sortTitleAsc")}</option>
              <option value="rating-desc" ${state.sort === "rating-desc" ? "selected" : ""}>${t("sortRatingDesc")}</option>
            </select>
          </div>
        </div>
        ${peopleFilterSection({ state, t })}
        ${state.loading ? `<p class="subtle status-line">${t("loadingList")}</p>` : ""}
        ${state.errorMessage ? `
        <div class="error-line-wrap" role="alert" aria-live="assertive">
          <p class="error-line">${escapeHtml(state.errorMessage)}</p>
          ${state.catalogLoadRetryable && state.session && !state.publicUsername ? `<button type="button" class="secondary error-retry-btn" data-action="retry-catalog-load">${escapeHtml(t("retryLoad"))}</button>` : ""}
        </div>` : ""}
        <div class="catalog-stats-bar">
          <p id="stats-line" class="subtle" aria-live="polite"></p>
          <div class="progress-track">
            <div id="progress-fill" class="progress-fill" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"></div>
          </div>
        </div>
      </section>

      ${state.publicUsername || !state.showTopTiers ? "" : `
        <section id="top-tiers-root">
          ${topTiersTemplate({ state, t })}
        </section>
      `}

      ${state.publicUsername || !state.showTopTiers ? "" : `
        <div class="catalog-explore-head">
          <h2 class="catalog-explore-head__title">${t("exploreMoreTitles")}</h2>
        </div>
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
        ? `<img class="modal-cast-avatar-img" src="https://image.tmdb.org/t/p/w185${path}" alt="" loading="lazy" data-img-fallback-class="modal-cast-avatar-fallback" data-img-fallback-text="${escapeHtml(actorInitials(name))}" />`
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
  const sid = progressTitleKey(state.selectedTitleId);
  const title = state.titles.find((x) => progressTitleKey(x.id) === sid);
  if (!title) return "";
  const localizedTitle = resolveLocalizedTitle(title, state.lang);
  const pk = progressTitleKey(title.id);

  const watched = Boolean(state.watchedMap.get(pk));
  const personalRating10 = Number(state.personalRatingMap?.get(pk));
  const personalNote = String(state.personalNoteMap?.get(pk) || "").trim();
  const personalRating5 = Number.isFinite(personalRating10) ? Math.max(0, Math.min(5, personalRating10 / 2)) : 0;
  const ratingSaveState = state.ratingSaveStateByTitle?.get(pk) || "";
  const noteSaveState = state.noteSaveStateByTitle?.get(pk) || "";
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
  const posterUrl = title.poster_path ? `https://image.tmdb.org/t/p/w780${title.poster_path}` : "";
  const posterProgressPct = isSeries ? seriesPosterProgressPct(title, state) : 0;
  const posterBlock = title.poster_path
    ? isSeries
      ? `<div class="modal-poster-series-wrap" style="--series-poster-pct: ${posterProgressPct}%;">
          <img class="modal-poster modal-poster--color" src="${posterUrl}" alt="${escapeHtml(localizedTitle)}" loading="lazy" decoding="async" data-img-fallback-class="modal-poster placeholder" data-img-fallback-text="${escapeHtml(localizedTitle)}" />
          <img class="modal-poster modal-poster--gray" src="${posterUrl}" alt="" aria-hidden="true" loading="lazy" decoding="async" />
        </div>`
      : `<img class="modal-poster" src="${posterUrl}" alt="${escapeHtml(localizedTitle)}" loading="lazy" decoding="async" data-img-fallback-class="modal-poster placeholder" data-img-fallback-text="${escapeHtml(localizedTitle)}" />`
    : `<div class="modal-poster placeholder">${escapeHtml(localizedTitle)}</div>`;

  const watchBusy = Boolean(state.watchToggleBusyId && state.watchToggleBusyId === pk);
  return `
    <div class="modal-backdrop" id="detail-modal-backdrop">
      <section class="modal-card cinematic-modal" role="dialog" aria-modal="true" aria-labelledby="detail-modal-title" aria-describedby="detail-modal-desc" ${backdropStyle} aria-busy="${state.detailLoading ? "true" : "false"}">
        <button type="button" class="close-btn" id="close-modal-btn" aria-label="${t("close")}">×</button>
        ${state.detailLoading ? `<p class="modal-detail-loading" role="status" aria-live="polite">${escapeHtml(t("detailsLoadingHint"))}</p>` : ""}
        <div class="modal-scroll-fade top" aria-hidden="true"></div>
        <div class="modal-scroll-fade bottom" aria-hidden="true"></div>
        <div class="modal-layout">
          <div class="modal-media">
            ${posterBlock}
            ${modalDirectorCastSection({ title, t })}
          </div>
          <div class="modal-content">
            <div class="detail-modal-sticky-head">
              <h2 id="detail-modal-title">${escapeHtml(localizedTitle)} ${title.release_year ? `(${title.release_year})` : ""}</h2>
            </div>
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
              ${isSeries ? seriesSeasonsSection({ title, state, t }) : ""}
              ${isSeries ? `
                <div class="series-status-row meta-grid-full">
                  <strong>${t("seriesStatus")}:</strong>
                  <span class="series-status-badge ${seriesStatusClass}">${escapeHtml(seriesStatus || "–")}</span>
                </div>
              ` : ""}
            </div>
            <h3>${t("overview")}</h3>
            <div class="overview-wrap">
              <p id="detail-modal-desc" class="overview-text">${escapeHtml(overview)}</p>
              <div class="overview-fade" aria-hidden="true"></div>
            </div>
            ${hasLongOverview ? `<button type="button" id="toggle-overview-btn" class="secondary overview-toggle" aria-expanded="false" aria-controls="detail-modal-desc">${t("viewMore")}</button>` : ""}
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
              ${!state.publicUsername ? `
                <div class="watch-date-field">
                  <label class="watch-date-label" for="watch-date-input">${t("watchedDateLabel")}</label>
                  <div class="watch-date-row">
                    <input type="date" id="watch-date-input" class="watch-date-input" value="${escapeHtml(String(state.watchDateInputByTitle?.get?.(pk) || ""))}" ${watched ? "" : "disabled"} />
                    <button type="button" id="confirm-watched-date-btn" class="secondary outline-btn modal-confirm-btn" ${watched ? "" : "disabled"} aria-disabled="${watched ? "false" : "true"}">${escapeHtml(t("confirmWatchedDate"))}</button>
                  </div>
                </div>
              ` : ""}
              ${!state.publicUsername ? `<button type="button" id="toggle-modal-watch" class="${state.justWatchedIds?.has(pk) ? "celebrate" : ""}" data-title-id="${title.id}" aria-busy="${watchBusy ? "true" : "false"}">${watched ? t("unmarkVisible") : t("markVisible")}</button>` : ""}
              ${imdbUrl ? `<a class="btn-link" target="_blank" rel="noreferrer" href="${imdbUrl}">${t("openImdb")}</a>` : ""}
              ${tmdbUrl ? `<a class="btn-link" target="_blank" rel="noreferrer" href="${tmdbUrl}">${t("openTmdb")}</a>` : ""}
            </div>
          </div>
        </div>
      </section>
    </div>
  `;
}

/** Firma barata alineada con paintGrid para evitar innerHTML redundante cuando el estado visible no cambió. */
export function gridPaintSignature({ state, visible }) {
  const lang = state.lang;
  const pub = state.publicUsername ? "1" : "0";
  const people = (state.selectedPeople || [])
    .map((p) => String(p.id))
    .sort()
    .join(",");
  const header = [
    lang,
    pub,
    state.listId,
    state.filter,
    state.query,
    state.sort,
    state.selectedGenre,
    people,
    visible.length,
    state.watchToggleBusyId || "",
  ].join("|");
  const parts = [header];
  for (const item of visible) {
    const pk = progressTitleKey(item.id);
    const watched = state.watchedMap.get(pk) ? 1 : 0;
    const just = state.justWatchedIds?.has(pk) ? 1 : 0;
    const locTitle = resolveLocalizedTitle(item, lang);
    const personal10 = state.personalRatingMap?.get(pk);
    const seriesPct =
      item.title_type === "series" ? Math.round(seriesPosterProgressPct(item, state) * 10) / 10 : 0;
    parts.push(
      `${item.id}:${item.rank}:${watched}:${just}:${item.vote_average ?? ""}:${String(item.poster_path || "")}:${item.release_year ?? ""}:${locTitle}:${personal10 ?? ""}:${seriesPct}`
    );
  }
  return parts.join(";");
}

/** HTML de una sola tarjeta (para parchear el DOM sin reemplazar todo el grid). */
export function paintSingleCard({ state, t, item }) {
  const pk = progressTitleKey(item.id);
  const localizedTitle = resolveLocalizedTitle(item, state.lang);
  const watched = Boolean(state.watchedMap.get(pk));
  const justWatched = Boolean(state.justWatchedIds?.has(pk));
  const rating = item.vote_average ? Number(item.vote_average).toFixed(1) : "-";
  const hasVote = item.vote_average != null && Number.isFinite(Number(item.vote_average));
  const scoreStarSuffix = hasVote ? RATING_BADGE_STAR_SVG : "";
  const cardRatingStars = starRatingTemplate(item.vote_average, "card");
  const watchLabel = watched ? `${t("watched")} ✓` : t("notWatched");
  const isSeries = item.title_type === "series";
  const posterSeriesPct = isSeries ? seriesPosterProgressPct(item, state) : 0;
  const poster = item.poster_path
    ? isSeries
      ? `<div class="card-poster-series-wrap" style="--series-poster-pct: ${posterSeriesPct}%;">
          <img class="card-poster card-poster--color ${watched ? "is-watched" : ""}" src="https://image.tmdb.org/t/p/w780${item.poster_path}" alt="${escapeHtml(localizedTitle)}" loading="lazy" decoding="async" data-img-fallback-class="placeholder" data-img-fallback-text="${escapeHtml(localizedTitle)}" />
          <img class="card-poster card-poster--gray" src="https://image.tmdb.org/t/p/w780${item.poster_path}" alt="" aria-hidden="true" loading="lazy" decoding="async" />
        </div>`
      : `<img class="card-poster ${watched ? "is-watched" : ""}" src="https://image.tmdb.org/t/p/w780${item.poster_path}" alt="${escapeHtml(localizedTitle)}" loading="lazy" decoding="async" data-img-fallback-class="placeholder" data-img-fallback-text="${escapeHtml(localizedTitle)}" />`
    : `<div class="placeholder">${escapeHtml(localizedTitle)}</div>`;
  const openAria = escapeHtml(t("openTitleDetails", { title: localizedTitle }));
  const watchAria = escapeHtml(
    watched ? t("unmarkWatchedFor", { title: localizedTitle }) : t("markWatchedFor", { title: localizedTitle })
  );
  return `
      <article class="card ${watched ? "is-watched" : ""} ${justWatched ? "just-watched" : ""}" data-title-id="${item.id}">
        <button type="button" class="card-open" data-title-id="${item.id}" aria-label="${openAria}">
          ${poster}
          <span class="rank">#${item.rank}</span>
          <span class="rating">
            <span class="rating-badge-inner">
              <span class="rating-badge-score">${rating}</span>${scoreStarSuffix}
            </span>
          </span>
          <div class="meta">
            <strong>${escapeHtml(localizedTitle)}</strong>
            <span>${item.release_year || "-"}</span>
            <div class="card-rating-line">
              <span class="rating-number">${rating}</span>
              ${cardRatingStars}
            </div>
          </div>
        </button>
        ${state.publicUsername ? "" : `<button type="button" class="watch-toggle ${watched ? "is-watched" : "is-pending"} ${justWatched ? "celebrate" : ""}" data-title-id="${item.id}" aria-label="${watchAria}" aria-pressed="${watched ? "true" : "false"}" aria-busy="${state.watchToggleBusyId === pk ? "true" : "false"}">${watchLabel}</button>`}
      </article>
    `;
}

export function paintGrid({ state, t, visible }) {
  if (!visible.length) {
    if (state.titles.length > 0) {
      return `
        <div class="empty-grid empty-grid--filtered" role="status" aria-live="polite">
          <p class="empty-grid__title">${escapeHtml(t("emptyGridFilteredTitle"))}</p>
          <p class="empty-grid__hint subtle">${escapeHtml(t("emptyGridFilteredHint"))}</p>
          <button type="button" class="secondary empty-grid__cta" data-action="reset-catalog-filters">${escapeHtml(t("emptyGridResetFilters"))}</button>
        </div>`;
    }
    return `
      <div class="empty-grid empty-grid--nodata" role="status" aria-live="polite">
        <p class="empty-grid__title">${escapeHtml(t("emptyGridNoTitles"))}</p>
      </div>`;
  }

  return visible.map((item) => paintSingleCard({ state, t, item })).join("");
}

/** Tarjetas fantasma mientras el catálogo está vacío y aún carga (cambio de lista / primera carga). */
export function gridSkeletonTemplate() {
  return Array.from({ length: 12 }, () => `
      <article class="card card-skeleton" aria-hidden="true">
        <div class="card-skeleton-poster"></div>
        <div class="card-skeleton-body">
          <span class="card-skeleton-line"></span>
          <span class="card-skeleton-line card-skeleton-line--short"></span>
          <span class="card-skeleton-line card-skeleton-line--meta"></span>
        </div>
      </article>`).join("");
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
