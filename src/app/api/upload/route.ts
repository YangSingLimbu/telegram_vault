import crypto from "crypto";
import fs from "fs";
import path from "path";
import { NextRequest } from "next/server";
import { getUser, unauthorized } from "@/lib/auth";
import { PART_SIZE, config } from "@/lib/config";
import { jobs, processUpload } from "@/lib/vault";

/** Raw-body upload. Headers: X-Filename (URI-encoded), Content-Type. Big files are split into parts on disk. */
export async function POST(req: NextRequest) {
  const user = await getUser(req);
  if (!user) return unauthorized();
  if (!req.body) return Response.json({ error: "No file" }, { status: 400 });

  const name = path.basename(decodeURIComponent(req.headers.get("x-filename") || "file")).trim() || "file";
  const mime = req.headers.get("content-type") || "application/octet-stream";
  const jobId = crypto.randomUUID();
  fs.mkdirSync(/*turbopackIgnore: true*/ config.tmpDir, { recursive: true });

  const partPaths: string[] = [];
  let fh: fs.promises.FileHandle | null = null;
  let cur = 0, total = 0;
  try {
    const reader = req.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let chunk = Buffer.from(value);
      while (chunk.length) {
        if (!fh || cur >= PART_SIZE) {
          if (fh) await fh.close();
          const p = path.join(/*turbopackIgnore: true*/ config.tmpDir, `${jobId}.${partPaths.length}`);
          partPaths.push(p);
          fh = await fs.promises.open(p, "w");
          cur = 0;
        }
        const take = chunk.subarray(0, PART_SIZE - cur);
        await fh.write(take);
        cur += take.length;
        total += take.length;
        chunk = chunk.subarray(take.length);
      }
    }
    if (fh) await fh.close();
  } catch (e) {
    if (fh) await fh.close().catch(() => {});
    for (const p of partPaths) await fs.promises.rm(p, { force: true });
    return Response.json({ error: "Upload interrupted: " + (e as Error).message }, { status: 400 });
  }
  if (!total) {
    for (const p of partPaths) await fs.promises.rm(p, { force: true });
    return Response.json({ error: "Empty file" }, { status: 400 });
  }

  jobs.set(jobId, { userId: user.id, status: "queued", name, size: total, sent: 0 });
  void processUpload(jobId, user.id, name, mime, partPaths);
  return Response.json({ jobId });
}
