import { sanitizeUsername } from "./utils";

export async function loadOwnProfile({ supabase, session, lang, setLang }) {
  let res = await supabase
    .from("profiles")
    .select("id,email,username,is_public,preferred_language,bio,avatar_url,banner_url,avatar_pos_x,avatar_pos_y,avatar_zoom,banner_pos_x,banner_pos_y,banner_zoom")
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
    bio: "",
    avatar_url: "",
    banner_url: "",
    avatar_pos_x: 50,
    avatar_pos_y: 50,
    avatar_zoom: 1,
    banner_pos_x: 50,
    banner_pos_y: 50,
    banner_zoom: 1,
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
    .select("id,username,preferred_language,is_public,bio,avatar_url,banner_url,avatar_pos_x,avatar_pos_y,avatar_zoom,banner_pos_x,banner_pos_y,banner_zoom")
    .eq("username", username)
    .eq("is_public", true)
    .maybeSingle();

  if (res.error && String(res.error.message || "").includes("column")) return null;
  if (res.error) throw res.error;
  return res.data || null;
}

export async function saveProfileSettings({
  supabase,
  session,
  usernameInput,
  isPublic,
  lang,
  bioInput,
  avatarUrlInput,
  bannerUrlInput,
  avatarPosXInput,
  avatarPosYInput,
  avatarZoomInput,
  bannerPosXInput,
  bannerPosYInput,
  bannerZoomInput,
}) {
  const username = sanitizeUsername(usernameInput);
  if (!username) {
    return { error: "Username invalido" };
  }
  const bio = String(bioInput || "").trim();
  const avatar_url = normalizeProfileUrl(avatarUrlInput);
  const banner_url = normalizeProfileUrl(bannerUrlInput);
  const avatar_pos_x = clampNumber(avatarPosXInput, 0, 100, 50);
  const avatar_pos_y = clampNumber(avatarPosYInput, 0, 100, 50);
  const avatar_zoom = clampNumber(avatarZoomInput, 1, 2, 1);
  const banner_pos_x = clampNumber(bannerPosXInput, 0, 100, 50);
  const banner_pos_y = clampNumber(bannerPosYInput, 0, 100, 50);
  const banner_zoom = clampNumber(bannerZoomInput, 1, 2.5, 1);
  const payload = {
    username,
    is_public: Boolean(isPublic),
    preferred_language: lang,
    bio,
    avatar_url,
    banner_url,
    avatar_pos_x,
    avatar_pos_y,
    avatar_zoom,
    banner_pos_x,
    banner_pos_y,
    banner_zoom,
  };
  const { error } = await supabase.from("profiles").update(payload).eq("id", session.user.id);
  if (error) return { error: error.message };
  return { data: payload };
}

const PROFILE_MEDIA_MAX_BYTES = 5 * 1024 * 1024;

export async function uploadProfileMedia({ supabase, file, kind = "avatar" }) {
  if (!file) return { error: "Archivo invalido" };
  if (file.size > PROFILE_MEDIA_MAX_BYTES) {
    return { error: "La imagen supera 5MB" };
  }
  const mime = String(file.type || "").toLowerCase();
  const looksLikeImage =
    !mime ||
    mime.startsWith("image/") ||
    (mime === "application/octet-stream" && /\.(jpe?g|png|gif|webp|bmp|heic|heif)$/i.test(file.name));
  if (!looksLikeImage) {
    return { error: "Solo se permiten imagenes" };
  }

  const ext = inferImageExtension(file.name, mime);
  const safeKind = kind === "banner" ? "banner" : "avatar";

  try {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) return { error: sessionError.message };
    const user = sessionData?.session?.user;
    if (!user?.id) {
      return { error: "Sesion no valida. Inicia sesion de nuevo." };
    }

    const path = `${user.id}/${safeKind}.${ext}`;

    const { error } = await supabase.storage.from("profile-media").upload(path, file, {
      upsert: true,
      contentType: file.type || "image/jpeg",
      cacheControl: "3600",
    });
    if (error) return { error: error.message };

    const { data } = supabase.storage.from("profile-media").getPublicUrl(path);
    const publicUrl = data?.publicUrl || null;
    if (!publicUrl) return { error: "No se obtuvo la URL publica" };
    return { publicUrl };
  } catch (e) {
    return { error: String(e?.message || e || "Error al subir") };
  }
}

function normalizeProfileUrl(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  if (!/^https?:\/\//i.test(text)) return null;
  return text;
}

function inferImageExtension(fileName, mime) {
  const byName = String(fileName || "").split(".").pop()?.toLowerCase();
  if (byName && /^[a-z0-9]{2,5}$/.test(byName)) return byName;
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  return "jpg";
}

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}
