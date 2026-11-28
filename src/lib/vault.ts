import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import bigInt from "big-integer";
import crypto from "crypto";
import { Api } from "telegram";
import { CHUNK, DB_BACKUP_EVERY_MS, config } from "./config";
import { PartRow, q } from "./db";
import { Bot, botOrder, forgetMessage, getMessage, withBot } from "./telegram";
import { GrowingFile, messageIdFrom, uploadDocument } from "./uploader";


// ----------------------------------------------------------------------------- upload jobs
export type Job = {
  userId: number;
  status: "queued" | "telegram" | "done" | "error";
  name: string;
  size: number;
  sent: number;
  fileId?: number;
  backupOk?: boolean;
  error?: string;
};

const g = globalThis as unknown as { __vaultJobs?: Map<string, Job>; __vaultBackupLoop?: boolean };
export const jobs = (g.__vaultJobs ||= new Map<string, Job>());

/** Server-side copy (no re-upload) of a main-channel message into the backup channel. Returns the new message id. */
async function forwardToBackup(b: Bot, mainMsgId: number): Promise<number> {
  const randomId = bigInt(crypto.randomBytes(8).readBigInt64LE().toString());
  const res = await b.client.invoke(
    new Api.messages.ForwardMessages({
      fromPeer: b.main, toPeer: b.backup, id: [mainMsgId], randomId: [randomId], dropAuthor: true, silent: true,
    }),
  );
  return messageIdFrom(res);
}

/**
 * Send an upload to Telegram. `parts` may still be growing on disk (the browser is still
 * uploading); the uploader waits for bytes as needed, so both stages overlap.
 */
export async function processUpload(jobId: string, userId: number, name: string, mime: string, parts: GrowingFile[]) {
  const job = jobs.get(jobId)!;
  const sent = parts.map(() => 0);
  job.status = "telegram";

  const uploadPart = async (i: number, src: GrowingFile) => {
    const partName = parts.length === 1 ? name : `${name}.part${String(i + 1).padStart(3, "0")}`;
    const mainId = await withBot(async (b) => {
      sent[i] = 0;
      return uploadDocument(b, {
        src, peer: b.main, fileName: partName, mime, caption: `${partName}\n#u${userId}`,
        onProgress: (n) => { sent[i] = n; job.sent = sent.reduce((a, c) => a + c, 0); },
      });
    });

    let backupId: number | null = null;
    try {
      backupId = await withBot((b) => forwardToBackup(b, mainId));
    } catch (e) {
      console.error(`[vault] backup copy failed for ${partName}:`, (e as Error)?.message || e);
    }
    return { idx: i, size: src.size, main: mainId, backup: backupId };
  };

  try {
    // Parts (files > 1.9 GB) upload in parallel; round-robin gives each part a different bot.
    const results = await Promise.all(parts.map((p, i) => uploadPart(i, p)));
    const total = parts.reduce((a, p) => a + p.size, 0);
    const [{ id }] = await q<{ id: number }>(
      "INSERT INTO files(user_id, name, mime, size) VALUES($1,$2,$3,$4) RETURNING id",
      [userId, name, mime, total],
    );
    for (const r of results) {
      await q("INSERT INTO parts(file_id, idx, size, main_msg, backup_msg) VALUES($1,$2,$3,$4,$5)",
        [id, r.idx, r.size, r.main, r.backup]);
    }
    Object.assign(job, { status: "done", fileId: id, sent: total, backupOk: results.every((r) => r.backup) });
    // Make the JPEG preview (HEIC / big photos) now from the local copy, so the first view is instant.
    const { ensurePreview, needsPreview } = await import("./preview");
    if (needsPreview(mime, name, total)) {
      await ensurePreview(id, parts.length === 1 ? parts[0].path : undefined)
        .catch((e) => console.error("[vault] preview failed:", (e as Error)?.message || e));
    }
  } catch (e) {
    console.error("[vault] upload failed:", (e as Error)?.message || e);
    Object.assign(job, { status: "error", error: (e as Error)?.message || String(e) });
  } finally {
    for (const p of parts) fs.promises.rm(p.path, { force: true }).catch(() => {});
    setTimeout(() => jobs.delete(jobId), 60 * 60 * 1000);
  }
}

