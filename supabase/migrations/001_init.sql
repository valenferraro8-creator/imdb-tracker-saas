create extension if not exists "pgcrypto";

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.lists (
  id text primary key,
  title text not null,
  item_limit int not null check (item_limit > 0),
  media_type text not null check (media_type in ('movie', 'series')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.titles (
  id bigint generated always as identity primary key,
  imdb_id text not null unique,
  title_type text not null check (title_type in ('movie', 'series')),
  name text not null,
  release_year int,
  tmdb_id bigint,
  poster_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.list_items (
  list_id text not null references public.lists(id) on delete cascade,
  title_id bigint not null references public.titles(id) on delete cascade,
  rank int not null check (rank > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (list_id, title_id),
  unique (list_id, rank)
);

create table if not exists public.user_progress (
  user_id uuid not null references auth.users(id) on delete cascade,
  title_id bigint not null references public.titles(id) on delete cascade,
  watched boolean not null default true,
  watched_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, title_id)
);

create index if not exists idx_titles_imdb_id on public.titles(imdb_id);
create index if not exists idx_list_items_rank on public.list_items(list_id, rank);
create index if not exists idx_user_progress_user on public.user_progress(user_id, watched);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists trg_lists_updated_at on public.lists;
create trigger trg_lists_updated_at
before update on public.lists
for each row execute function public.set_updated_at();

drop trigger if exists trg_titles_updated_at on public.titles;
create trigger trg_titles_updated_at
before update on public.titles
for each row execute function public.set_updated_at();

drop trigger if exists trg_list_items_updated_at on public.list_items;
create trigger trg_list_items_updated_at
before update on public.list_items
for each row execute function public.set_updated_at();

drop trigger if exists trg_user_progress_updated_at on public.user_progress;
create trigger trg_user_progress_updated_at
before update on public.user_progress
for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, new.email)
  on conflict (id) do update
    set email = excluded.email;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

alter table public.profiles enable row level security;
alter table public.user_progress enable row level security;
alter table public.lists enable row level security;
alter table public.titles enable row level security;
alter table public.list_items enable row level security;

drop policy if exists "Profiles are self-readable" on public.profiles;
create policy "Profiles are self-readable"
on public.profiles for select
using (auth.uid() = id);

drop policy if exists "Profiles are self-updatable" on public.profiles;
create policy "Profiles are self-updatable"
on public.profiles for update
using (auth.uid() = id)
with check (auth.uid() = id);

drop policy if exists "Users manage own progress" on public.user_progress;
create policy "Users manage own progress"
on public.user_progress for all
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "Authenticated read lists" on public.lists;
create policy "Authenticated read lists"
on public.lists for select
using (auth.role() = 'authenticated');

drop policy if exists "Authenticated read titles" on public.titles;
create policy "Authenticated read titles"
on public.titles for select
using (auth.role() = 'authenticated');

drop policy if exists "Authenticated read list_items" on public.list_items;
create policy "Authenticated read list_items"
on public.list_items for select
using (auth.role() = 'authenticated');

insert into public.lists (id, title, item_limit, media_type)
values
  ('imdb_top_250_movies', 'IMDb Top 250 Movies', 250, 'movie'),
  ('imdb_top_100_series', 'IMDb Top 100 Series', 100, 'series')
on conflict (id) do update
set
  title = excluded.title,
  item_limit = excluded.item_limit,
  media_type = excluded.media_type;

alter publication supabase_realtime add table public.user_progress;
