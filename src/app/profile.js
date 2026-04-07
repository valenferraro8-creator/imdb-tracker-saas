import { sanitizeUsername } from "./utils";

export async function loadOwnProfile({ supabase, session, lang, setLang }) {
  let res = await supabase
    .from("profiles")
    .select("id,email,username,is_public,preferred_language")
    .eq("id", session.user.id)
    .maybeSingle();

  if (res.error && String(res.error.message || "").includes("column")) {
    res = await supabase
      .from("profiles")
      .select("id,email")
      .eq("id", session.user.id)
      .maybeSingle();
  }
  if (res.error) throw res.error;

  const baseUsername = sanitizeUsername(session.user.email?.split("@")[0] || "user");
  const profile = {
    id: session.user.id,
    email: session.user.email,
    username: baseUsername,
    is_public: false,
    preferred_language: lang,
    ...(res.data || {}),
  };

  if (!res.data?.username) {
    const updateRes = await supabase.from("profiles").update({ username: baseUsername }).eq("id", session.user.id);
    if (!updateRes.error) profile.username = baseUsername;
  }

  const preferred = profile.preferred_language || localStorage.getItem("lang") || lang;
  setLang(preferred);
  return profile;
}

export async function loadPublicProfile({ supabase, username }) {
  const res = await supabase
    .from("profiles")
    .select("id,username,preferred_language,is_public")
    .eq("username", username)
    .eq("is_public", true)
    .maybeSingle();

  if (res.error && String(res.error.message || "").includes("column")) return null;
  if (res.error) throw res.error;
  return res.data || null;
}

export async function saveProfileSettings({ supabase, session, usernameInput, isPublic, lang }) {
  const username = sanitizeUsername(usernameInput);
  if (!username) {
    return { error: "Username invalido" };
  }
  const payload = {
    username,
    is_public: Boolean(isPublic),
    preferred_language: lang,
  };
  const { error } = await supabase.from("profiles").update(payload).eq("id", session.user.id);
  if (error) return { error: error.message };
  return { data: payload };
}