// ----------------------------------------------------------------------------- streaming
/** Stream bytes [start, end] of a file across its parts. Falls back to other bots and the backup channel. */
export async function* streamRange(parts: PartRow[], start: number, end: number): AsyncGenerator<Buffer> {
  let pos = start;
  let base = 0;
  for (const p of parts) {
    const pSize = Number(p.size);
    const pStart = base, pEnd = base + pSize - 1;
    base += pSize;
    if (pEnd < pos || pStart > end) continue;
    const stop = Math.min(end, pEnd);
    let failures = 0;

    while (pos <= stop) {
      const local = pos - pStart;
      const firstChunk = Math.floor(local / CHUNK);
      let skip = local % CHUNK;
      const nChunks = Math.ceil((skip + (stop - pos + 1)) / CHUNK);
      const [b] = await botOrder();
      // After repeated failures on main (e.g. message deleted), read from the backup channel.
      const useBackup = p.backup_msg != null && (p.main_msg == null || failures >= 2);
      const which = useBackup ? "backup" : "main";
      const mid = (useBackup ? p.backup_msg : p.main_msg)!;
      try {
        const msg = await getMessage(b, which, mid);
        const iter = b.client.iterDownload({
          file: msg.media!,
          offset: bigInt(firstChunk * CHUNK),
          requestSize: CHUNK,
          limit: nChunks,
        });
        for await (const raw of iter) {
          let chunk = Buffer.from(raw);
          if (skip) { chunk = chunk.subarray(skip); skip = 0; }
          const remaining = stop - pos + 1;
          if (chunk.length > remaining) chunk = chunk.subarray(0, remaining);
          if (!chunk.length) break;
          pos += chunk.length;
          yield chunk;
          if (pos > stop) break;
        }
        if (pos <= stop) throw new Error("download ended early");
      } catch (e) {
        failures++;
        forgetMessage(b, which, mid);
        console.warn(`[vault] stream error (${which} #${mid}) retry ${failures}:`, (e as Error)?.message || e);
        if (failures > 6) throw e;
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  }
}

// ----------------------------------------------------------------------------- delete
export async function deleteFile(id: number) {
  const parts = await q<PartRow>("SELECT * FROM parts WHERE file_id=$1", [id]);
  const mainIds = parts.map((p) => p.main_msg).filter((x): x is number => x != null);
  const backupIds = parts.map((p) => p.backup_msg).filter((x): x is number => x != null);
  try {
    await withBot(async (b) => {
      if (mainIds.length) await b.client.deleteMessages(b.main, mainIds, { revoke: true });
      if (backupIds.length) await b.client.deleteMessages(b.backup, backupIds, { revoke: true });
    });
  } catch (e) {
    console.warn("[vault] could not delete Telegram messages:", (e as Error)?.message || e);
  }
  await q("DELETE FROM files WHERE id=$1", [id]);
}

// ----------------------------------------------------------------------------- database backup
function pgDump(out: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn("pg_dump", ["--dbname", config.databaseUrl, "--format=custom", "--file", out]);
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`pg_dump exited ${code}: ${err}`))));
  });
}

export async function backupDatabase(): Promise<number> {
  fs.mkdirSync(config.tmpDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const name = `vault-db-${stamp}.dump`;
  const out = path.join(/*turbopackIgnore: true*/ config.tmpDir, name);
  try {
    await pgDump(out);
    const src = new GrowingFile(out, fs.statSync(out).size);
    src.finish();
    const msgId = await withBot((b) => uploadDocument(b, {
      src, peer: b.backup, fileName: name, mime: "application/octet-stream",
      caption: `#vault_db_backup ${name}\nRestore: pg_restore --clean -d <DATABASE_URL> ${name}`,
    }));
    await q("INSERT INTO meta(k, v) VALUES('last_db_backup', $1) ON CONFLICT(k) DO UPDATE SET v=$1",
      [String(Date.now())]);
    console.log(`[vault] database backed up to backup channel (msg ${msgId})`);
    return msgId;
  } finally {
    fs.promises.rm(out, { force: true }).catch(() => {});
  }
}

export async function lastBackup(): Promise<number | null> {
  const r = await q<{ v: string }>("SELECT v FROM meta WHERE k='last_db_backup'");
  return r[0] ? Number(r[0].v) : null;
}

export function startBackupLoop() {
  if (g.__vaultBackupLoop) return;
  g.__vaultBackupLoop = true;
  const tick = async () => {
    try {
      const last = (await lastBackup()) || 0;
      if (Date.now() - last >= DB_BACKUP_EVERY_MS) await backupDatabase();
    } catch (e) {
      console.error("[vault] db backup failed:", (e as Error)?.message || e);
    }
  };
  setTimeout(tick, 30_000);
  setInterval(tick, 60 * 60 * 1000);
}
