// API del historial + página principal con los datos ya incrustados.
// Solo entran las cuentas de Google de ALLOWED_USERS (wrangler.jsonc).
import {
  allowedUsers,
  handleAuth,
  sessionUser,
  unauthorized,
} from "./auth.js";

const USERS = ["Angel", "Nelson", "Anais"];
const TYPES = ["expense", "settlement"];
const COLUMNS =
  "id, type, description, amount, paid_by, contribution, split_people, split_paid_parts, split, created_at";

const json = (data, init = {}) =>
  new Response(JSON.stringify(data), {
    ...init,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...(init.headers || {}),
    },
  });

const fail = (status, error) => json({ error }, { status });

async function listRecords(env) {
  const { results } = await env.DB.prepare(
    `SELECT ${COLUMNS} FROM records ORDER BY created_at ASC`,
  ).all();
  return results;
}

async function etagFor(text) {
  const digest = await crypto.subtle.digest(
    "SHA-1",
    new TextEncoder().encode(text),
  );
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `"${hex}"`;
}

const isPosInt = (v) => Number.isInteger(v) && v >= 0;

// Valida los campos comunes; devuelve un mensaje de error o null.
function validate(body, { partial = false } = {}) {
  const has = (k) => body[k] !== undefined;
  if (!partial || has("description")) {
    if (typeof body.description !== "string" || !body.description.trim())
      return "description requerida";
    if (body.description.length > 200) return "description demasiado larga";
  }
  if (!partial || has("amount")) {
    if (typeof body.amount !== "number" || !(body.amount > 0) || body.amount > 1e7)
      return "amount inválido";
  }
  if (!partial || has("contribution")) {
    if (typeof body.contribution !== "number" || !Number.isFinite(body.contribution))
      return "contribution inválida";
  }
  for (const k of ["split_people", "split_paid_parts"]) {
    if (has(k) && body[k] !== null && !isPosInt(body[k])) return `${k} inválido`;
  }
  if (has("split") && body.split !== null) {
    const error = validateSplit(body.split);
    if (error) return error;
  }
  if (partial && has("paid_by") && !USERS.includes(body.paid_by)) return "paid_by inválido";
  if (!partial) {
    if (!TYPES.includes(body.type)) return "type inválido";
    if (!USERS.includes(body.paid_by)) return "paid_by inválido";
  }
  return null;
}

// split = { amounts: {persona: lo que le tocaba}, shares: {persona: lo que le
// debe a quien pagó} } (los de antes guardaban parts/fixed en vez de amounts)
function validateSplit(split) {
  if (typeof split !== "object" || Array.isArray(split)) return "split inválido";
  const okMap = (m, check) =>
    m && typeof m === "object" && !Array.isArray(m) &&
    Object.entries(m).every(([k, v]) => USERS.includes(k) && check(v));
  if (!okMap(split.shares, (v) => typeof v === "number" && v >= 0 && v <= 1e7))
    return "split.shares inválido";
  if (split.parts !== undefined && split.parts !== null &&
      !okMap(split.parts, (v) => isPosInt(v) && v <= 100))
    return "split.parts inválido";
  if (split.amounts !== undefined && split.amounts !== null &&
      !okMap(split.amounts, (v) => typeof v === "number" && v >= 0 && v <= 1e7))
    return "split.amounts inválido";
  if (split.fixed !== undefined && split.fixed !== null &&
      !(typeof split.fixed === "number" && split.fixed >= 0 && split.fixed <= 1e7))
    return "split.fixed inválido";
  return null;
}

const splitText = (split) =>
  split
    ? JSON.stringify({
        ...(split.amounts ? { amounts: split.amounts } : {}),
        ...(split.parts ? { parts: split.parts, fixed: split.fixed ?? null } : {}),
        shares: split.shares,
      })
    : null;

