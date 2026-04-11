alter table public.user_progress
  add column if not exists watched_episodes jsonb;

comment on column public.user_progress.watched_episodes is 'TV series: {"1":[1,2],"2":[3]} — episode numbers watched per regular season (season_number > 0).';
