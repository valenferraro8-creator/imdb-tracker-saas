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

- Hace fetch de:
  - `https://www.imdb.com/chart/top/`
  - `https://www.imdb.com/chart/toptv/`
- Parsea ranking IMDb
- Enriquece posters/metadatos via TMDB (imdb_id -> find endpoint)
- Hace upsert en `titles` y reemplaza `list_items` por ranking vigente

En Netlify, la funcion se ejecuta diariamente a las 05:00 UTC.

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

`netlify.toml` ya incluye:
- configuracion de build/functions
- redirect SPA
