import crypto from "crypto";
import fs from "fs";
import path from "path";
import { NextRequest } from "next/server";
import { getUser, unauthorized } from "@/lib/auth";
import { PART_SIZE, config } from "@/lib/config";
import { GrowingFile } from "@/lib/uploader";
import { jobs, processUpload } from "@/lib/vault";

/**
 * Raw-body upload. Headers: X-Filename (URI-encoded), Content-Type, Content-Length.
 * Bytes are written to disk and sent to Telegram at the same time (pipelined).
 * Files over PART_SIZE are split into parts that different bots upload in parallel.
 */
export async function POST(req: NextRequest) {
  const user = await getUser(req);
  if (!user) return unauthorized();
  if (!req.body) return Response.json({ error: "No file" }, { status: 400 });

  const name = path.basename(decodeURIComponent(req.headers.get("x-filename") || "file")).trim() || "file";
  const mime = guessMime(name, req.headers.get("content-type"));
  const declared = Number(req.headers.get("content-length"));
  const jobId = crypto.randomUUID();
  fs.mkdirSync(/*turbopackIgnore: true*/ config.tmpDir, { recursive: true });
  const partPath = (i: number) => path.join(/*turbopackIgnore: true*/ config.tmpDir, `${jobId}.${i}`);

  // With a known size we can start the Telegram upload right away.
  const pipelined = Number.isFinite(declared) && declared > 0;
  const parts: GrowingFile[] = [];
  if (pipelined) {
    for (let off = 0, i = 0; off < declared; off += PART_SIZE, i++) {
      parts.push(new GrowingFile(partPath(i), Math.min(PART_SIZE, declared - off)));
    }
    jobs.set(jobId, { userId: user.id, status: "queued", name, size: declared, sent: 0 });
    void processUpload(jobId, user.id, name, mime, parts);
  }

  const written: string[] = [];
  let fh: fs.promises.FileHandle | null = null;
  let cur = 0, total = 0, idx = -1;
  try {
    const reader = req.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let chunk = Buffer.from(value);
      while (chunk.length) {
        if (!fh || cur >= PART_SIZE) {
          if (fh) { await fh.close(); if (pipelined) parts[idx]?.finish(); }
          idx++;
          written.push(partPath(idx));
          fh = await fs.promises.open(partPath(idx), "w");
          cur = 0;
        }
        const take = chunk.subarray(0, PART_SIZE - cur);
        await fh.write(take);
        cur += take.length;
        total += take.length;
        chunk = chunk.subarray(take.length);
        if (pipelined) parts[idx]?.update(cur);
      }
    }
    if (fh) await fh.close();
    if (pipelined && total !== declared) throw new Error(`size mismatch (${total} of ${declared} bytes)`);
    if (pipelined) parts.forEach((p) => p.finish());
  } catch (e) {
    if (fh) await fh.close().catch(() => {});
    const err = new Error("Upload interrupted: " + (e as Error).message);
    parts.forEach((p) => p.fail(err));
    for (const p of written) await fs.promises.rm(p, { force: true });
    return Response.json({ error: err.message }, { status: 400 });
  }

  if (pipelined && jobs.get(jobId)?.status === "error") {
    // Telegram failed while we were still receiving: drop what we wrote.
    for (const p of written) await fs.promises.rm(p, { force: true });
  }

  if (!pipelined) {
    if (!total) return Response.json({ error: "Empty file" }, { status: 400 });
    const ready = written.map((p) => { const g = new GrowingFile(p, fs.statSync(p).size); g.finish(); return g; });
    jobs.set(jobId, { userId: user.id, status: "queued", name, size: total, sent: 0 });
    void processUpload(jobId, user.id, name, mime, ready);
  }
  return Response.json({ jobId });
}

const EXT: Record<string, string> = {
  heic: "image/heic", heif: "image/heif", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif",
  webp: "image/webp", avif: "image/avif", dng: "image/x-adobe-dng", mp4: "video/mp4", m4v: "video/mp4",
  mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska", "3gp": "video/3gpp", avi: "video/x-msvideo",
};

/** Browsers on Windows/Android often send HEIC/MOV with an empty or generic type. */
function guessMime(name: string, sent: string | null): string {
  const s = (sent || "").toLowerCase().split(";")[0].trim();
  if (s && s !== "application/octet-stream") return s;
  return EXT[name.toLowerCase().split(".").pop() || ""] || "application/octet-stream";
}
