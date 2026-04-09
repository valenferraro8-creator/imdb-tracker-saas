-- Zoom mínimo del banner = 1 (imagen llena el área con cover; valores < 1 dejaban bandas vacías)
update public.profiles
set banner_zoom = 1
where banner_zoom is not null
  and banner_zoom < 1;
