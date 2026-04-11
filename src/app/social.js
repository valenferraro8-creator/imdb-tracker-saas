/**
 * Seguimiento de perfiles públicos y búsqueda (Supabase RLS + RPC).
 */

export async function fetchFollowingIds({ supabase, followerId }) {
  const { data, error } = await supabase.from("profile_follows").select("following_id").eq("follower_id", followerId);
  if (error) throw error;
  return new Set((data || []).map((r) => r.following_id));
}

/**
 * @returns {Promise<{ id: string, username: string, avatar_url: string | null }[]>}
 */
export async function fetchFollowingProfiles({ supabase, followerId }) {
  const { data: follows, error: e1 } = await supabase
    .from("profile_follows")
    .select("following_id, created_at")
    .eq("follower_id", followerId)
    .order("created_at", { ascending: false });
  if (e1) throw e1;
  const ids = (follows || []).map((r) => r.following_id).filter(Boolean);
  if (!ids.length) return [];
  const { data: profiles, error: e2 } = await supabase
    .from("profiles")
    .select("id, username, avatar_url")
    .in("id", ids);
  if (e2) throw e2;
  const byId = new Map((profiles || []).map((p) => [p.id, p]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

/**
 * @returns {Promise<{ id: string, username: string, avatar_url: string | null, bio: string | null }[]>}
 */
export async function searchPublicProfiles({ supabase, query, limit = 20 }) {
  const q = String(query || "").trim();
  if (q.length < 1) return [];
  const { data, error } = await supabase.rpc("search_public_profiles", {
    search_query: q,
    result_limit: limit,
  });
  if (error) throw error;
  return data || [];
}

export async function followProfile({ supabase, followerId, followingId }) {
  if (!followerId || !followingId || followerId === followingId) return { error: new Error("invalid-follow") };
  const { error } = await supabase.from("profile_follows").insert({ follower_id: followerId, following_id: followingId });
  return { error };
}

export async function unfollowProfile({ supabase, followerId, followingId }) {
  if (!followerId || !followingId) return { error: new Error("invalid-unfollow") };
  const { error } = await supabase.from("profile_follows").delete().eq("follower_id", followerId).eq("following_id", followingId);
  return { error };
}

/**
 * Actividad reciente (vistas) de usuarios que el usuario actual sigue.
 * @returns {Promise<{ actorId: string, actorUsername: string, watchedAt: string, title: object }[]>}
 */
export async function fetchFollowingActivityFeed({ supabase, limit = 20, offset = 0 }) {
  const { data, error } = await supabase.rpc("following_activity_feed", {
    page_limit: limit,
    page_offset: offset,
  });
  if (error) throw error;
  return (data || [])
    .map((row) => {
      const title = row.title && typeof row.title === "object" ? row.title : null;
      return {
        actorId: row.actor_id,
        actorUsername: String(row.actor_username || "").trim(),
        watchedAt: row.watched_at ? String(row.watched_at) : "",
        title,
      };
    })
    .filter((r) => r.title && r.title.id != null);
}

export async function fetchProfileFollowCounts({ supabase, profileUserId }) {
  if (!profileUserId) return { followers: 0, following: 0 };
  const { data, error } = await supabase.rpc("profile_follow_counts", {
    profile_user_id: profileUserId,
  });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return { followers: 0, following: 0 };
  return {
    followers: Number(row.followers) || 0,
    following: Number(row.following) || 0,
  };
}
