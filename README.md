# Vault: photos & videos stored in Telegram

Next.js app (mobile-first) that uploads, views, streams and downloads images/videos.
Files live in a private Telegram channel; a copy of each goes to a backup channel.
PostgreSQL keeps the index (names → Telegram message IDs) and is dumped to the backup channel daily.

## How it works
- **Upload**: browser → `/api/upload` → temp file on the server → a bot sends it to *Vault main* → it's forwarded (server side, instant) to *Vault backup*.
- **Bots**: all bots in `BOT_TOKENS` share the work round-robin; if one fails or hits a rate limit, the next takes over.
- **Big files**: files over 1.9 GB are split into parts, uploaded in parallel by different bots, and joined again when streamed.
- **View/stream**: `/api/files/:id/content` supports HTTP Range, so videos seek instantly.
- **Backup**: if a file is missing in *Vault main*, it is served from *Vault backup* automatically.
- **Thumbnails** are generated in the browser and stored in Postgres, so the gallery loads fast.

## Run locally
```bash
cp .env.example .env    # fill in values
docker compose up -d --build
open http://localhost:3100
```

## Deploy to your VPS
```bash
# on your Mac
rsync -av --exclude node_modules --exclude .next ./ user@YOUR_VPS:~/telegram-vault/

# on the VPS
cd ~/telegram-vault
docker compose up -d --build
docker compose logs -f app       # should print "[vault] botN @name ready" for every bot
```
The app listens on `127.0.0.1:3100` only. Put HTTPS in front of it (needed for "Add to Home Screen" on phones), e.g. with Caddy:
```
vault.yourdomain.com {
    reverse_proxy 127.0.0.1:3100
    request_body {
        max_size 10GB
    }
}
```
With Nginx instead, set `client_max_body_size 0;` and `proxy_request_buffering off;`.

Make sure the VPS has free disk space at least as large as your biggest upload (files are staged in the `uploads_tmp` volume before they go to Telegram).

## Updating secrets
Edit `.env`, then `docker compose up -d` (no rebuild needed).
To rotate a bot token: @BotFather → `/revoke` → put the new token in `BOT_TOKENS`.

## Restore the database from Telegram
Open *Vault backup*, search `#vault_db_backup`, download the newest `.dump`, then:
```bash
docker compose cp vault-db-XXXX.dump db:/tmp/restore.dump
docker compose exec db pg_restore --clean --if-exists -U vault_user -d telegram_vault /tmp/restore.dump
```
