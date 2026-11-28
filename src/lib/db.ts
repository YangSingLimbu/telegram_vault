import { Pool } from "pg";
import { config } from "./config";

const g = globalThis as unknown as { __vaultDb?: Pool; __vaultDbReady?: Promise<void> };

export function pool(): Pool {
  if (!g.__vaultDb) g.__vaultDb = new Pool({ connectionString: config.databaseUrl, max: 10 });
  return g.__vaultDb;
}

export function dbReady(): Promise<void> {
  if (!g.__vaultDbReady) {
    g.__vaultDbReady = pool()
      .query(`
        CREATE TABLE IF NOT EXISTS files(
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          mime TEXT NOT NULL,
          size BIGINT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          thumb BYTEA
        );
        CREATE TABLE IF NOT EXISTS parts(
          file_id INT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
          idx INT NOT NULL,
          size BIGINT NOT NULL,
          main_msg INT,
          backup_msg INT,
          PRIMARY KEY(file_id, idx)
        );
        CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
        CREATE TABLE IF NOT EXISTS bot_sessions(token_hash TEXT PRIMARY KEY, session TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS users(
          id SERIAL PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          is_admin BOOLEAN NOT NULL DEFAULT false,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS sessions(
          token_hash TEXT PRIMARY KEY,
          user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at TIMESTAMPTZ NOT NULL
        );
        ALTER TABLE files ADD COLUMN IF NOT EXISTS user_id INT REFERENCES users(id) ON DELETE CASCADE;
        ALTER TABLE files ADD COLUMN IF NOT EXISTS duration REAL;
        ALTER TABLE files ADD COLUMN IF NOT EXISTS preview BYTEA;
        CREATE INDEX IF NOT EXISTS files_user_idx ON files(user_id, id DESC);
      `)
      .then(() => undefined)
      .catch((e) => {
        g.__vaultDbReady = undefined;
        throw e;
      });
  }
  return g.__vaultDbReady;
}

export async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  await dbReady();
  const r = await pool().query(sql, params);
  return r.rows as T[];
}

export type PartRow = { file_id: number; idx: number; size: string; main_msg: number | null; backup_msg: number | null };
export type FileRow = { id: number; user_id: number | null; name: string; mime: string; size: string; created_at: Date };
