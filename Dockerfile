# ---- build
# syntax=docker/dockerfile:1
FROM node:24-alpine AS build
RUN apk add --no-cache python3 make g++
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund --fetch-retries=5 --fetch-timeout=120000
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ---- run
FROM node:24-alpine
WORKDIR /app
# pg_dump for the daily database backup (must match/exceed the Postgres server version)
RUN apk add --no-cache postgresql17-client
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 TMP_DIR=/app/data/tmp
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
# telegram + pg are external packages: copy them (and their deps) in full
COPY --from=build /app/node_modules ./node_modules
RUN mkdir -p /app/data/tmp && chown -R node:node /app/data
USER node
EXPOSE 3000
CMD ["node", "server.js"]
