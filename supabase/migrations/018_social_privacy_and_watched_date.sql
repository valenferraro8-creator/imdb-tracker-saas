alter table public.profiles
  add column if not exists activity_visible boolean not null default true;

alter table public.user_progress
  add column if not exists watched_date date;

update public.user_progress
set watched_date = (watched_at at time zone 'utc')::date
where watched_date is null
  and watched_at is not null;
