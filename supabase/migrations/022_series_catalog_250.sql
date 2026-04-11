-- Lista de series: ampliar de 100 a 250 (mismo list_id `imdb_top_100_series` para no romper
-- localStorage, user_progress ni URLs; solo sube item_limit y el título mostrable en BD).
update public.lists
set
  item_limit = 250,
  title = 'IMDb Top 250 Series'
where id = 'imdb_top_100_series';
