import crypto from "crypto";
import { promisify } from "util";
import { NextRequest } from "next/server";
import { q } from "./db";

export const COOKIE = "vault_session";
const SESSION_DAYS = 30;
const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export type User = { id: number; email: string; is_admin: boolean };

// ----------------------------------------------------------------------------- passwords
export async function hashPassword(pw: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(pw, salt, 64, SCRYPT);
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [kind, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = await scrypt(pw, Buffer.from(salt, "base64"), expected.length, SCRYPT);
  return crypto.timingSafeEqual(actual, expected);
}

// A real-looking hash so unknown emails take as long as wrong passwords.
let dummyHash: Promise<string> | null = null;
export const getDummyHash = () => (dummyHash ||= hashPassword(crypto.randomBytes(16).toString("hex")));

export function normalizeEmail(e: unknown): string {
  return String(e || "").trim().toLowerCase();
}
export function validEmail(e: string): boolean {
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

// ----------------------------------------------------------------------------- sessions
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export async function createSession(userId: number, req: NextRequest): Promise<string> {
  const token = crypto.randomBytes(32).toString("base64url");
  await q("INSERT INTO sessions(token_hash, user_id, expires_at) VALUES($1,$2, now() + $3::interval)",
    [sha256(token), userId, `${SESSION_DAYS} days`]);
  q("DELETE FROM sessions WHERE expires_at < now()").catch(() => {});
  const secure = req.headers.get("x-forwarded-proto") === "https" || req.nextUrl.protocol === "https:";
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? "; Secure" : ""}`;
}

export async function destroySession(req: NextRequest): Promise<string> {
  const token = req.cookies.get(COOKIE)?.value;
  if (token) await q("DELETE FROM sessions WHERE token_hash=$1", [sha256(token)]);
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export async function getUser(req: NextRequest): Promise<User | null> {
  const token = req.cookies.get(COOKIE)?.value;
  if (!token) return null;
  const [u] = await q<User>(
    `SELECT u.id, u.email, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash=$1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  return u || null;
}

export const unauthorized = () => Response.json({ error: "Not logged in" }, { status: 401 });
export const notFound = () => Response.json({ error: "Not found" }, { status: 404 });

// ----------------------------------------------------------------------------- rate limiting
const attempts = new Map<string, { n: number; until: number }>();

/** Returns seconds to wait if this key has failed too often, else 0. */
export function rateLimited(key: string): number {
  const a = attempts.get(key);
  if (!a || Date.now() > a.until) return 0;
  return a.n >= 8 ? Math.ceil((a.until - Date.now()) / 1000) : 0;
}
export function recordFailure(key: string) {
  const a = attempts.get(key);
  if (!a || Date.now() > a.until) attempts.set(key, { n: 1, until: Date.now() + 15 * 60 * 1000 });
  else a.n++;
}
export function clearFailures(key: string) {
  attempts.delete(key);
}
export function clientIp(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "local";
}
