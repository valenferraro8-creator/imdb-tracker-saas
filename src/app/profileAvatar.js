import { escapeHtml } from "./utils";

/** @typedef {"sm" | "md" | "lg"} ProfileAvatarSize */

const SIZE_CLASS = {
  sm: "profile-avatar--sm",
  md: "profile-avatar--md",
  lg: "profile-avatar--lg",
};

/**
 * Avatar circular reutilizable (equivalente a bg-cover + bg-center con foto, o iniciales / placeholder).
 * @param {object} opts
 * @param {string} [opts.userProfilePhotoUrl]
 * @param {string} [opts.initials]
 * @param {string} [opts.displayName]
 * @param {number} [opts.posX]
 * @param {number} [opts.posY]
 * @param {number} [opts.zoom]
 * @param {ProfileAvatarSize} [opts.size]
 * @param {string} [opts.rootClass] clases extra en el contenedor (ej. posicionado sobre banner)
 */
export function profileAvatarTemplate({
  userProfilePhotoUrl = "",
  initials = "U",
  displayName = "",
  posX = 50,
  posY = 50,
  zoom = 1,
  size = "md",
  rootClass = "",
}) {
  const url = String(userProfilePhotoUrl || "").trim();
  const hasPhoto = Boolean(url);
  const label = escapeHtml(displayName || "Profile");
  const sizeClass = SIZE_CLASS[size] || SIZE_CLASS.md;
  const roots = ["profile-avatar", sizeClass, rootClass].filter(Boolean).join(" ");
  const rawZoom = Number.isFinite(Number(zoom)) ? Number(zoom) : 1;
  const x = Number.isFinite(Number(posX)) ? Number(posX) : 50;
  const y = Number.isFinite(Number(posY)) ? Number(posY) : 50;

  if (hasPhoto) {
    const bgStyle = `background-image:url(${JSON.stringify(url)});background-size:cover;background-position:${x}% ${y}%;background-repeat:no-repeat;transform:scale(${rawZoom});transform-origin:center center;`;
    return `
      <div class="${roots}" role="img" aria-label="${label}">
        <div class="profile-avatar-bg" style='${bgStyle}'></div>
      </div>
    `;
  }

  const safeInitials = escapeHtml(String(initials || "U").slice(0, 3).toUpperCase());
  return `
    <div class="${roots} profile-avatar--placeholder" role="img" aria-label="${label}">
      <span class="profile-avatar-initials">${safeInitials}</span>
    </div>
  `;
}
