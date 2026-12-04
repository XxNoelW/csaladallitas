/**
 * Családállítás site API – Cloudflare Worker + D1 (a NEW worker, separate from pixelish-launcher-accounts).
 *
 *   GET    /api/health
 *   POST   /api/auth/register        {username, email?, password}
 *   POST   /api/auth/login           {identifier, password}      identifier = username or email
 *   POST   /api/auth/logout
 *   GET    /api/me
 *   GET    /api/slots                public list (no names), "mine" flag when logged in
 *   POST   /api/slots                ADMIN: create a slot or group date
 *   DELETE /api/slots/:id            ADMIN: delete slot (+ its bookings)
 *   POST   /api/bookings             book / join (guests allowed, name and email required)
 *   GET    /api/bookings/mine        logged-in user's bookings
 *   DELETE /api/bookings/:id         owner or admin
 *   GET    /api/admin/bookings       ADMIN: every booking with names and status
 *   GET    /api/admin/slots          ADMIN: every slot + its bookings (created_by, status)
 *   PATCH  /api/admin/bookings/:id   ADMIN: {status: pending|confirmed|rejected}
 *
 * Passwords: PBKDF2-SHA256 (Web Crypto), random 16-byte salt, constant-time compare.
 * Sessions: base64url(JSON).HMAC-SHA256(SESSION_SECRET), 30 days; logout bumps session_version.
 * Admin: users.role = 'admin' (scripts/make-admin.sh) OR username listed in ADMIN_USERNAMES var.
 * CORS: only origins listed in ALLOWED_ORIGINS.
 */
export interface Env {
  DB: D1Database;
  SESSION_SECRET: string;
  ALLOWED_ORIGINS?: string;
  ADMIN_USERNAMES?: string;
  CALENDAR_YEAR?: string;
}

type UserRow = {
  id: string; username_key: string; username: string; email_key: string | null;
  pass_json: string; role: string; session_version: number; created_at: string;
};
type SlotRow = {
  id: string; date: string; time: string; type: "single" | "group"; capacity: number;
  location: "online" | "home" | "both"; note: string; created_by: string | null; created_at: string;
};
type PassRec = { alg: "pbkdf2-sha256"; iter: number; salt: string; hash: string };

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,24}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const PW_MIN = 8, PW_MAX = 128;
const PBKDF2_ITER = 60_000; // Workers cap is 100k; 60k keeps CPU low on the free plan. Stored per hash, so it can be raised later.
const SESSION_DAYS = 30;

class HttpError extends Error {
  constructor(public status: number, public code: string, public msg: string) { super(code); }
}

/* ---------- helpers ---------- */
const allowedOrigins = (env: Env) => (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim().replace(/\/+$/, "")).filter(Boolean);
const originAllowed = (env: Env, o: string | null) => !!o && allowedOrigins(env).includes(o);

function cors(env: Env, req: Request): Record<string, string> {
  const o = req.headers.get("origin");
  const h: Record<string, string> = { Vary: "Origin" };
  if (originAllowed(env, o)) {
    h["Access-Control-Allow-Origin"] = o as string;
    h["Access-Control-Allow-Methods"] = "GET, POST, PATCH, DELETE, OPTIONS";
    h["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
    h["Access-Control-Max-Age"] = "600";
  }
  return h;
}
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra },
  });

const b64 = (buf: ArrayBuffer | Uint8Array) => {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = ""; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s);
};
const b64u = (buf: ArrayBuffer | Uint8Array | string) => {
  const u = typeof buf === "string" ? new TextEncoder().encode(buf) : buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = ""; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64 = (s: string) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
const tsEqual = (a: Uint8Array, b: Uint8Array) => { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a[i] ^ b[i]; return x === 0; };
const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

async function pbkdf2(pw: string, salt: Uint8Array, iter: number, bytes = 32) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: iter, hash: "SHA-256" }, key, bytes * 8));
}
async function hashPassword(pw: string): Promise<PassRec> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { alg: "pbkdf2-sha256", iter: PBKDF2_ITER, salt: b64(salt), hash: b64(await pbkdf2(pw, salt, PBKDF2_ITER)) };
}
async function verifyPassword(pw: string, rec: PassRec) {
  const expected = fromB64(rec.hash);
  return tsEqual(await pbkdf2(pw, fromB64(rec.salt), rec.iter, expected.length), expected);
}
const DUMMY: PassRec = { alg: "pbkdf2-sha256", iter: PBKDF2_ITER, salt: "AAAAAAAAAAAAAAAAAAAAAA==", hash: b64(new Uint8Array(32)) };

