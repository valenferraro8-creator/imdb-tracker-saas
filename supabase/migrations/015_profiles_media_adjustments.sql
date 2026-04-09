alter table public.profiles
  add column if not exists avatar_pos_x numeric(5,2) not null default 50,
  add column if not exists avatar_pos_y numeric(5,2) not null default 50,
  add column if not exists avatar_zoom numeric(4,2) not null default 1,
  add column if not exists banner_pos_x numeric(5,2) not null default 50,
  add column if not exists banner_pos_y numeric(5,2) not null default 50,
  add column if not exists banner_zoom numeric(4,2) not null default 1;

