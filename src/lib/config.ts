import path from "path";

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

// Read lazily so `next build` works without secrets.
export const config = {
  get apiId() { return Number(need("API_ID")); },
  get apiHash() { return need("API_HASH"); },
  get botTokens() { return need("BOT_TOKENS").split(",").map((t) => t.trim()).filter(Boolean); },
  get mainChannel() { return need("MAIN_CHANNEL_ID"); },
  get backupChannel() { return need("BACKUP_CHANNEL_ID"); },
  /** Set ALLOW_SIGNUP=false to stop new accounts (existing users can still log in). */
  get allowSignup() { return (process.env.ALLOW_SIGNUP || "true").toLowerCase() !== "false"; },
  /** Optional: when set, new accounts need this code. */
  get inviteCode() { return process.env.INVITE_CODE || ""; },
  get databaseUrl() { return need("DATABASE_URL"); },
  get tmpDir() { return process.env.TMP_DIR || path.join(/*turbopackIgnore: true*/ process.cwd(), "data", "tmp"); },
};

export const CHUNK = 1024 * 1024;        // Telegram download chunk (1 MiB)
export const PART_SIZE = 1900 * CHUNK;   // split files above this (Telegram limit 2000 MiB)
export const DB_BACKUP_EVERY_MS = 24 * 3600 * 1000;
