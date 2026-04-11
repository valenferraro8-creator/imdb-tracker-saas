-- Índice para búsqueda por username; feed de actividad de seguidos; contadores públicos.

create extension if not exists pg_trgm;

create index if not exists idx_profiles_username_trgm
  on public.profiles
  using gin (lower(username) gin_trgm_ops);

-- Feed: últimas vistas de usuarios que el caller sigue (solo autenticado).
create or replace function public.following_activity_feed(page_limit int default 20, page_offset int default 0)
returns table (
  actor_id uuid,
  actor_username text,
  watched_at timestamptz,
  title jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  select
    up.user_id,
    p.username,
    up.watched_at,
    to_jsonb(t) as title
  from public.user_progress up
  inner join public.profiles p on p.id = up.user_id and coalesce(p.is_public, false) = true
  inner join public.titles t on t.id = up.title_id
  inner join public.profile_follows pf
    on pf.follower_id = auth.uid()
    and pf.following_id = up.user_id
  where coalesce(up.watched, false) = true
  order by up.watched_at desc nulls last
  limit least(coalesce(nullif(page_limit, 0), 20), 50)
  offset greatest(coalesce(page_offset, 0), 0);
$$;

grant execute on function public.following_activity_feed(int, int) to authenticated;

-- Contadores de seguidores / siguiendo (visible si el perfil es público o es el propio).
create or replace function public.profile_follow_counts(profile_user_id uuid)
returns table (
  followers int,
  following int
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  allow boolean;
begin
  allow := exists (
    select 1
    from public.profiles p
    where p.id = profile_user_id
      and (
        coalesce(p.is_public, false) = true
        or auth.uid() is not null and auth.uid() = p.id
      )
  );

  if not allow then
    return query select 0, 0;
    return;
  end if;

  return query
  select
    (select count(*)::int from public.profile_follows where following_id = profile_user_id),
    (select count(*)::int from public.profile_follows where follower_id = profile_user_id);
end;
$$;

grant execute on function public.profile_follow_counts(uuid) to anon, authenticated;
