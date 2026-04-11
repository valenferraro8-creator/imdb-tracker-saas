/** Selectores de elementos que pueden recibir foco dentro de un diálogo modal. */
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isFocusableVisible(el) {
  if (!(el instanceof HTMLElement)) return false;
  if (el.hasAttribute("disabled")) return false;
  const t = Number(el.getAttribute("tabindex"));
  if (Number.isFinite(t) && t < 0) return false;
  return el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0;
}

function listFocusable(container) {
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isFocusableVisible);
}

/**
 * Atrapa Tab dentro del contenedor, Escape opcional, y restaura foco al cerrar.
 * @param {HTMLElement} container
 * @param {{ onEscape?: () => void, returnFocus?: HTMLElement | null }} [options]
 * @returns {(opts?: { restoreFocus?: boolean }) => void}
 */
export function createFocusTrap(container, { onEscape, returnFocus = null } = {}) {
  if (!container) return () => {};

  const handleKeyDown = (event) => {
    if (!container.isConnected) return;
    if (event.key === "Escape") {
      if (onEscape) {
        event.preventDefault();
        event.stopPropagation();
        onEscape();
      }
      return;
    }
    if (event.key !== "Tab") return;

    const nodes = listFocusable(container);
    if (!nodes.length) return;

    const active = document.activeElement;
    if (!container.contains(active)) {
      event.preventDefault();
      nodes[0].focus({ preventScroll: true });
      return;
    }

    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  };

  document.addEventListener("keydown", handleKeyDown, true);

  requestAnimationFrame(() => {
    if (!container.isConnected) return;
    const initial = container.querySelector("[data-modal-initial-focus]");
    const nodes = listFocusable(container);
    if (!nodes.length) return;
    const target = initial instanceof HTMLElement && nodes.includes(initial) ? initial : nodes[0];
    target.focus({ preventScroll: true });
  });

  return function release({ restoreFocus = true } = {}) {
    document.removeEventListener("keydown", handleKeyDown, true);
    if (!restoreFocus) return;
    if (returnFocus instanceof HTMLElement && returnFocus.isConnected) {
      returnFocus.focus({ preventScroll: true });
    }
  };
}
