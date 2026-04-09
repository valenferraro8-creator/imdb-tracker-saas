alter table public.titles
  add column if not exists episodes_count int,
  add column if not exists series_status text;
