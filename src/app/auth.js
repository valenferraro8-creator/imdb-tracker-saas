import { escapeHtml } from "./utils";

function setAuthFeedback(el, kind, text) {
  if (!el) return;
  const safe = escapeHtml(text);
  el.className = `auth-feedback auth-feedback--${kind}`.trim();
  if (kind === "error") {
    el.innerHTML = `<span class="auth-feedback__icon" aria-hidden="true">⚠️</span><span class="auth-feedback__text">${safe}</span>`;
  } else {
    el.innerHTML = `<span class="auth-feedback__text">${safe}</span>`;
  }
}

export function bindAuthEvents({ formSelector, messageSelector, t, supabase }) {
  const form = document.querySelector(formSelector);
  const msg = document.querySelector(messageSelector);
  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const mode = event.submitter?.dataset.mode ?? "login";
    const fd = new FormData(form);
    const email = String(fd.get("email") || "").trim();
    const password = String(fd.get("password") || "");
    setAuthFeedback(msg, "info", t("processing"));

    const { error } = mode === "signup"
      ? await supabase.auth.signUp({ email, password })
      : await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      setAuthFeedback(msg, "error", error.message);
    } else {
      setAuthFeedback(msg, "success", mode === "signup" ? t("signupSuccess") : t("loginSuccess"));
    }
  });
}
