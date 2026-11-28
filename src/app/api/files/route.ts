import { NextRequest } from "next/server";
import { getUser, unauthorized } from "@/lib/auth";
import { q } from "@/lib/db";
import { needsPreview } from "@/lib/preview";

export const dynamic = "force-dynamic";

const KIND: Record<string, string> = {
  all: "",
  photos: "AND f.mime NOT LIKE 'video/%'",
  videos: "AND f.mime LIKE 'video/%'",
};

/**
 * Cursor pagination, newest first.
 *   GET /api/files?filter=all|photos|videos&limit=120&cursor=<id of last item>
 * Returns { items, nextCursor } and, on the first page, a { summary } of the whole library.
 */
export async function GET(req: NextRequest) {
  const user = await getUser(req);
  if (!user) return unauthorized();
  const sp = req.nextUrl.searchParams;
  const filter = KIND[sp.get("filter") || "all"] ?? "";
  const limit = Math.min(300, Math.max(1, Number(sp.get("limit")) || 120));
  const cursor = Number(sp.get("cursor")) || null;

  const rows = await q<{
    id: number; name: string; mime: string; size: string; created_at: Date; duration: number | null;
    has_thumb: boolean; parts: string; backed: string;
  }>(`
    SELECT f.id, f.name, f.mime, f.size, f.created_at, f.duration, (f.thumb IS NOT NULL) AS has_thumb,
           (SELECT COUNT(*) FROM parts p WHERE p.file_id = f.id) AS parts,
           (SELECT COUNT(p.backup_msg) FROM parts p WHERE p.file_id = f.id) AS backed
    FROM files f
    WHERE f.user_id = $1 ${filter} AND ($2::int IS NULL OR f.id < $2)
    ORDER BY f.id DESC
    LIMIT $3`, [user.id, cursor, limit + 1]);

  const page = rows.slice(0, limit);
  const out: Record<string, unknown> = {
    items: page.map((r) => ({
      id: r.id, name: r.name, mime: r.mime, size: Number(r.size), createdAt: r.created_at,
      hasThumb: r.has_thumb || needsPreview(r.mime, r.name, Number(r.size)), duration: r.duration,
      needsPreview: needsPreview(r.mime, r.name, Number(r.size)), parts: Number(r.parts), backedUp: Number(r.backed) === Number(r.parts),
    })),
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
  };

  if (!cursor) {
    const [s] = await q<{ photos: string; videos: string; photo_bytes: string; video_bytes: string; unprotected: string }>(`
      SELECT COUNT(*) FILTER (WHERE f.mime NOT LIKE 'video/%') AS photos,
             COUNT(*) FILTER (WHERE f.mime LIKE 'video/%') AS videos,
             COALESCE(SUM(f.size) FILTER (WHERE f.mime NOT LIKE 'video/%'), 0) AS photo_bytes,
             COALESCE(SUM(f.size) FILTER (WHERE f.mime LIKE 'video/%'), 0) AS video_bytes,
             COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM parts p WHERE p.file_id = f.id AND p.backup_msg IS NULL)) AS unprotected
      FROM files f WHERE f.user_id = $1`, [user.id]);
    out.summary = {
      photos: Number(s.photos), videos: Number(s.videos),
      photoBytes: Number(s.photo_bytes), videoBytes: Number(s.video_bytes), unprotected: Number(s.unprotected),
    };
  }
  return Response.json(out);
}
