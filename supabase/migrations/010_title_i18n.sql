alter table public.titles
  add column if not exists title_i18n jsonb;
