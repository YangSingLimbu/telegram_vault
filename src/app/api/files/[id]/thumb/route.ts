import { NextRequest } from "next/server";
import { getUser, notFound, unauthorized } from "@/lib/auth";
import { q } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getUser(req);
  if (!user) return unauthorized();
  const [r] = await q<{ thumb: Buffer | null }>("SELECT thumb FROM files WHERE id=$1 AND user_id=$2",
    [Number((await ctx.params).id), user.id]);
  if (!r?.thumb) return notFound();
  return new Response(new Uint8Array(r.thumb), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=604800, immutable" },
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getUser(req);
  if (!user) return unauthorized();
  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length > 400_000) return Response.json({ error: "Thumbnail too large" }, { status: 413 });
  const dur = Number(req.headers.get("x-duration"));
  const r = await q("UPDATE files SET thumb=$1, duration=$2 WHERE id=$3 AND user_id=$4 RETURNING id",
    [buf, Number.isFinite(dur) && dur > 0 ? dur : null, Number((await ctx.params).id), user.id]);
  if (!r.length) return notFound();
  return Response.json({ ok: true });
}
