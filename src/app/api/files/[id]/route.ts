import { NextRequest } from "next/server";
import { getUser, notFound, unauthorized } from "@/lib/auth";
import { q } from "@/lib/db";
import { deleteFile } from "@/lib/vault";

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getUser(req);
  if (!user) return unauthorized();
  const id = Number((await ctx.params).id);
  const [own] = await q("SELECT 1 FROM files WHERE id=$1 AND user_id=$2", [id, user.id]);
  if (!own) return notFound();
  await deleteFile(id);
  return Response.json({ ok: true });
}
