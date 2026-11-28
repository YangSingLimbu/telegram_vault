import { NextRequest } from "next/server";
import { getUser, notFound, unauthorized } from "@/lib/auth";
import { FileRow, PartRow, q } from "@/lib/db";
import { streamRange } from "@/lib/vault";

export const dynamic = "force-dynamic";

function parseRange(h: string | null, size: number): { start: number; end: number; partial: boolean } | null {
  if (!h || !h.startsWith("bytes=")) return { start: 0, end: size - 1, partial: false };
  const [a, b] = h.slice(6).split(",")[0].trim().split("-");
  let start: number, end: number;
  if (a === "") { start = Math.max(0, size - Number(b)); end = size - 1; }
  else { start = Number(a); end = b ? Math.min(Number(b), size - 1) : size - 1; }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null;
  return { start, end, partial: true };
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getUser(req);
  if (!user) return unauthorized();
  const id = Number((await ctx.params).id);
  const [f] = await q<FileRow>("SELECT id, name, mime, size FROM files WHERE id=$1 AND user_id=$2", [id, user.id]);
  if (!f) return notFound();
  const parts = await q<PartRow>("SELECT * FROM parts WHERE file_id=$1 ORDER BY idx", [id]);
  if (!parts.length) return notFound();

  const size = Number(f.size);
  const range = parseRange(req.headers.get("range"), size);
  if (!range) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  const { start, end, partial } = range;

  const gen = streamRange(parts, start, end);
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      try {
        const { value, done } = await gen.next();
        if (done) ctrl.close();
        else ctrl.enqueue(new Uint8Array(value));
      } catch (e) {
        ctrl.error(e);
      }
    },
    async cancel() { await gen.return(undefined); },
  });

  const download = req.nextUrl.searchParams.get("download") === "1";
  const headers: Record<string, string> = {
    "Content-Type": f.mime,
    "Content-Length": String(end - start + 1),
    "Accept-Ranges": "bytes",
    "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    // Originals and videos are never kept in the browser's cache (privacy + phone storage).
    "Cache-Control": "private, no-store",
  };
  if (partial) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  return new Response(body, { status: partial ? 206 : 200, headers });
}
