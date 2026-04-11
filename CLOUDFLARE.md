# Despliegue en Cloudflare Pages

**Fuente de verdad del deploy actual:** este proyecto se despliega como **Cloudflare Pages** con el sitio estático en **`dist`** y las **Pages Functions** en `functions/` (handler `functions/api/[[path]].js`), reutilizando el código en `netlify/functions/`.

Las rutas de servidor en producción son **`/api/*`** (en local, Vite reescribe a las mismas handlers).

## 1. Prerrequisitos

- Cuenta en [Cloudflare](https://dash.cloudflare.com).
- En local: `npm install` (incluye `wrangler`).

## 2. Crear el proyecto Pages

En el dashboard: **Workers & Pages → Create → Pages → Connect to Git** (recomendado) o subida manual.

Configuración típica:

- **Build command:** `npm run build`
- **Build output directory:** `dist`
- **Root directory:** `/` (raíz del repo)

Cloudflare detecta la carpeta **`functions/`** en la raíz y despliega las Pages Functions junto al sitio estático.

## 3. Variables de entorno (producción)

En **Pages → tu proyecto → Settings → Environment variables**, define al menos:

| Variable | Uso |
|----------|-----|
| `SUPABASE_URL` | URL del proyecto Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | Funciones server-side (admin, sync, etc.) |
| `SUPABASE_ANON_KEY` | Si tus functions la requieren (según handlers) |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | **Build-time (Vite):** cliente Supabase en el bundle |
| `VITE_TMDB_API_KEY` | Detalle TV/películas en el cliente |
| `TMDB_API_KEY` | Backend si alguna function la usa |
| `OMDB_API_KEY` | Si aplica a tus functions |
| `ADMIN_EMAILS` | Lista separada por comas: emails que pueden llamar a endpoints admin en servidor |
| `VITE_ADMIN_EMAILS` | **Misma lista** que `ADMIN_EMAILS`: el panel admin en el **cliente** solo se muestra si el email del usuario coincide (trim + minúsculas). Mantenerlas alineadas. |

Los secretos deben marcarse como **Encrypted** en el dashboard. Las variables `VITE_*` se inyectan en el build del frontend.

Desarrollo local: copiá valores en `.env` según [`.env.example`](.env.example).

## 4. Despliegue desde la terminal

```bash
npx wrangler login
npm run pages:deploy -- --project-name=TU_PROYECTO
```

(`TU_PROYECTO` debe coincidir con el nombre del proyecto Pages en Cloudflare.)

Desarrollo local con el mismo build + Functions:

```bash
npm run pages:dev -- --project-name=TU_PROYECTO
```

## 5. Desarrollo frontend sin Cloudflare

Seguí usando **`npm run dev`**: Vite sirve el middleware que emula `/api/*` contra `netlify/functions/`.

## 6. Cron / tareas programadas

Los `schedule(...)` de Netlify (`sync-rankings.mjs`, etc.) **no se ejecutan** en Cloudflare Pages. Opciones:

1. **Cloudflare Cron Triggers** (Workers o Pages con cron) que invoquen una URL protegida (p. ej. POST a un endpoint admin con el mismo esquema de auth que ya usás en `netlify/functions`), o
2. **CI (GitHub Actions u otro)** con secretos del repo: `npm run sync:rankings` / scripts de metadata según [`package.json`](package.json), en horario fijo.
3. **Manual / máquina local** como hasta ahora.

Documentá en tu propio runbook qué URL o job ejecuta cada tarea y con qué frecuencia.

### Observabilidad

Tras un deploy, revisá **Cloudflare → Workers/Pages → Logs** si algo falla: buscá **5xx**, timeouts o rutas `/api/*` con error. Si reproducís un fallo, anotá endpoint, método y cuerpo mínimo para debugging.

## 7. `netlify.toml` y carpeta `netlify/`

Siguen siendo útiles si mantenés un despliegue en Netlify o ejecutás scripts locales; el front y las llamadas `fetch` ya usan **`/api/`** en todos los hosts.
