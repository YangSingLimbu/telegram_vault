import { NextRequest } from "next/server";
import {
  clearFailures, clientIp, createSession, getDummyHash, normalizeEmail, rateLimited, recordFailure, verifyPassword,
} from "@/lib/auth";
import { q } from "@/lib/db";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const email = normalizeEmail(body.email);
  const password = String(body.password || "");
  const keys = [`login:${clientIp(req)}`, `login:${email}`];
  const wait = Math.max(...keys.map(rateLimited));
  if (wait) return Response.json({ error: `Too many attempts. Try again in ${Math.ceil(wait / 60)} min.` }, { status: 429 });

  const [u] = await q<{ id: number; password_hash: string }>("SELECT id, password_hash FROM users WHERE email=$1", [email]);
  const ok = await verifyPassword(password, u?.password_hash || (await getDummyHash()));
  if (!u || !ok) {
    keys.forEach(recordFailure);
    return Response.json({ error: "Wrong email or password" }, { status: 401 });
  }
  keys.forEach(clearFailures);
  const res = Response.json({ ok: true });
  res.headers.append("Set-Cookie", await createSession(u.id, req));
  return res;
}
