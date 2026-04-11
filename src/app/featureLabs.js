/**
 * Mejoras futuras detrás de flags locales. Todo desactivado por defecto: no altera la app
 * hasta que conectemos código que lea isLabEnabled(id).
 */

const STORAGE_UNLOCK = "imdb_tracker_labs_panel_unlocked";
const LAB_KEY_PREFIX = "imdb_tracker_lab_";

export const FEATURE_LAB_IDS = [
  "catalog_polish",
  "modal_polish",
  "profile_social_polish",
  "a11y_extra",
  "admin_data_polish",
  "mobile_pwa_polish",
];

/** @type {Record<string, { labelKey: string, descKey: string }>} */
export const FEATURE_LABS_META = {
  catalog_polish: { labelKey: "labCatalogTitle", descKey: "labCatalogDesc" },
  modal_polish: { labelKey: "labModalTitle", descKey: "labModalDesc" },
  profile_social_polish: { labelKey: "labProfileTitle", descKey: "labProfileDesc" },
  a11y_extra: { labelKey: "labA11yTitle", descKey: "labA11yDesc" },
  admin_data_polish: { labelKey: "labAdminTitle", descKey: "labAdminDesc" },
  mobile_pwa_polish: { labelKey: "labMobileTitle", descKey: "labMobileDesc" },
};

/** Una vez en la URL (?labs=1): desbloquea el panel y limpia el query para no compartir el enlace. */
export function unlockFeatureLabsPanelFromUrl() {
  try {
    const p = new URLSearchParams(window.location.search);
    if (p.get("labs") !== "1") return;
    localStorage.setItem(STORAGE_UNLOCK, "1");
    p.delete("labs");
    const qs = p.toString();
    const next = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash || ""}`;
    window.history.replaceState({}, "", next);
  } catch {
    /* ignore */
  }
}

export function isFeatureLabsPanelUnlocked() {
  try {
    return localStorage.getItem(STORAGE_UNLOCK) === "1";
  } catch {
    return false;
  }
}

export function clearFeatureLabsPanelUnlock() {
  try {
    localStorage.removeItem(STORAGE_UNLOCK);
  } catch {
    /* ignore */
  }
}

function storageKeyForLab(id) {
  return `${LAB_KEY_PREFIX}${id}`;
}

export function isLabEnabled(id) {
  try {
    return localStorage.getItem(storageKeyForLab(id)) === "1";
  } catch {
    return false;
  }
}

export function setLabEnabled(id, enabled) {
  try {
    localStorage.setItem(storageKeyForLab(id), enabled ? "1" : "0");
  } catch {
    /* ignore */
  }
}

export function getActiveLabsCsv() {
  return FEATURE_LAB_IDS.filter(isLabEnabled).join(",");
}

/** Atributo data-active-labs en #app para estilos o futuros hooks. */
export function syncFeatureLabsDataset(rootEl) {
  if (!(rootEl instanceof HTMLElement)) return;
  const csv = getActiveLabsCsv();
  if (csv) rootEl.dataset.activeLabs = csv;
  else delete rootEl.dataset.activeLabs;
}
