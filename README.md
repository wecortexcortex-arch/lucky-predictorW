# Racha · Tu suerte en números

Aplicación web PWA (responsiva para escritorio, tablet y móvil, con modo offline y sincronización automática) para registrar pronósticos deportivos, forex, acciones, criptomonedas, oro y decisiones personalizadas, medir aciertos/fallos, buscar eventos activos o próximos con Parallel y analizarlos con 9 proveedores de IA del lado del servidor.

## Servicios utilizados (ya integrados)

- **Autenticación e historial privado:** Firebase Authentication (Google) y Cloud Firestore (`firebase-applet-config.json` + `firestore.rules`).
- **Búsqueda web en tiempo real:** Parallel Search API (`/v1/search`) con extracción de eventos activos/próximos.
- **Proveedores LLM en servidor:** Google Gemini, NVIDIA NIM, Groq, OpenRouter, OpenCode, Mistral, Z.ai, SambaNova y Cloudflare Workers AI.

## Variables de entorno del servidor

Copia `.env.example` a `.env` (o agrégalas en el panel de tu hosting; nunca expongas claves en el navegador):

- `PARALLEL_API_KEY` (requerida para buscar eventos y mercados en vivo)
- Proveedores de IA (configura al menos uno):
  - `GEMINI_API_KEY`
  - `NVIDIA_API_KEY`
  - `GROQ_API_KEY`
  - `OPENROUTER_API_KEY`
  - `OPENCODE_API_KEY`
  - `MISTRAL_API_KEY`
  - `ZAI_API_KEY`
  - `SAMBANOVA_API_KEY`
  - `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`

## Paso obligatorio tras desplegar (Google Sign-In)

Cuando publiques la app en tu dominio final (por ejemplo `tu-app.vercel.app`, `.netlify.app`, `.onrender.com` o `.workers.dev`), entra a **Firebase Console → Authentication → Settings → Authorized domains** y agrega ese dominio para que el acceso con Google funcione sin bloqueos.

## Despliegue en plataformas gratuitas

El proyecto usa Nitro sobre TanStack Start + Vite, compatible con múltiples proveedores sin cambiar ningún servicio:

### 1. Vercel (Plan Hobby gratuito)
1. Sube este repositorio a GitHub e impórtalo en Vercel (`vercel.json` ya está incluido).
2. Vercel detecta `VERCEL=1` y genera automáticamente `.vercel/output` con SSR, `/_serverFn/*` y archivos PWA.
3. Agrega tus variables de entorno en **Project Settings → Environment Variables** y redespliega.

### 2. Render / Railway / Koyeb / VPS Node (gratuito)
- **Build Command:** `npm install && npm run build:node`
- **Start Command:** `npm start`
- Configura las variables de entorno en el panel del servicio (`PORT` es asignado automáticamente por la plataforma).

### 3. Netlify (gratuito)
- **Build Command:** `npm run build` (Nitro detecta Netlify automáticamente y genera funciones compatibles).

### 4. Cloudflare Workers / Pages
- **Build Command:** `npm run build` (usa el preset por defecto `cloudflare-module` en `.output/`).

## Desarrollo local

```sh
npm install
cp .env.example .env
npm run dev
```