async function handleApi(request, env, url) {
  if (url.pathname === "/api/me") {
    const user = await sessionUser(request, env);
    return user ? json({ user }) : unauthorized();
  }
  if (!(await sessionUser(request, env))) return unauthorized();

  const match = url.pathname.match(/^\/api\/records(?:\/([\w-]+))?\/?$/);
  if (!match) return fail(404, "no encontrado");
  const id = match[1];
  const method = request.method;

  if (!id && method === "GET") {
    const text = JSON.stringify(await listRecords(env));
    const etag = await etagFor(text);
    if (request.headers.get("if-none-match") === etag)
      return new Response(null, { status: 304, headers: { etag, "cache-control": "no-store" } });
    return new Response(text, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        etag,
      },
    });
  }

  let body = {};
  if (method === "POST" || method === "PATCH") {
    try {
      body = await request.json();
    } catch {
      return fail(400, "JSON inválido");
    }
    if (!body || typeof body !== "object") return fail(400, "JSON inválido");
  }

  if (!id && method === "POST") {
    const error = validate(body);
    if (error) return fail(400, error);
    // el cliente manda su propio id: si la misma petición llega dos veces
    // (doble clic, reintento por mala conexión) no se duplica el registro
    const recordId =
      typeof body.id === "string" && /^[\w-]{8,64}$/.test(body.id)
        ? body.id
        : crypto.randomUUID();
    const row = await env.DB.prepare(
      `INSERT INTO records (id, type, description, amount, paid_by, contribution, split_people, split_paid_parts, split)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO NOTHING
       RETURNING ${COLUMNS}`,
    )
      .bind(
        recordId,
        body.type,
        body.description.trim(),
        body.amount,
        body.paid_by,
        body.contribution,
        body.split_people ?? null,
        body.split_paid_parts ?? null,
        splitText(body.split),
      )
      .first();
    if (!row) {
      const existing = await env.DB.prepare(
        `SELECT ${COLUMNS} FROM records WHERE id = ?`,
      )
        .bind(recordId)
        .first();
      return json(existing, { status: 200 });
    }
    return json(row, { status: 201 });
  }

  if (id && method === "PATCH") {
    const error = validate(body, { partial: true });
    if (error) return fail(400, error);
    const fields = ["description", "amount", "paid_by", "contribution", "split_people", "split_paid_parts", "split"]
      .filter((k) => body[k] !== undefined);
    if (!fields.length) return fail(400, "nada que actualizar");
    const values = fields.map((k) =>
      k === "description" ? body[k].trim() : k === "split" ? splitText(body[k]) : body[k],
    );
    const row = await env.DB.prepare(
      `UPDATE records SET ${fields.map((k) => `${k} = ?`).join(", ")}
       WHERE id = ? RETURNING ${COLUMNS}`,
    )
      .bind(...values, id)
      .first();
    return row ? json(row) : fail(404, "no encontrado");
  }

  if (id && method === "DELETE") {
    await env.DB.prepare("DELETE FROM records WHERE id = ?").bind(id).run();
    return new Response(null, { status: 204 });
  }

  return fail(405, "método no permitido");
}

const embed = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

// Incrusta quién entró y, si hay sesión, el historial en el HTML para que la
// primera pintura ya tenga datos.
async function serveIndex(request, env, url) {
  const assetUrl = new URL("/", url);
  const user = await sessionUser(request, env);
  const [asset, records] = await Promise.all([
    env.ASSETS.fetch(new Request(assetUrl, { headers: request.headers })),
    user ? listRecords(env).catch(() => null) : null,
  ]);
  if (!asset.ok) return asset;
  const html = await asset.text();
  const auth = {
    user,
    configured: Boolean(env.GOOGLE_CLIENT_ID && env.SESSION_SECRET && Object.keys(allowedUsers(env)).length),
  };
  let inject = `<script>window.__AUTH__=${embed(auth)}</script>`;
  if (records)
    inject += `<script>window.__INITIAL_RECORDS__=${embed({ at: Date.now(), rows: records })}</script>`;
  const out = html.replace("<!--INITIAL_RECORDS-->", inject);
  return new Response(out, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache",
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/auth/")) return await handleAuth(request, env, url);
      if (url.pathname.startsWith("/api/")) return await handleApi(request, env, url);
      if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html"))
        return await serveIndex(request, env, url);
      return env.ASSETS.fetch(request);
    } catch (err) {
      console.error(err);
      return url.pathname.startsWith("/api/")
        ? fail(500, "error del servidor")
        : env.ASSETS.fetch(request);
    }
  },
};
