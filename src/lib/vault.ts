import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import bigInt from "big-integer";
import crypto from "crypto";
import { Api, client as tgClient } from "telegram";
import { CHUNK, DB_BACKUP_EVERY_MS, config } from "./config";
import { PartRow, q } from "./db";
import { Bot, botOrder, forgetMessage, getMessage, withBot } from "./telegram";

const { CustomFile } = tgClient.uploads;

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
  const updates = "updates" in res ? res.updates : [];
  for (const u of updates) {
    if (u instanceof Api.UpdateNewChannelMessage && u.message instanceof Api.Message) return u.message.id;
  }
  for (const u of updates) {
    if (u instanceof Api.UpdateMessageID) return u.id;
  }
  throw new Error("forward succeeded but no message id returned");
}

export async function processUpload(jobId: string, userId: number, name: string, mime: string, partPaths: string[]) {
  const job = jobs.get(jobId)!;
  const sent = partPaths.map(() => 0);
  const sizes = partPaths.map((p) => fs.statSync(p).size);
  job.status = "telegram";

  const uploadPart = async (i: number, p: string) => {
    const partName = partPaths.length === 1 ? name : `${name}.part${String(i + 1).padStart(3, "0")}`;
    const msg = await withBot(async (b) => {
      sent[i] = 0;
      const res = await b.client.sendFile(b.main, {
        file: new CustomFile(partName, sizes[i], p),
        forceDocument: true,
        caption: `${partName}\n#u${userId}`,
        silent: true,
        workers: 8,
        progressCallback: (f: number) => {
          sent[i] = Math.floor(f * sizes[i]);
          job.sent = sent.reduce((a, c) => a + c, 0);
        },
      });
      return res;
    });

    let backupId: number | null = null;
    try {
      backupId = await withBot((b) => forwardToBackup(b, msg.id));
    } catch (e) {
      console.error(`[vault] backup copy failed for ${partName}:`, (e as Error)?.message || e);
    }
    return { idx: i, size: sizes[i], main: msg.id, backup: backupId };
  };

  try {
    // Parts upload in parallel; round-robin gives each part a different bot.
    const results = await Promise.all(partPaths.map((p, i) => uploadPart(i, p)));
    const total = sizes.reduce((a, c) => a + c, 0);
    const [{ id }] = await q<{ id: number }>(
      "INSERT INTO files(user_id, name, mime, size) VALUES($1,$2,$3,$4) RETURNING id",
      [userId, name, mime, total],
    );
    for (const r of results) {
      await q("INSERT INTO parts(file_id, idx, size, main_msg, backup_msg) VALUES($1,$2,$3,$4,$5)",
        [id, r.idx, r.size, r.main, r.backup]);
    }
    Object.assign(job, { status: "done", fileId: id, sent: total, backupOk: results.every((r) => r.backup) });
  } catch (e) {
    console.error("[vault] upload failed:", e);
    Object.assign(job, { status: "error", error: (e as Error)?.message || String(e) });
  } finally {
    for (const p of partPaths) fs.promises.rm(p, { force: true }).catch(() => {});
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
    const size = fs.statSync(out).size;
    const msg = await withBot((b) =>
      b.client.sendFile(b.backup, {
        file: new CustomFile(name, size, out),
        forceDocument: true,
        silent: true,
        caption: `#vault_db_backup ${name}\nRestore: pg_restore --clean -d <DATABASE_URL> ${name}`,
      }),
    );
    await q("INSERT INTO meta(k, v) VALUES('last_db_backup', $1) ON CONFLICT(k) DO UPDATE SET v=$1",
      [String(Date.now())]);
    console.log(`[vault] database backed up to backup channel (msg ${msg.id})`);
    return msg.id;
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
