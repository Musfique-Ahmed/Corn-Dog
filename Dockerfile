# TrustCal — the application image.
#
# Two stages.
#
# The **builder** carries the development dependencies and produces the
# two artifacts the application needs: the compiled server under
# `dist/server/`, and the built client under `client/dist/`. It also
# produces the *runtime* dependency tree, so the runtime stage never
# needs the development ones.
#
# The **runtime** stage carries only what the application needs to run:
# the production dependencies, the compiled server, the built client,
# and the storage directory. It carries no development dependency, no
# build output beyond what the application loads, and — importantly —
# **no environment file**.
#
# The environment file is excluded twice over: `.dockerignore` keeps it
# out of the build context, and no `COPY` in this file names it. A
# secret that is in the image is a secret in the image layer, where it
# survives every later deletion of the file.
#
# The runtime stage runs as a non-root user. The application writes
# only to the storage directory, and that directory is a named volume
# in the compose stack (F3-T9), so the volume's ownership is the only
# thing that has to be right.

# ---------------------------------------------------------------------------
# The builder
# ---------------------------------------------------------------------------
FROM node:20-bookworm-slim AS builder

WORKDIR /app

# The dependency tree is installed from the lock file alone, before the
# sources are copied, so a change to a source file does not invalidate
# the dependency layer. `--include=dev` because the compiler, the
# bundler, and their type definitions are needed here.
COPY package.json package-lock.json ./
RUN npm ci --include=dev

# The sources. `tsconfig.server.json` emits to `dist/server/`, and the
# compiled output lands at `dist/server/server/index.js` because the
# server source is under `server/` but the emitted tree is rooted at
# the project root.
COPY tsconfig.json tsconfig.server.json vite.config.ts ./
COPY shared/ ./shared/
COPY server/ ./server/
COPY scripts/ ./scripts/
COPY client/ ./client/
COPY db/ ./db/

# The server compiles, and the client bundles.
RUN npm run build && npm run build:client

# The runtime dependency tree, produced from the lock file alone so it
# holds exactly the production dependencies and their transitive ones.
RUN npm ci --omit=dev && npm cache clean --force

# ---------------------------------------------------------------------------
# The runtime
# ---------------------------------------------------------------------------
FROM node:20-bookworm-slim AS runtime

# The application's timezone and locale are set explicitly: a container
# that inherits the host's timezone writes timestamps that cannot be
# compared with anything outside it.
ENV NODE_ENV=production \
    TZ=UTC \
    STORAGE_PATH=/app/data

WORKDIR /app

# The production dependencies, and the manifest they were installed
# from. `package.json` is not optional: the configuration module walks
# up from its own directory looking for it to find the project root,
# and without it the storage root and the upload directory resolve
# against the wrong place.
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json

# The compiled server.
COPY --from=builder /app/dist/server ./dist/server

# The built client. The server serves it when it is present, so the
# image carries the whole application rather than only the API.
COPY --from=builder /app/client/dist ./client/dist

# The migrations. The server applies them as it starts.
COPY --from=builder /app/db ./db

# The storage root. The uploaded files, the extracted text, the
# generated exports, and the logs live here. It is created empty and
# owned by the runtime user; in the compose stack it is a named
# volume, so the data outlives the container.
RUN mkdir -p /app/data && chown -R node:node /app

# The application runs as an unprivileged user. The `node` user ships
# with the base image.
USER node

EXPOSE 3060

# The liveness probe. It consults no dependency, so it stays green
# while the database is down — which is the point of separating it from
# the readiness probe.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.SERVER_PORT||3060)+'/api/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# The start command. `server/index.ts` runs the migrations and then
# listens, so the database schema is brought up to date as the process
# starts.
CMD ["node", "dist/server/server/index.js"]
