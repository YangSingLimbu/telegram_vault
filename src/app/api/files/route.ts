import { NextRequest } from "next/server";
import { getUser, unauthorized } from "@/lib/auth";
import { q } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await getUser(req);
  if (!user) return unauthorized();
  const rows = await q<{
    id: number; name: string; mime: string; size: string; created_at: Date;
    has_thumb: boolean; parts: string; backed: string; duration: number | null;
  }>(`
    SELECT f.id, f.name, f.mime, f.size, f.created_at, f.duration, (f.thumb IS NOT NULL) AS has_thumb,
           COUNT(p.idx) AS parts, COUNT(p.backup_msg) AS backed
    FROM files f LEFT JOIN parts p ON p.file_id = f.id
    WHERE f.user_id = $1
    GROUP BY f.id ORDER BY f.id DESC`, [user.id]);
  return Response.json(rows.map((r) => ({
    id: r.id, name: r.name, mime: r.mime, size: Number(r.size), createdAt: r.created_at,
    hasThumb: r.has_thumb, duration: r.duration, parts: Number(r.parts), backedUp: Number(r.backed) === Number(r.parts),
  })));
}
