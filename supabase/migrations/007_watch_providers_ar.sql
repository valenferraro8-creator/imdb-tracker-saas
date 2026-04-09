alter table public.titles
  add column if not exists watch_providers_ar jsonb;
