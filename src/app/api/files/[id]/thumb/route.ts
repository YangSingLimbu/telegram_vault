import { NextRequest } from "next/server";
import { getUser, notFound, unauthorized } from "@/lib/auth";
import { q } from "@/lib/db";
import { ensurePreview, needsPreview } from "@/lib/preview";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getUser(req);
  if (!user) return unauthorized();
  const id = Number((await ctx.params).id);
  const [r] = await q<{ thumb: Buffer | null; mime: string; name: string; size: string }>(
    "SELECT thumb, mime, name, size FROM files WHERE id=$1 AND user_id=$2", [id, user.id]);
  if (!r) return notFound();
  let thumb = r.thumb;
  if (!thumb && needsPreview(r.mime, r.name, Number(r.size))) {
    // HEIC or very large photo: the browser didn't make a thumbnail, so the server makes one.
    await ensurePreview(id).catch((e) => console.error("[vault] server thumbnail failed:", (e as Error)?.message || e));
    [{ thumb }] = await q<{ thumb: Buffer | null }>("SELECT thumb FROM files WHERE id=$1", [id]);
  }
  if (!thumb) return notFound();
  return new Response(new Uint8Array(thumb), {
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
