alter table public.user_progress
  add column if not exists episodes_watched int;

comment on column public.user_progress.episodes_watched is 'TV series: episodes watched count (0..total).';
