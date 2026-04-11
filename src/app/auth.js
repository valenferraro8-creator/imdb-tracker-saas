import { escapeHtml } from "./utils";

/** `click.target` puede ser un nodo de texto hijo del botón. */
function elementFromEventTarget(target) {
  if (target instanceof Element) return target;
  const p = target?.parentElement;
  return p instanceof Element ? p : null;
}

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

function getAuthMsgEl() {
  return document.querySelector("#auth-msg");
}

function getAuthControls() {
  const form = document.querySelector("#auth-form");
  const googleBtn = document.querySelector("#auth-google-btn");
  const forgotBtn = document.querySelector("#auth-forgot-link");
  const loginBtn = document.querySelector("#auth-btn-login");
  const signupBtn = document.querySelector("#auth-btn-signup");
  const submitters = [loginBtn, signupBtn].filter(Boolean);
  return { form, googleBtn, forgotBtn, submitters };
}

function setAuthBusy(busy) {
  const ctrls = getAuthControls();
  [ctrls.googleBtn, ...ctrls.submitters, ctrls.forgotBtn].forEach((el) => {
    if (el) el.disabled = Boolean(busy);
  });
}

/** Actualizado en cada `render` de login; la delegación en #app siempre lee valores al vuelo. */
const authDeps = {
  supabase: null,
  t: null,
  getRedirectUrl: null,
};

function tKey(key) {
  const fn = authDeps.t;
  return typeof fn === "function" ? fn(key) : key;
}

/** Supabase devuelve mensajes en inglés; los mapeamos para la UI según idioma. */
function friendlyAuthErrorMessage(raw) {
  const m = String(raw || "").trim();
  const low = m.toLowerCase();
  if (low.includes("invalid login credentials")) return tKey("authErrorInvalidCredentials");
  if (low.includes("email not confirmed")) return tKey("authErrorEmailNotConfirmed");
  return m;
}

async function runEmailPasswordAuth(mode) {
  const msg = getAuthMsgEl();
  const client = authDeps.supabase;
  if (!client) {
    setAuthFeedback(msg, "error", tKey("configMissing"));
    return;
  }
  const f = getAuthControls().form;
  if (!f) return;

  const email = String(f.querySelector("#auth-email")?.value || "").trim();
  const password = String(f.querySelector("#auth-password")?.value || "");

  if (!email || password.length < 6) {
    setAuthFeedback(msg, "error", tKey("authInvalidForm"));
    return;
  }

  setAuthBusy(true);
  setAuthFeedback(msg, "info", tKey("processing"));

  try {
    const { error } = mode === "signup"
      ? await client.auth.signUp({ email, password })
      : await client.auth.signInWithPassword({ email, password });
    if (error) {
      setAuthFeedback(msg, "error", friendlyAuthErrorMessage(error.message));
    } else {
      setAuthFeedback(msg, "success", mode === "signup" ? tKey("signupSuccess") : tKey("loginSuccess"));
    }
  } catch (err) {
    setAuthFeedback(msg, "error", String(err?.message || err) || tKey("authUnexpectedError"));
  } finally {
    setAuthBusy(false);
  }
}

async function runGoogleOAuth() {
  const msg = getAuthMsgEl();
  const client = authDeps.supabase;
  if (!client) {
    setAuthFeedback(msg, "error", tKey("configMissing"));
    return;
  }
  const redirectTo = typeof authDeps.getRedirectUrl === "function"
    ? authDeps.getRedirectUrl()
    : `${window.location.origin}${window.location.pathname}`;

  setAuthBusy(true);
  setAuthFeedback(msg, "info", tKey("processing"));
  try {
    const { error } = await client.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo },
    });
    if (error) {
      setAuthFeedback(msg, "error", error.message || tKey("googleSignInError"));
      setAuthBusy(false);
    }
  } catch (err) {
    setAuthFeedback(msg, "error", String(err?.message || err) || tKey("authUnexpectedError"));
    setAuthBusy(false);
  }
}

async function runForgotPassword() {
  const msg = getAuthMsgEl();
  const client = authDeps.supabase;
  if (!client) {
    setAuthFeedback(msg, "error", tKey("configMissing"));
    return;
  }
  const redirectTo = typeof authDeps.getRedirectUrl === "function"
    ? authDeps.getRedirectUrl()
    : `${window.location.origin}${window.location.pathname}`;

  const email = String(document.querySelector("#auth-email")?.value || "").trim();
  if (!email) {
    setAuthFeedback(msg, "error", tKey("emailRequiredForReset"));
    return;
  }
  setAuthBusy(true);
  setAuthFeedback(msg, "info", tKey("processing"));
  const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo });
  if (error) {
    setAuthFeedback(msg, "error", error.message);
  } else {
    setAuthFeedback(msg, "success", tKey("resetPasswordEmailSent"));
  }
  setAuthBusy(false);
}

function resolveAuthClickTarget(ev) {
  const path = typeof ev.composedPath === "function" ? ev.composedPath() : [];
  for (const node of path) {
    if (!(node instanceof Element)) continue;
    if (node.id === "auth-btn-login") return "login";
    if (node.id === "auth-btn-signup") return "signup";
    if (node.id === "auth-google-btn") return "google";
    if (node.id === "auth-forgot-link") return "forgot";
  }
  const el = elementFromEventTarget(ev.target);
  if (!el) return null;
  if (el.closest("#auth-btn-login")) return "login";
  if (el.closest("#auth-btn-signup")) return "signup";
  if (el.closest("#auth-google-btn")) return "google";
  if (el.closest("#auth-forgot-link")) return "forgot";
  return null;
}

let appClickCaptureInstalled = false;

function installAuthAppClickDelegationOnce() {
  if (appClickCaptureInstalled) return;
  const app = document.getElementById("app");
  if (!app) return;
  appClickCaptureInstalled = true;
  app.addEventListener(
    "click",
    (ev) => {
      const surface = elementFromEventTarget(ev.target);
      if (!surface?.closest?.(".auth-card")) return;
      const hit = resolveAuthClickTarget(ev);
      if (!hit) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (hit === "login") void runEmailPasswordAuth("login");
      else if (hit === "signup") void runEmailPasswordAuth("signup");
      else if (hit === "google") void runGoogleOAuth();
      else if (hit === "forgot") void runForgotPassword();
    },
    true
  );
}

export function bindAuthEvents({ formSelector, messageSelector: _messageSelector, t, supabase, getRedirectUrl }) {
  authDeps.supabase = supabase;
  authDeps.t = t;
  authDeps.getRedirectUrl = typeof getRedirectUrl === "function" ? getRedirectUrl : null;

  installAuthAppClickDelegationOnce();

  const form = document.querySelector(formSelector);
  form?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const target = e.target;
    if (!(target instanceof HTMLInputElement)) return;
    const name = target.getAttribute("name");
    if (name !== "email" && name !== "password") return;
    e.preventDefault();
    const f = document.querySelector("#auth-form");
    if (!f) return;
    if (name === "email") {
      f.querySelector("#auth-password")?.focus();
      return;
    }
    void runEmailPasswordAuth("login");
  });

}
