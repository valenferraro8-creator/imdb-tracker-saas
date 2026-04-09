alter table public.user_progress
  add column if not exists completed_seasons integer[];

comment on column public.user_progress.completed_seasons is 'TV series: season_number values marked fully watched; episodes_watched should match sum of those seasons episode_count.';
