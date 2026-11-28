import { NextRequest } from "next/server";
import { getUser, unauthorized } from "@/lib/auth";
import { backupDatabase } from "@/lib/vault";

export async function POST(req: NextRequest) {
  const user = await getUser(req);
  if (!user) return unauthorized();
  if (!user.is_admin) return Response.json({ error: "Admins only" }, { status: 403 });
  try {
    return Response.json({ ok: true, messageId: await backupDatabase() });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}
