alter table public.titles
  add column if not exists overview_i18n jsonb;

update public.titles
set overview_i18n = jsonb_strip_nulls(
  coalesce(overview_i18n, '{}'::jsonb) ||
  case
    when overview is not null and btrim(overview) <> '' then jsonb_build_object('en', overview)
    else '{}'::jsonb
  end
)
where overview_i18n is null
   or overview_i18n = '{}'::jsonb
   or not (overview_i18n ? 'en');