async function hmac(secret: string, data: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
}
function secret(env: Env) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new HttpError(500, "server_config", "A szerver nincs beállítva.");
  return env.SESSION_SECRET;
}
async function makeToken(env: Env, u: UserRow) {
  const now = Math.floor(Date.now() / 1000);
  const payload = b64u(JSON.stringify({ k: u.username_key, id: u.id, sv: u.session_version, iat: now, exp: now + SESSION_DAYS * 86400 }));
  return payload + "." + (await hmac(secret(env), payload));
}
async function sessionUser(env: Env, req: Request): Promise<UserRow | null> {
  const m = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(req.headers.get("authorization") || "");
  if (!m || m[1].length > 1024) return null;
  const [payload, sig] = m[1].split(".");
  const expect = await hmac(secret(env), payload);
  if (!tsEqual(new TextEncoder().encode(expect), new TextEncoder().encode(sig))) return null;
  let s: { k?: string; id?: string; sv?: number; exp?: number };
  try { s = JSON.parse(new TextDecoder().decode(fromB64(payload.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (payload.length % 4)) % 4)))); } catch { return null; }
  if (!s.k || !s.exp || s.exp < Date.now() / 1000) return null;
  const u = await env.DB.prepare("SELECT * FROM users WHERE username_key = ?").bind(s.k).first<UserRow>();
  if (!u || u.id !== s.id || u.session_version !== s.sv) return null;
  return u;
}
const isAdmin = (env: Env, u: UserRow | null) =>
  !!u && (u.role === "admin" || (env.ADMIN_USERNAMES || "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean).includes(u.username_key));
const publicUser = (env: Env, u: UserRow) => ({ username: u.username, email: u.email_key || null, isAdmin: isAdmin(env, u), createdAt: u.created_at });

function clientIp(req: Request) { return req.headers.get("cf-connecting-ip") || "local"; }
async function rateCount(env: Env, key: string, windowSec: number) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM rate_events WHERE k = ? AND ts > ?").bind(key, Math.floor(Date.now() / 1000) - windowSec).first<{ n: number }>();
  return r?.n ?? 0;
}
async function rateHit(env: Env, key: string) {
  await env.DB.prepare("INSERT INTO rate_events (k, ts) VALUES (?, ?)").bind(key, Math.floor(Date.now() / 1000)).run();
  if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM rate_events WHERE ts < ?").bind(Math.floor(Date.now() / 1000) - 86400).run();
}
async function rateGuard(env: Env, key: string, limit: number, windowSec: number) {
  if ((await rateCount(env, key, windowSec)) >= limit) throw new HttpError(429, "rate_limited", "Túl sok próbálkozás. Kérlek, próbáld meg később.");
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const txt = await req.text();
  if (txt.length > 8192) throw new HttpError(413, "too_large", "A kérés túl nagy.");
  try { const j = JSON.parse(txt || "{}"); if (j && typeof j === "object" && !Array.isArray(j)) return j; } catch { /* fallthrough */ }
  throw new HttpError(400, "bad_json", "Hibás kérés.");
}
const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");

/** Current date/time in Budapest as "YYYY-MM-DD" and "HH:MM". */
function budapestNow() {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Budapest", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).reduce<Record<string, string>>((a, x) => (a[x.type] = x.value, a), {});
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const isPast = (date: string, time: string) => { const n = budapestNow(); return date < n.date || (date === n.date && time <= n.time); };
const STATUSES = ["pending", "confirmed", "rejected"] as const;
type BookingStatus = typeof STATUSES[number];
const isStatus = (v: string): v is BookingStatus => (STATUSES as readonly string[]).includes(v);
/** Rejected bookings do not occupy a seat, so someone else can take it. */
const ACTIVE_BOOKING = "IFNULL(status,'pending') != 'rejected'";
function validDate(d: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = new Date(d + "T00:00:00Z");
  return !isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
}

/* ---------- handlers ---------- */
async function register(env: Env, req: Request) {
  const ip = clientIp(req);
  await rateGuard(env, "signup:" + ip, 6, 3600);
  const b = await readJson(req);
  const username = str(b.username, 24), email = str(b.email, 254).toLowerCase(), password = typeof b.password === "string" ? b.password : "";
  if (!USERNAME_RE.test(username)) throw new HttpError(400, "bad_username", "A felhasználónév 3–24 karakter lehet (betű, szám, _ . -).");
  if (email && !EMAIL_RE.test(email)) throw new HttpError(400, "bad_email", "Az e-mail cím nem érvényes.");
  if (password.length < PW_MIN || password.length > PW_MAX) throw new HttpError(400, "bad_password", `A jelszó legalább ${PW_MIN} karakter legyen.`);
  const key = username.toLowerCase();
  if (await env.DB.prepare("SELECT 1 FROM users WHERE username_key = ?").bind(key).first()) throw new HttpError(409, "username_taken", "Ez a felhasználónév már foglalt.");
  if (email && await env.DB.prepare("SELECT 1 FROM users WHERE email_key = ?").bind(email).first()) throw new HttpError(409, "email_taken", "Ezzel az e-mail címmel már van fiók.");
  await rateHit(env, "signup:" + ip);
  const u: UserRow = { id: uuid(), username_key: key, username, email_key: email || null, pass_json: JSON.stringify(await hashPassword(password)), role: "user", session_version: 0, created_at: nowIso() };
  try {
    await env.DB.prepare("INSERT INTO users (id, username_key, username, email_key, pass_json, role, session_version, created_at) VALUES (?,?,?,?,?,?,?,?)")
      .bind(u.id, u.username_key, u.username, u.email_key, u.pass_json, u.role, u.session_version, u.created_at).run();
  } catch { throw new HttpError(409, "username_taken", "Ez a felhasználónév vagy e-mail már foglalt."); }
  return { ok: true, user: publicUser(env, u), token: await makeToken(env, u) };
}

async function login(env: Env, req: Request) {
  const ip = clientIp(req);
  const b = await readJson(req);
  const ident = str(b.identifier ?? b.username, 254).toLowerCase(), password = typeof b.password === "string" ? b.password : "";
  if (!ident || !password || password.length > PW_MAX) throw new HttpError(400, "bad_request", "Add meg a felhasználónevet vagy e-mail címet és a jelszót.");
  await rateGuard(env, "loginfail:ip:" + ip, 30, 900);
  await rateGuard(env, "loginfail:id:" + ident, 8, 900);
  const u = ident.includes("@")
    ? await env.DB.prepare("SELECT * FROM users WHERE email_key = ?").bind(ident).first<UserRow>()
    : await env.DB.prepare("SELECT * FROM users WHERE username_key = ?").bind(ident).first<UserRow>();
  const ok = await verifyPassword(password, u ? (JSON.parse(u.pass_json) as PassRec) : DUMMY);
  if (!u || !ok) {
    await rateHit(env, "loginfail:ip:" + ip); await rateHit(env, "loginfail:id:" + ident);
    throw new HttpError(401, "bad_credentials", "Hibás felhasználónév/e-mail vagy jelszó.");
  }
  return { ok: true, user: publicUser(env, u), token: await makeToken(env, u) };
}

async function requireUser(env: Env, req: Request) {
  const u = await sessionUser(env, req);
  if (!u) throw new HttpError(401, "unauthorized", "Jelentkezz be.");
  return u;
}
async function requireAdmin(env: Env, req: Request) {
  const u = await requireUser(env, req);
  if (!isAdmin(env, u)) throw new HttpError(403, "forbidden", "Ehhez admin jogosultság kell.");
  return u;
}

const slotOut = (s: SlotRow & { booked: number }, mine = false) => ({
  id: s.id, date: s.date, time: s.time, type: s.type, capacity: s.capacity, location: s.location, note: s.note,
  booked: s.booked, spotsLeft: Math.max(0, s.capacity - s.booked), past: isPast(s.date, s.time), mine,
});

async function listSlots(env: Env, req: Request) {
  const u = await sessionUser(env, req);
  const { results } = await env.DB.prepare(
    "SELECT s.*, (SELECT COUNT(*) FROM bookings b WHERE b.slot_id = s.id AND IFNULL(b.status,'pending') != 'rejected') AS booked FROM slots s ORDER BY s.date, s.time"
  ).all<SlotRow & { booked: number }>();
  let mineSet = new Set<string>();
  if (u) {
    const r = await env.DB.prepare("SELECT slot_id FROM bookings WHERE user_id = ?").bind(u.id).all<{ slot_id: string }>();
    mineSet = new Set(r.results.map(x => x.slot_id));
  }
  return { slots: results.map(s => slotOut(s, mineSet.has(s.id))), year: Number(env.CALENDAR_YEAR || 2026) };
}

async function createSlot(env: Env, req: Request) {
  const admin = await requireAdmin(env, req);
  const b = await readJson(req);
  const date = str(b.date, 10), time = str(b.time, 5), type = str(b.type, 10);
  let location = str(b.location, 10) || "both";
  const note = str(b.note, 200);
  const year = Number(env.CALENDAR_YEAR || 2026);
  if (!validDate(date) || Number(date.slice(0, 4)) !== year) throw new HttpError(400, "bad_date", `A dátum ${year}-ben legyen (ÉÉÉÉ-HH-NN).`);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new HttpError(400, "bad_time", "Az időpont formátuma ÓÓ:PP.");
  if (type !== "single" && type !== "group") throw new HttpError(400, "bad_type", "A típus egyéni vagy csoportos lehet.");
  if (!["online", "home", "both"].includes(location)) throw new HttpError(400, "bad_location", "Hibás helyszín.");
  let capacity = 1;
  if (type === "group") {
    capacity = Math.floor(Number(b.capacity));
    if (!Number.isFinite(capacity) || capacity < 2 || capacity > 50) throw new HttpError(400, "bad_capacity", "A csoport létszáma 2 és 50 között legyen.");
    if (location === "both") throw new HttpError(400, "bad_location", "Csoportos alkalomnál válassz: online vagy személyes.");
  }
  const dup = await env.DB.prepare("SELECT 1 FROM slots WHERE date = ? AND time = ?").bind(date, time).first();
  if (dup) throw new HttpError(409, "slot_exists", "Erre az időpontra már van alkalom.");
  const s: SlotRow = { id: uuid(), date, time, type: type as "single" | "group", capacity, location: location as SlotRow["location"], note, created_by: admin.username_key, created_at: nowIso() };
  await env.DB.prepare("INSERT INTO slots (id,date,time,type,capacity,location,note,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .bind(s.id, s.date, s.time, s.type, s.capacity, s.location, s.note, s.created_by, s.created_at).run();
  return { ok: true, slot: slotOut({ ...s, booked: 0 }) };
}

async function deleteSlot(env: Env, req: Request, id: string) {
  await requireAdmin(env, req);
  const [, r] = await env.DB.batch([
    env.DB.prepare("DELETE FROM bookings WHERE slot_id = ?").bind(id),
    env.DB.prepare("DELETE FROM slots WHERE id = ?").bind(id),
  ]);
  if (!r.meta.changes) throw new HttpError(404, "not_found", "Nincs ilyen időpont.");
  return { ok: true };
}

async function createBooking(env: Env, req: Request) {
  const ip = clientIp(req);
  const u = await sessionUser(env, req);
  await rateGuard(env, "book:" + ip, 12, 3600);
  const b = await readJson(req);
  const slotId = str(b.slotId, 64), name = str(b.name, 80), email = str(b.email, 254).toLowerCase(), contact = str(b.contact, 120);
  const location = str(b.location, 10), mode = str(b.mode, 10);
  if (!name) throw new HttpError(400, "bad_name", "Add meg a neved.");
  if (!email) throw new HttpError(400, "bad_email", "Add meg az e-mail címed.");
  if (!EMAIL_RE.test(email)) throw new HttpError(400, "bad_email", "Az e-mail cím nem érvényes.");
  if (!["online", "home"].includes(location)) throw new HttpError(400, "bad_location", "Válaszd ki: online vagy személyes.");
  if (!["alone", "group"].includes(mode)) throw new HttpError(400, "bad_mode", "Válaszd ki: egyedül vagy csoportban.");
  const s = await env.DB.prepare("SELECT * FROM slots WHERE id = ?").bind(slotId).first<SlotRow>();
  if (!s) throw new HttpError(404, "not_found", "Ez az időpont már nem létezik.");
  if (isPast(s.date, s.time)) throw new HttpError(400, "past", "Ez az időpont már elmúlt.");
  if ((s.type === "single") !== (mode === "alone")) throw new HttpError(400, "mode_mismatch", s.type === "single" ? "Ez egyéni alkalom, csoportosan nem foglalható." : "Ez csoportos alkalom, csatlakozz csoportként.");
  if (s.location !== "both" && s.location !== location) throw new HttpError(400, "location_mismatch", s.location === "online" ? "Ez az alkalom csak online van." : "Ez az alkalom csak személyesen van.");
  const dup = u
    ? await env.DB.prepare("SELECT 1 FROM bookings WHERE slot_id = ? AND user_id = ? AND " + ACTIVE_BOOKING).bind(s.id, u.id).first()
    : await env.DB.prepare("SELECT 1 FROM bookings WHERE slot_id = ? AND lower(name) = lower(?) AND " + ACTIVE_BOOKING).bind(s.id, name).first();
  if (dup) throw new HttpError(409, "already_booked", "Erre az alkalomra már jelentkeztél.");
  const id = uuid();
  // Atomic: only insert while there is still room. Rejected bookings do not count.
  const r = await env.DB.prepare(
    "INSERT INTO bookings (id,slot_id,user_id,name,email,contact,location,mode,status,created_at) " +
    "SELECT ?,?,?,?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM bookings WHERE slot_id = ? AND " + ACTIVE_BOOKING + ") < (SELECT capacity FROM slots WHERE id = ?)"
  ).bind(id, s.id, u ? u.id : null, name, email, contact, location, mode, "pending", nowIso(), s.id, s.id).run();
  if (!r.meta.changes) throw new HttpError(409, "full", "Sajnos ez az alkalom időközben betelt.");
  await rateHit(env, "book:" + ip);
  return { ok: true, booking: { id, slotId: s.id, date: s.date, time: s.time, name, email, location, mode, status: "pending" } };
}

async function myBookings(env: Env, req: Request) {
  const u = await requireUser(env, req);
  const { results } = await env.DB.prepare(
    "SELECT b.id, b.slot_id, b.name, b.location, b.mode, IFNULL(b.status,'pending') AS status, b.created_at, s.date, s.time, s.type, s.note FROM bookings b JOIN slots s ON s.id = b.slot_id WHERE b.user_id = ? ORDER BY s.date, s.time"
  ).bind(u.id).all();
  return { bookings: results };
}

async function deleteBooking(env: Env, req: Request, id: string) {
  const u = await requireUser(env, req);
  const row = await env.DB.prepare("SELECT user_id FROM bookings WHERE id = ?").bind(id).first<{ user_id: string | null }>();
  if (!row) throw new HttpError(404, "not_found", "Nincs ilyen foglalás.");
  if (row.user_id !== u.id && !isAdmin(env, u)) throw new HttpError(403, "forbidden", "Ezt a foglalást nem törölheted.");
  await env.DB.prepare("DELETE FROM bookings WHERE id = ?").bind(id).run();
  return { ok: true };
}

async function adminBookings(env: Env, req: Request) {
  await requireAdmin(env, req);
  const { results } = await env.DB.prepare(
    "SELECT b.id, b.slot_id, b.name, b.email, b.contact, b.location, b.mode, IFNULL(b.status,'pending') AS status, b.created_at, b.user_id, u.username, s.date, s.time, s.type FROM bookings b JOIN slots s ON s.id = b.slot_id LEFT JOIN users u ON u.id = b.user_id ORDER BY s.date, s.time, b.created_at"
  ).all();
  return { bookings: results };
}


async function adminSlots(env: Env, req: Request) {
  await requireAdmin(env, req);
  const { results: slots } = await env.DB.prepare(
    "SELECT s.*, " +
    "(SELECT COUNT(*) FROM bookings b WHERE b.slot_id = s.id AND IFNULL(b.status,'pending') != 'rejected') AS booked, " +
    "(SELECT username FROM users u WHERE u.username_key = s.created_by) AS created_by_username " +
    "FROM slots s ORDER BY s.date, s.time"
  ).all<SlotRow & { booked: number; created_by_username: string | null }>();
  const { results: bookings } = await env.DB.prepare(
    "SELECT b.id, b.slot_id, b.name, b.email, b.contact, b.location, b.mode, IFNULL(b.status,'pending') AS status, " +
    "b.created_at, b.user_id, u.username " +
    "FROM bookings b LEFT JOIN users u ON u.id = b.user_id ORDER BY b.created_at"
  ).all();
  const bySlot: Record<string, typeof bookings> = {};
  for (const b of bookings) {
    const k = String((b as { slot_id: string }).slot_id);
    (bySlot[k] ||= []).push(b);
  }
  return {
    slots: slots.map((s) => ({
      id: s.id, date: s.date, time: s.time, type: s.type, capacity: s.capacity,
      location: s.location, note: s.note,
      created_by: s.created_by_username || s.created_by || null,
      created_at: s.created_at,
      booked: s.booked, spotsLeft: Math.max(0, s.capacity - s.booked), past: isPast(s.date, s.time),
      bookings: bySlot[s.id] || [],
    })),
  };
}

async function setBookingStatus(env: Env, req: Request, id: string) {
  await requireAdmin(env, req);
  const b = await readJson(req);
  const status = str(b.status, 16);
  if (!isStatus(status)) throw new HttpError(400, "bad_status", "Az állapot függőben, megerősítve vagy elutasítva lehet.");
  const r = await env.DB.prepare("UPDATE bookings SET status = ? WHERE id = ?").bind(status, id).run();
  if (!r.meta.changes) throw new HttpError(404, "not_found", "Nincs ilyen foglalás.");
  return { ok: true, id, status };
}

/* ---------- router ---------- */
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const origin = req.headers.get("origin");
    const ch = cors(env, req);
    if (req.method === "OPTIONS") {
      return originAllowed(env, origin) ? new Response(null, { status: 204, headers: ch }) : new Response(null, { status: 403, headers: { Vary: "Origin" } });
    }
    try {
      // Browsers always send Origin on cross-origin requests; reject disallowed ones outright.
      if (origin && !originAllowed(env, origin)) throw new HttpError(403, "origin", "Nem engedélyezett eredet.");
      const p = url.pathname.replace(/\/+$/, "") || "/";
      const m = req.method;
      let out: unknown;
      let mm: RegExpExecArray | null;
      if (p === "/api/health" && m === "GET") out = { ok: true };
      else if (p === "/api/auth/register" && m === "POST") out = await register(env, req);
      else if (p === "/api/auth/login" && m === "POST") out = await login(env, req);
      else if (p === "/api/auth/logout" && m === "POST") {
        const u = await sessionUser(env, req);
        if (u) await env.DB.prepare("UPDATE users SET session_version = session_version + 1 WHERE id = ?").bind(u.id).run();
        out = { ok: true };
      }
      else if (p === "/api/me" && m === "GET") { const u = await requireUser(env, req); out = { ok: true, user: publicUser(env, u) }; }
      else if (p === "/api/slots" && m === "GET") out = await listSlots(env, req);
      else if (p === "/api/slots" && m === "POST") out = await createSlot(env, req);
      else if ((mm = /^\/api\/slots\/([A-Za-z0-9-]{1,64})$/.exec(p)) && m === "DELETE") out = await deleteSlot(env, req, mm[1]);
      else if (p === "/api/bookings" && m === "POST") out = await createBooking(env, req);
      else if (p === "/api/bookings/mine" && m === "GET") out = await myBookings(env, req);
      else if ((mm = /^\/api\/bookings\/([A-Za-z0-9-]{1,64})$/.exec(p)) && m === "DELETE") out = await deleteBooking(env, req, mm[1]);
      else if (p === "/api/admin/bookings" && m === "GET") out = await adminBookings(env, req);
      else if (p === "/api/admin/slots" && m === "GET") out = await adminSlots(env, req);
      else if ((mm = /^\/api\/admin\/bookings\/([A-Za-z0-9-]{1,64})$/.exec(p)) && m === "PATCH") out = await setBookingStatus(env, req, mm[1]);
      else throw new HttpError(404, "not_found", "Nem található.");
      const status = (out as { ok?: boolean; booking?: unknown; slot?: unknown }) && m === "POST" && p !== "/api/auth/login" && p !== "/api/auth/logout" ? 201 : 200;
      return json(out, status, ch);
    } catch (e) {
      if (e instanceof HttpError) return json({ ok: false, error: e.code, message: e.msg }, e.status, ch);
      console.error("internal", (e as Error)?.message);
      return json({ ok: false, error: "internal", message: "Szerverhiba. Kérlek, próbáld újra később." }, 500, ch);
    }
  },
};
