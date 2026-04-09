alter table public.titles
  add column if not exists trailer_key text;
