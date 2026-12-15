# Cuentas claras

App para llevar las cuentas entre Angel, Nelson y Anaís. Corre en **Cloudflare**:

- **Worker** (`src/worker.js`): sirve la página y la API `/api/records`. Al pedir
  la página incrusta el historial en el HTML para que se vea al instante.
- **Login con Google** (`src/auth.js`): solo entran los correos de
  `ALLOWED_USERS` en `wrangler.jsonc`, y cada correo dice quién eres.
- **D1** (`cuentas-claras`): base de datos SQLite con la tabla `records`
  (`migrations/`). No se pausa por inactividad.
- **Frontend** (`public/`): `npm run build` compila Tailwind, convierte los
  iconos a SVG, copia las fuentes y deja todo en `dist/`.

## Comandos

```bash
npm install
npm run dev        # build + servidor local con D1 local (http://localhost:8787)
npm run deploy     # build + despliegue a Cloudflare
npm run db:migrate # aplica migraciones nuevas a la base de datos remota
```

## Login con Google (una sola vez)

1. En [Google Cloud Console](https://console.cloud.google.com/apis/credentials)
   crea un **ID de cliente de OAuth** de tipo *Aplicación web* con este URI de
   redirección autorizado:
   `https://cuentas-claras.angelalarcon-aa.workers.dev/auth/callback`
   (en la pantalla de consentimiento basta con el ámbito `email`; si queda en
   modo *Prueba*, añade los tres correos como usuarios de prueba).
2. Pega el ID de cliente en `GOOGLE_CLIENT_ID` de `wrangler.jsonc`.
3. Crea el secreto que firma las sesiones:
   `openssl rand -base64 32 | npx wrangler secret put SESSION_SECRET`
4. `npm run db:migrate && npm run deploy`

Para desarrollo local crea `.dev.vars` con `DEV_USER=Angel` (solo vale en
`localhost`) y `SESSION_SECRET=lo-que-sea`.

El avatar de Anaís sale de `scripts/anais-avatar.svg`
(`node scripts/render-avatar.mjs` lo convierte en `public/assets/anais.webp`).

`wrangler` necesita `CLOUDFLARE_API_TOKEN` y `CLOUDFLARE_ACCOUNT_ID` (o `wrangler login`).

URL: https://cuentas-claras.angelalarcon-aa.workers.dev/?user=angel
