import { NextRequest } from "next/server";
import { getUser, notFound, unauthorized } from "@/lib/auth";
import { q } from "@/lib/db";
import { ensurePreview } from "@/lib/preview";

export const dynamic = "force-dynamic";

/** JPEG version of formats browsers can't show (HEIC). Generated on first request, then cached. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getUser(req);
  if (!user) return unauthorized();
  const id = Number((await ctx.params).id);
  const [own] = await q("SELECT 1 FROM files WHERE id=$1 AND user_id=$2", [id, user.id]);
  if (!own) return notFound();
  try {
    const jpg = await ensurePreview(id);
    if (!jpg) return notFound();
    return new Response(new Uint8Array(jpg), {
      headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=604800, immutable" },
    });
  } catch (e) {
    console.error("[vault] preview failed:", (e as Error)?.message || e);
    return Response.json({ error: "Could not convert this image" }, { status: 422 });
  }
}
