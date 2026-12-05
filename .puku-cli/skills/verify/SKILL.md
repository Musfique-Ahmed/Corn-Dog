---
name: verify
description: Run full verification — client typecheck, server typecheck, and server tests — before committing or opening a PR. Use when the user asks to "verify", "check everything", "run CI locally", or before pushing changes.
---

# /verify

Run the same gates that would catch a bad commit:

1. `npm run typecheck` — runs both `tsc --noEmit` (client) and `tsc --noEmit -p tsconfig.server.json` (server). Surfaces type errors across both tsconfigs in one pass.
2. `npm run test` — builds the server (`tsc -p tsconfig.server.json`) then runs `node --test dist/server/tests/*.test.js`. Tests in `tests/*.test.ts` are pure-node tests (no Jest/Vitest), so they run from compiled JS in `dist/server/tests/`.

Report each gate's pass/fail and surface the first error block from any failing gate. If both pass, say "clean" — no extra prose.

If `node_modules/` is missing, prompt the user to run `npm install` first; do not auto-install.

Do not run `npm run build:client` here — that produces a static dist that only matters at deploy time. If the user wants production-safety, suggest `npm run build` (server) and `npm run build:client` separately.
