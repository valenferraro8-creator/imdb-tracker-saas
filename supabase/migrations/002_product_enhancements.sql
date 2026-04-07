alter table public.profiles
  add column if not exists username text unique,
  add column if not exists preferred_language text not null default 'es' check (preferred_language in ('es', 'en')),
  add column if not exists is_public boolean not null default false;

alter table public.titles
  add column if not exists vote_average numeric(4,2),
  add column if not exists vote_count int,
  add column if not exists overview text,
  add column if not exists genres jsonb,
  add column if not exists runtime_minutes int,
  add column if not exists backdrop_path text;

create table if not exists public.sync_runs (
  id bigint generated always as identity primary key,
  list_id text not null references public.lists(id) on delete cascade,
  source text not null,
  status text not null check (status in ('ok', 'error')),
  found_count int not null default 0,
  imported_count int not null default 0,
  error_message text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists idx_sync_runs_list_started_at
  on public.sync_runs(list_id, started_at desc);

drop trigger if exists trg_sync_runs_updated_at on public.sync_runs;

drop policy if exists "Authenticated read lists" on public.lists;
create policy "Public read lists"
on public.lists for select
using (true);

drop policy if exists "Authenticated read titles" on public.titles;
create policy "Public read titles"
on public.titles for select
using (true);

drop policy if exists "Authenticated read list_items" on public.list_items;
create policy "Public read list_items"
on public.list_items for select
using (true);

drop policy if exists "Profiles are self-readable" on public.profiles;
create policy "Profiles are self-readable"
on public.profiles for select
using (auth.uid() = id or is_public = true);

drop policy if exists "Public read progress for public profiles" on public.user_progress;
create policy "Public read progress for public profiles"
on public.user_progress for select
using (
  auth.uid() = user_id
  or exists (
    select 1
    from public.profiles p
    where p.id = public.user_progress.user_id
      and p.is_public = true
  )
);
