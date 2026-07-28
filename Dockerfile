# syntax=docker/dockerfile:1

# Debian rather than Alpine: sharp and better-sqlite3 both have glibc prebuilds,
# so there is no compile step and no musl surprises.
FROM node:24-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm install --include=dev

COPY packages/shared packages/shared
COPY apps/server apps/server
COPY apps/web apps/web
RUN npm run build

# Reinstall production-only deps for the runtime layer.
RUN npm prune --omit=dev


FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

# fontconfig + a real font: collage badges and "+N more" tiles are rendered as
# SVG text, which silently draws as boxes without them.
RUN apt-get update \
  && apt-get install -y --no-install-recommends fontconfig fonts-dejavu-core \
  && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/server/migrations ./apps/server/migrations
COPY --from=build /app/apps/server/package.json ./apps/server/package.json
COPY --from=build /app/apps/web/dist ./apps/web/dist

ENV DATA_DIR=/data
# Owned by `node` (uid 1000) *before* VOLUME: a fresh volume inherits the image
# directory's ownership, and without this the unprivileged process cannot create
# the database. A bind mount still takes the host directory's owner, so
# `./data` on the host must belong to uid 1000.
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
EXPOSE 3901

USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3901)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/server/dist/index.js"]
