import crypto from "crypto";
import fs from "fs";
import bigInt from "big-integer";
import { Api, TelegramClient, errors, sessions } from "telegram";
import { config } from "./config";
import type { Bot } from "./telegram";

/**
 * Fast Telegram uploader.
 *
 * GramJS uploads a file over ONE connection in fixed batches (send 8 parts, wait for all, repeat),
 * so speed is capped by round-trip time. Here every bot gets several extra connections (same
 * authorization, separate MTProto sessions) and parts flow through a sliding window, so a slow
 * part never stalls the others. Parts can also be read while the browser is still uploading.
 */

const PART = 512 * 1024;                 // max part size Telegram accepts
const BIG_FILE = 10 * 1024 * 1024;       // > 10 MB must use SaveBigFilePart
const CONNECTIONS_PER_BOT = Number(process.env.UPLOAD_CONNECTIONS || 8);
const IN_FLIGHT = Number(process.env.UPLOAD_IN_FLIGHT || 32);

/** Bytes of a file that are being written to disk while we upload them. */
export class GrowingFile {
  written = 0;
  done = false;
  error: Error | null = null;
  private waiters: (() => void)[] = [];

  constructor(public path: string, public size: number) {}

  update(written: number) { this.written = written; this.wake(); }
  finish() { this.done = true; this.written = this.size; this.wake(); }
  fail(e: Error) { this.error = e; this.wake(); }

  async waitFor(end: number) {
    while (this.written < end && !this.done) {
      if (this.error) throw this.error;
      await new Promise<void>((r) => this.waiters.push(r));
    }
    if (this.error) throw this.error;
  }

  private wake() { const w = this.waiters; this.waiters = []; w.forEach((f) => f()); }
}

type Pool = { clients: TelegramClient[]; ready: Promise<void> };
const g = globalThis as unknown as { __vaultUploadPools?: Map<string, Pool> };
const pools = (g.__vaultUploadPools ||= new Map());

/** Extra connections for a bot, created lazily and kept open. */
async function connections(bot: Bot): Promise<TelegramClient[]> {
  let p = pools.get(bot.name);
  if (!p) {
    const saved = (bot.client.session as InstanceType<typeof sessions.StringSession>).save();
    const clients = Array.from({ length: CONNECTIONS_PER_BOT }, () => {
      const c = new TelegramClient(new sessions.StringSession(saved), config.apiId, config.apiHash, {
        connectionRetries: 10, autoReconnect: true,
      });
      c.setLogLevel("error" as never);
      return c;
    });
    p = {
      clients,
      ready: Promise.all(clients.map((c) => c.connect())).then(() => undefined).catch((e) => {
        pools.delete(bot.name);
        throw e;
      }),
    };
    pools.set(bot.name, p);
  }
  await p.ready;
  return p.clients;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const randomLong = () => bigInt(crypto.randomBytes(8).readBigInt64LE().toString());

/** Upload bytes [0,size) of `src` as a document into `peer`. Returns the new message id. */
export async function uploadDocument(bot: Bot, opts: {
  src: GrowingFile;
  peer: Api.TypeInputPeer;
  fileName: string;
  mime: string;
  caption: string;
  onProgress?: (bytesDone: number) => void;
}): Promise<number> {
  const { src } = opts;
  const size = src.size;
  const total = Math.max(1, Math.ceil(size / PART));
  const big = size > BIG_FILE;
  const fileId = randomLong();
  const conns = await connections(bot);
  const fh = await openWhenReady(src);
  let done = 0;
  let next = 0;
  let failed: unknown = null;

  const sendPart = async (idx: number, worker: number) => {
    const start = idx * PART;
    const len = Math.min(PART, size - start);
    await src.waitFor(start + len);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, start);
    for (let attempt = 0; ; attempt++) {
      const c = conns[(worker + attempt) % conns.length];
      try {
        const ok = await c.invoke(big
          ? new Api.upload.SaveBigFilePart({ fileId, filePart: idx, fileTotalParts: total, bytes: buf })
          : new Api.upload.SaveFilePart({ fileId, filePart: idx, bytes: buf }));
        if (!ok) throw new Error("part rejected");
        done += len;
        opts.onProgress?.(done);
        return;
      } catch (e) {
        if (e instanceof errors.FloodWaitError) { await sleep((e.seconds + 1) * 1000); continue; }
        if (attempt >= 6) throw e;
        await sleep(400 * (attempt + 1));
      }
    }
  };

  // Sliding window: each lane keeps pulling the next part until none are left.
  const lanes = Array.from({ length: Math.min(IN_FLIGHT, total) }, async (_, lane) => {
    while (!failed && next < total) {
      const idx = next++;
      try { await sendPart(idx, lane); } catch (e) { failed = e; }
    }
  });
  try {
    await Promise.all(lanes);
  } finally {
    await fh.close().catch(() => {});
  }
  if (failed) throw failed;

  const file = big
    ? new Api.InputFileBig({ id: fileId, parts: total, name: opts.fileName })
    : new Api.InputFile({ id: fileId, parts: total, name: opts.fileName, md5Checksum: "" });

  const res = await bot.client.invoke(new Api.messages.SendMedia({
    peer: opts.peer,
    media: new Api.InputMediaUploadedDocument({
      file,
      mimeType: opts.mime || "application/octet-stream",
      attributes: [new Api.DocumentAttributeFilename({ fileName: opts.fileName })],
      forceFile: true,
    }),
    message: opts.caption,
    randomId: randomLong(),
    silent: true,
  }));
  return messageIdFrom(res);
}

export function messageIdFrom(res: Api.TypeUpdates): number {
  const updates = "updates" in res ? res.updates : [];
  for (const u of updates) {
    if ((u instanceof Api.UpdateNewChannelMessage || u instanceof Api.UpdateNewMessage) && u.message instanceof Api.Message) {
      return u.message.id;
    }
  }
  for (const u of updates) if (u instanceof Api.UpdateMessageID) return u.id;
  throw new Error("Telegram did not return a message id");
}

async function openWhenReady(src: GrowingFile): Promise<fs.promises.FileHandle> {
  await src.waitFor(Math.min(1, src.size));
  return fs.promises.open(src.path, "r");
}
