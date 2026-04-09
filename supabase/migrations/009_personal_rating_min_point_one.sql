alter table public.user_progress
  drop constraint if exists user_progress_personal_rating_range;

alter table public.user_progress
  add constraint user_progress_personal_rating_range
  check (personal_rating is null or (personal_rating >= 0.1 and personal_rating <= 10));
