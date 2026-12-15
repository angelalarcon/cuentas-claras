// Login con Google (OpenID Connect, flujo id_token + form_post: no hace falta
// secreto de cliente). Solo entran los correos de ALLOWED_USERS y la sesión
// es una cookie firmada con SESSION_SECRET.
//
//   GET  /auth/login?as=anais  -> redirige a Google (sugiere el correo de Anaís)
//   POST /auth/callback        -> Google devuelve el id_token; se verifica y
//                                 se crea la sesión
//   GET  /auth/logout          -> borra la sesión

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISSUERS = ["accounts.google.com", "https://accounts.google.com"];
const SESSION_COOKIE = "cc_session";
const NONCE_COOKIE = "cc_nonce";
const SESSION_DAYS = 180;

const enc = new TextEncoder();

function b64urlEncode(bytes) {
  let bin = "";
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(text) {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const decodeJson = (part) => JSON.parse(new TextDecoder().decode(b64urlDecode(part)));

// {"correo@gmail.com": "Angel", ...}; acepta objeto o texto JSON
export function allowedUsers(env) {
  let map = env.ALLOWED_USERS || {};
  if (typeof map === "string") {
    try {
      map = JSON.parse(map);
    } catch {
      map = {};
    }
  }
  const out = {};
  for (const [email, user] of Object.entries(map))
    out[String(email).trim().toLowerCase()] = user;
  return out;
}

function parseCookies(request) {
  const out = {};
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function cookie(name, value, { maxAge, sameSite = "Lax" } = {}) {
  return [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    "Secure",
    `SameSite=${sameSite}`,
    `Max-Age=${maxAge}`,
  ].join("; ");
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function signSession(env, data) {
  const body = b64urlEncode(enc.encode(JSON.stringify(data)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env.SESSION_SECRET), enc.encode(body));
  return `${body}.${b64urlEncode(sig)}`;
}

const isLocal = (url) => ["localhost", "127.0.0.1"].includes(url.hostname);

// Devuelve "Angel" | "Nelson" | "Anais" si hay una sesión válida, o null.
export async function sessionUser(request, env) {
  // solo para desarrollo local (npm run dev): DEV_USER en .dev.vars
  if (env.DEV_USER && isLocal(new URL(request.url))) return env.DEV_USER;
  if (!env.SESSION_SECRET) return null;
  const raw = parseCookies(request)[SESSION_COOKIE];
  if (!raw) return null;
  const [body, sig] = raw.split(".");
  if (!body || !sig) return null;
  try {
    const ok = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(env.SESSION_SECRET),
      b64urlDecode(sig),
      enc.encode(body),
    );
    if (!ok) return null;
    const data = decodeJson(body);
    if (!(data.exp > Date.now() / 1000)) return null;
    // si alguien sale de la lista de permitidos, su sesión deja de valer
    const user = allowedUsers(env)[data.email];
    return user && user === data.user ? user : null;
  } catch {
    return null;
  }
}

export const unauthorized = () =>
  new Response(JSON.stringify({ error: "no has iniciado sesión" }), {
    status: 401,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

// claves públicas de Google, guardadas en memoria lo que diga su cache-control
let certsCache = { at: 0, maxAge: 0, keys: [] };
async function googleKeys(force = false) {
  const now = Date.now();
  if (!force && certsCache.keys.length && now - certsCache.at < certsCache.maxAge)
    return certsCache.keys;
  const res = await fetch(GOOGLE_CERTS_URL);
  if (!res.ok) throw new Error(`certs HTTP ${res.status}`);
  const { keys } = await res.json();
  const m = /max-age=(\d+)/.exec(res.headers.get("cache-control") || "");
  certsCache = { at: now, maxAge: (m ? Number(m[1]) : 3600) * 1000, keys };
  return keys;
}

// Verifica firma y campos del id_token de Google; devuelve sus datos.
export async function verifyGoogleIdToken(token, env, nonce) {
  const parts = String(token).split(".");
  if (parts.length !== 3) throw new Error("token mal formado");
  const header = decodeJson(parts[0]);
  if (header.alg !== "RS256") throw new Error("algoritmo no soportado");
  let jwk = (await googleKeys()).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await googleKeys(true)).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("clave desconocida");
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlDecode(parts[2]),
    enc.encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) throw new Error("firma inválida");
  const claims = decodeJson(parts[1]);
  const now = Date.now() / 1000;
  if (!GOOGLE_ISSUERS.includes(claims.iss)) throw new Error("emisor inválido");
  if (claims.aud !== env.GOOGLE_CLIENT_ID) throw new Error("audiencia inválida");
  if (!(claims.exp > now - 60)) throw new Error("token caducado");
  if (!claims.nonce || claims.nonce !== nonce) throw new Error("nonce inválido");
  if (claims.email_verified !== true && claims.email_verified !== "true")
    throw new Error("correo sin verificar");
  return claims;
}

const redirect = (location, cookies = []) => {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 303, headers });
};

export async function handleAuth(request, env, url) {
  const origin = url.origin;
  const users = allowedUsers(env);

  if (url.pathname === "/auth/login" && request.method === "GET") {
    if (!env.GOOGLE_CLIENT_ID || !env.SESSION_SECRET || !Object.keys(users).length)
      return redirect(`${origin}/?error=config`);
    const nonce = b64urlEncode(crypto.getRandomValues(new Uint8Array(24)));
    const params = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: `${origin}/auth/callback`,
      response_type: "id_token",
      response_mode: "form_post",
      scope: "openid email",
      nonce,
      prompt: "select_account",
    });
    // "Soy Anaís" -> Google propone directamente la cuenta de Anaís
    const as = (url.searchParams.get("as") || "").toLowerCase();
    const hint = Object.entries(users).find(([, u]) => u.toLowerCase() === as);
    if (hint) params.set("login_hint", hint[0]);
    // Google vuelve con un POST desde su dominio: la cookie del nonce
    // necesita SameSite=None para viajar en esa petición
    return redirect(`${GOOGLE_AUTH_URL}?${params}`, [
      cookie(NONCE_COOKIE, nonce, { maxAge: 600, sameSite: "None" }),
    ]);
  }

  if (url.pathname === "/auth/callback" && request.method === "POST") {
    const clearNonce = cookie(NONCE_COOKIE, "", { maxAge: 0, sameSite: "None" });
    const nonce = parseCookies(request)[NONCE_COOKIE];
    let claims;
    try {
      const form = await request.formData();
      if (form.get("error")) return redirect(`${origin}/?error=cancelled`, [clearNonce]);
      claims = await verifyGoogleIdToken(form.get("id_token"), env, nonce);
    } catch (err) {
      console.error("login:", err.message);
      return redirect(`${origin}/?error=login`, [clearNonce]);
    }
    const email = String(claims.email || "").toLowerCase();
    const user = users[email];
    if (!user) return redirect(`${origin}/?error=not_allowed`, [clearNonce]);
    const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
    const session = await signSession(env, { email, user, exp });
    return redirect(`${origin}/`, [
      clearNonce,
      cookie(SESSION_COOKIE, session, { maxAge: SESSION_DAYS * 86400 }),
    ]);
  }

  if (url.pathname === "/auth/logout") {
    return redirect(`${origin}/?logout=1`, [cookie(SESSION_COOKIE, "", { maxAge: 0 })]);
  }

  return new Response("no encontrado", { status: 404 });
}
