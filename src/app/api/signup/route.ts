import { NextRequest } from "next/server";
import { clientIp, createSession, hashPassword, normalizeEmail, rateLimited, recordFailure, validEmail } from "@/lib/auth";
import { config } from "@/lib/config";
import { pool, dbReady } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Tells the login screen whether sign-up is open and whether it needs an invite code. */
export async function GET() {
  return Response.json({ signup: config.allowSignup, invite: !!config.inviteCode });
}

export async function POST(req: NextRequest) {
  if (!config.allowSignup) return Response.json({ error: "Sign-up is closed" }, { status: 403 });
  const ipKey = `signup:${clientIp(req)}`;
  const wait = rateLimited(ipKey);
  if (wait) return Response.json({ error: `Too many attempts. Try again in ${Math.ceil(wait / 60)} min.` }, { status: 429 });

  const body = await req.json().catch(() => ({}));
  const email = normalizeEmail(body.email);
  const password = String(body.password || "");
  if (!validEmail(email)) return Response.json({ error: "Enter a valid email address" }, { status: 400 });
  if (password.length < 8) return Response.json({ error: "Password must be at least 8 characters" }, { status: 400 });
  if (password.length > 200) return Response.json({ error: "Password is too long" }, { status: 400 });
  if (config.inviteCode && String(body.invite || "").trim() !== config.inviteCode) {
    recordFailure(ipKey);
    return Response.json({ error: "Wrong invite code" }, { status: 403 });
  }

  const hash = await hashPassword(password);
  await dbReady();
  const c = await pool().connect();
  let userId: number;
  try {
    // The very first account becomes the admin.
    await c.query("BEGIN");
    await c.query("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE");
    const { rows: [{ n }] } = await c.query<{ n: string }>("SELECT COUNT(*) AS n FROM users");
    const { rows } = await c.query<{ id: number }>(
      "INSERT INTO users(email, password_hash, is_admin) VALUES($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING id",
      [email, hash, Number(n) === 0],
    );
    await c.query("COMMIT");
    if (!rows.length) {
      recordFailure(ipKey);
      return Response.json({ error: "An account with this email already exists" }, { status: 409 });
    }
    userId = rows[0].id;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }

  const res = Response.json({ ok: true });
  res.headers.append("Set-Cookie", await createSession(userId, req));
  return res;
}
