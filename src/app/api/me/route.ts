import { NextRequest } from "next/server";
import { getUser, unauthorized } from "@/lib/auth";
import { bots } from "@/lib/telegram";
import { lastBackup } from "@/lib/vault";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await getUser(req);
  if (!user) return unauthorized();
  const out: Record<string, unknown> = { email: user.email, isAdmin: user.is_admin };
  if (user.is_admin) {
    try { out.bots = (await bots()).bots.length; } catch (e) { out.botError = (e as Error).message; }
    out.lastBackup = await lastBackup().catch(() => null);
  }
  return Response.json(out);
}
