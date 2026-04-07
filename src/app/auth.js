export function bindAuthEvents({ formSelector, messageSelector, t, supabase }) {
  const form = document.querySelector(formSelector);
  const msg = document.querySelector(messageSelector);
  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const mode = event.submitter?.dataset.mode ?? "login";
    const fd = new FormData(form);
    const email = String(fd.get("email") || "").trim();
    const password = String(fd.get("password") || "");
    msg.textContent = t("processing");

    const { error } = mode === "signup"
      ? await supabase.auth.signUp({ email, password })
      : await supabase.auth.signInWithPassword({ email, password });
    msg.textContent = error ? error.message : mode === "signup" ? t("signupSuccess") : t("loginSuccess");
  });
}
