-- Seguimiento unidireccional entre perfiles públicos (fase social).

create table if not exists public.profile_follows (
  follower_id uuid not null references auth.users(id) on delete cascade,
  following_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, following_id),
  constraint profile_follows_no_self check (follower_id <> following_id)
);

create index if not exists idx_profile_follows_follower on public.profile_follows(follower_id);
create index if not exists idx_profile_follows_following on public.profile_follows(following_id);

create or replace function public.enforce_follow_target_public()
returns trigger
language plpgsql
as $$
begin
  if not exists (
    select 1
    from public.profiles p
    where p.id = new.following_id
      and coalesce(p.is_public, false) = true
  ) then
    raise exception 'FOLLOW_TARGET_NOT_PUBLIC';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profile_follows_enforce_public on public.profile_follows;
create trigger trg_profile_follows_enforce_public
before insert on public.profile_follows
for each row execute function public.enforce_follow_target_public();

alter table public.profile_follows enable row level security;

drop policy if exists "profile_follows_select_participant" on public.profile_follows;
create policy "profile_follows_select_participant"
on public.profile_follows for select
using (
  auth.uid() = follower_id
  or auth.uid() = following_id
);

drop policy if exists "profile_follows_insert_own" on public.profile_follows;
create policy "profile_follows_insert_own"
on public.profile_follows for insert
with check (auth.uid() = follower_id);

drop policy if exists "profile_follows_delete_own" on public.profile_follows;
create policy "profile_follows_delete_own"
on public.profile_follows for delete
using (auth.uid() = follower_id);

-- Búsqueda de perfiles públicos (solo usuarios autenticados; mitiga abuso).
create or replace function public.search_public_profiles(search_query text, result_limit int default 20)
returns table (
  id uuid,
  username text,
  avatar_url text,
  bio text
)
language sql
security definer
set search_path = public
stable
as $$
  select
    p.id,
    p.username,
    p.avatar_url,
    left(coalesce(p.bio, ''), 200) as bio
  from public.profiles p
  where coalesce(p.is_public, false) = true
    and p.username is not null
    and length(trim(p.username)) > 0
    and length(trim(search_query)) >= 1
    and p.username ilike '%' || trim(search_query) || '%'
    and p.id <> auth.uid()
  order by p.username asc
  limit least(coalesce(nullif(result_limit, 0), 20), 50);
$$;

grant execute on function public.search_public_profiles(text, int) to authenticated;
