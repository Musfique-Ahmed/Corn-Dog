---
name: dev-up
description: Bring up all dev prereqs — start Postgres via docker compose, ping Ollama, run migrations, then launch the dev server. Use when the user wants to start working locally, says "spin up dev", "bring up the stack", or "I need Postgres + Ollama running".
---

# /dev-up

Get TrustCal running end-to-end from a cold machine.

## Steps

1. **Postgres** — `docker compose up -d postgres`. Wait for the healthcheck (compose doesn't define one, so poll `docker ps` until status is `Up`).
2. **DB reachable** — once the container is up, confirm port 5432 is reachable on the host (`nc -z localhost 5432` on Unix; PowerShell `Test-NetConnection localhost -Port 5432` on Windows). If `.env` has `DATABASE_PORT=5433`, fix it — `docker-compose.yml` maps host 5432.
3. **Ollama** — `curl -fsS http://localhost:11434/api/tags`. If it fails, tell the user to start Ollama (`ollama serve` in another shell).
4. **Models present** — check the response lists both `qwen3:8b` and `moondream:latest`. If not, run `ollama pull <missing-model>`.
5. **Migrations** — `npm run db:migrate` (compiles the server and runs `dist/server/scripts/migrate.js`).
6. **Server** — `npm run dev` (or `npm run dev:server` + `npm run dev:client` if the user prefers split processes).

## Health check

After the server boots, hit `http://127.0.0.1:3060/api/health` and report the JSON — `db: true` and `ollama: true` mean the stack is healthy.

## When things break

- **`db: false`** — container not up, or wrong port in `.env`. Fix and retry.
- **`ollama: false`** — Ollama not running, or wrong `OLLAMA_BASE_URL` in `.env`.
- **Migration errors** — usually a stale schema. Run `npm run db:reset` (drops + recreates) and re-migrate. Confirm with the user before `db:reset` — it's destructive.
