create table if not exists public.activity_interactions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  title_id bigint not null references public.titles(id) on delete cascade,
  interaction_type text not null check (interaction_type in ('like', 'comment')),
  comment_text text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists uq_activity_like_per_title_user
  on public.activity_interactions(user_id, title_id, interaction_type)
  where interaction_type = 'like';

create index if not exists idx_activity_interactions_user_title
  on public.activity_interactions(user_id, title_id, created_at desc);

drop trigger if exists trg_activity_interactions_updated_at on public.activity_interactions;
create trigger trg_activity_interactions_updated_at
before update on public.activity_interactions
for each row execute function public.set_updated_at();

alter table public.activity_interactions enable row level security;

drop policy if exists "Users manage own activity interactions" on public.activity_interactions;
create policy "Users manage own activity interactions"
on public.activity_interactions for all
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "Public read activity interactions for public profiles" on public.activity_interactions;
create policy "Public read activity interactions for public profiles"
on public.activity_interactions for select
using (
  auth.uid() = user_id
  or exists (
    select 1
    from public.profiles p
    where p.id = public.activity_interactions.user_id
      and p.is_public = true
  )
);

