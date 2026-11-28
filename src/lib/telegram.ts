import crypto from "crypto";
import bigInt from "big-integer";
import { Api, TelegramClient, errors, sessions } from "telegram";

const { StringSession } = sessions;
type StringSession = InstanceType<typeof sessions.StringSession>;
import { config } from "./config";
import { q } from "./db";

export type Bot = {
  name: string;
  client: TelegramClient;
  main: Api.TypeInputPeer;
  backup: Api.TypeInputPeer;
};

type PoolState = { bots: Bot[]; rr: number };
const g = globalThis as unknown as { __vaultBots?: Promise<PoolState> };

/** Resolve a "-100…" channel ID. Bots may look up channels they belong to with access_hash 0. */
async function channelPeer(client: TelegramClient, markedId: string): Promise<Api.TypeInputPeer> {
  const raw = markedId.trim().replace(/^-100/, "");
  if (!/^\d+$/.test(raw)) throw new Error(`Invalid channel ID ${markedId} (expected -100…)`);
  const res = await client
    .invoke(new Api.channels.GetChannels({ id: [new Api.InputChannel({ channelId: bigInt(raw), accessHash: bigInt.zero })] }))
    .catch((e) => {
      throw new Error(`cannot access channel ${markedId} (${(e as Error).message}). Add this bot as admin there.`);
    });
  const ch = res.chats[0];
  if (!(ch instanceof Api.Channel)) throw new Error(`Channel ${markedId} not accessible`);
  if (!ch.adminRights?.postMessages && !ch.creator) {
    throw new Error(`Bot is not an admin with "Post messages" in channel "${ch.title}"`);
  }
  return new Api.InputPeerChannel({ channelId: ch.id, accessHash: ch.accessHash! });
}

async function startBot(token: string, i: number): Promise<Bot> {
  const key = crypto.createHash("sha256").update(token).digest("hex");
  const row = (await q<{ session: string }>("SELECT session FROM bot_sessions WHERE token_hash=$1", [key]))[0];
  const client = new TelegramClient(new StringSession(row?.session || ""), config.apiId, config.apiHash, {
    connectionRetries: 10,
    autoReconnect: true,
  });
  client.setLogLevel("error" as never);
  await client.start({ botAuthToken: token });
  const saved = (client.session as StringSession).save();
  await q(
    "INSERT INTO bot_sessions(token_hash, session) VALUES($1,$2) ON CONFLICT(token_hash) DO UPDATE SET session=$2",
    [key, saved],
  );
  const me = (await client.getMe()) as Api.User;
  const main = await channelPeer(client, config.mainChannel);
  const backup = await channelPeer(client, config.backupChannel);
  console.log(`[vault] bot${i} @${me.username} ready`);
  return { name: `@${me.username}`, client, main, backup };
}

export function bots(): Promise<PoolState> {
  if (!g.__vaultBots) {
    g.__vaultBots = (async () => {
      const results = await Promise.allSettled(config.botTokens.map((t, i) => startBot(t, i)));
      const ok: Bot[] = [];
      results.forEach((r, i) => {
        if (r.status === "fulfilled") ok.push(r.value);
        else console.error(`[vault] bot${i} failed (is it admin in BOTH channels?):`, r.reason?.message || r.reason);
      });
      if (!ok.length) throw new Error("No working bots. Check tokens and that bots are admins in both channels.");
      return { bots: ok, rr: 0 };
    })().catch((e) => {
      g.__vaultBots = undefined;
      throw e;
    });
  }
  return g.__vaultBots;
}

/** Healthy bots starting with the next one (round robin). */
export async function botOrder(): Promise<Bot[]> {
  const s = await bots();
  const start = s.rr++ % s.bots.length;
  return [...s.bots.slice(start), ...s.bots.slice(0, start)];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run fn on the next bot; on error / flood wait fall over to the next bot. */
export async function withBot<T>(fn: (b: Bot) => Promise<T>): Promise<T> {
  let last: unknown;
  for (let round = 0; round < 2; round++) {
    for (const b of await botOrder()) {
      try {
        return await fn(b);
      } catch (e) {
        last = e;
        if (e instanceof errors.FloodWaitError) {
          if (round === 1 && e.seconds <= 60) {
            await sleep(e.seconds * 1000);
            try { return await fn(b); } catch (e2) { last = e2; }
          }
        } else {
          console.warn(`[vault] ${b.name} failed, trying next bot:`, (e as Error)?.message || e);
        }
      }
    }
  }
  throw last;
}

// Messages carry a file_reference that expires, so cache them only briefly.
const msgCache = new Map<string, { at: number; msg: Api.Message }>();
const MSG_TTL = 20 * 60 * 1000;

export async function getMessage(b: Bot, which: "main" | "backup", id: number): Promise<Api.Message> {
  const key = `${b.name}:${which}:${id}`;
  const hit = msgCache.get(key);
  if (hit && Date.now() - hit.at < MSG_TTL) return hit.msg;
  const [m] = await b.client.getMessages(which === "main" ? b.main : b.backup, { ids: [id] });
  if (!m || !m.media) throw new Error(`message ${id} missing in ${which} channel`);
  msgCache.set(key, { at: Date.now(), msg: m });
  return m;
}

export function forgetMessage(b: Bot, which: "main" | "backup", id: number) {
  msgCache.delete(`${b.name}:${which}:${id}`);
}
