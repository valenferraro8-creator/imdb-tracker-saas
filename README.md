# IMDb Tracker Social

Aplicacion web multiusuario para seguir progreso de:
- IMDb Top 250 Movies
- IMDb Top 100 Series

Incluye autenticacion con Supabase, persistencia por usuario, y sincronizacion diaria del ranking (IMDb + TMDB).

## Stack

- Frontend: Vite + Vanilla JS
- Auth/DB: Supabase (Postgres + RLS + Realtime)
- Hosting/Scheduler: Netlify + Scheduled Function

## Variables de entorno

Copiar `.env.example` a `.env` para desarrollo local:

```bash
VITE_SUPABASE_URL=...
VITE_SUPABASE_ANON_KEY=...

SUPABASE_URL=...
SUPABASE_SERVICE_ROLE_KEY=...
TMDB_API_KEY=...
OMDB_API_KEY=...
IMDB_CHARTS_PROVIDER=html
IMDB_CHARTS_BASE_URL=https://tv-api.com/en/API
IMDB_CHARTS_API_KEY=...
IMDB_DATASETS_BASE_URL=https://datasets.imdbws.com
```

## Base de datos (Supabase)

Ejecutar la migracion SQL:

- `supabase/migrations/001_init.sql`

La migracion crea:
- tablas: `profiles`, `lists`, `titles`, `list_items`, `user_progress`
- indices y triggers de `updated_at`
- politicas RLS
- listas iniciales (`imdb_top_250_movies`, `imdb_top_100_series`)

## Desarrollo local

```bash
npm install
npm run dev
```

## Sincronizacion de rankings

Funcion: `netlify/functions/sync-rankings.mjs`

- Fuente canónica de ranking IMDb:
  - `IMDB_CHARTS_PROVIDER=imdb_api_com` usa API JSON (`Top250Movies` / `Top250TVs`)
  - `IMDB_CHARTS_PROVIDER=html` usa parsing HTML clásico (menos confiable por bloqueos WAF)
- Parsea ranking IMDb (canónico) y toma:
  - Top 250 películas
  - Top 100 series (recortado desde Top250TVs)
- Enriquece posters/metadatos via TMDB (imdb_id -> find endpoint)
- Hace upsert en `titles` y reemplaza `list_items` por ranking vigente

En Netlify, la funcion se ejecuta diariamente a las 05:00 UTC.

## Backfill de metadata (batch)

Funcion/script: `netlify/functions/backfill-title-metadata.mjs`

Objetivo:
- recorrer titulos con metadata incompleta,
- completar `vote_average`, `vote_count`, `runtime_minutes`, `genres`, `overview`,
- usar **IMDb datasets oficiales** como fuente canonica para:
  - `vote_average`
  - `vote_count`
  - `runtime_minutes`
  - `genres`
- completar `overview` via OMDb (`plot=full`) cuando falte (IMDb datasets no incluyen sinopsis).

Ejecucion manual local:

```bash
npm run sync:metadata
```

Batch tuning por variables de entorno:
- `METADATA_BATCH_SIZE` (default `20`)
- `METADATA_CONCURRENCY` (default `5`)
- `METADATA_MAX_ITEMS` (default `300`)
- `IMDB_DATASETS_BASE_URL` (default `https://datasets.imdbws.com`)

Automatizacion:
- `sync-rankings.mjs` dispara el backfill automaticamente al final de cada sync diario
  (se puede desactivar con `METADATA_BACKFILL_AFTER_SYNC=0`).
- tambien existe un schedule dedicado en `backfill-title-metadata.mjs` a las 05:30 UTC.
- existe ademas un schedule de **full refresh semanal** en `weekly-full-metadata-refresh.mjs` (domingo 06:00 UTC).

Full refresh manual (forzar revalidacion completa):

```bash
npm run sync:metadata:full
```

Tuning de full refresh semanal:
- `METADATA_WEEKLY_FULL_MAX_ITEMS` (default `5000`)
- `METADATA_WEEKLY_FULL_BATCH_SIZE` (default `40`)
- `METADATA_WEEKLY_FULL_CONCURRENCY` (default `8`)

## Deploy en Netlify

1. Conectar repositorio en Netlify.
2. Build command: `npm run build`.
3. Publish directory: `dist`.
4. Configurar env vars:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `TMDB_API_KEY`
   - `OMDB_API_KEY` (para sinopsis completa por IMDb ID)
   - `IMDB_CHARTS_PROVIDER` (`imdb_api_com` recomendado)
   - `IMDB_CHARTS_API_KEY` (si `imdb_api_com`)
   - `IMDB_CHARTS_BASE_URL` (opcional)
   - `IMDB_DATASETS_BASE_URL` (opcional)
   - `METADATA_BACKFILL_AFTER_SYNC` (opcional, default `1`)

`netlify.toml` ya incluye:
- configuracion de build/functions
- redirect SPA
