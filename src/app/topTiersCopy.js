/** Texto corto para tarjetas Top tiers (nota personal, overview, géneros). */
export function truncateText(text, maxLen) {
  const value = String(text || "").trim();
  if (!value) return "";
  if (value.length <= maxLen) return value;
  return `${value.slice(0, maxLen).trim()}...`;
}

export function resolveOverviewByLang(title, lang) {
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

/** Texto “motivo” para una tarjeta Top tier. */
export function deriveTopReason(title, { lang, t }) {
  const personalNote = String(title.personal_note || "").trim();
  if (personalNote) return truncateText(personalNote, 170);
  const overview = resolveOverviewByLang(title, lang);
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
