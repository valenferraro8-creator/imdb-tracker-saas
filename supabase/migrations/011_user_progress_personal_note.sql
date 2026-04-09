alter table public.user_progress
  add column if not exists personal_note text;

