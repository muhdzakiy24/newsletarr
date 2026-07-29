# syntax=docker/dockerfile:1

# Alpine: as of better-sqlite3@12 and sharp@0.35 both publish **linuxmusl**
# prebuilds for x64 and arm64, so there is still no compile step — which was the
# only reason this was Debian. Check both before bumping either: if a version
# without a musl prebuild slips in, `npm install` falls through to node-gyp and
# the build dies here rather than at runtime (no compiler in the image).
FROM node:24-alpine AS build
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

# Reinstall production-only deps for the runtime layer. The extra removals are
# things `prune` keeps but the runtime cannot use: the SQLite C sources the
# prebuilt addon was compiled from (`build/Release` is what actually loads), and
# type declarations. Both have to go here, in the stage that is copied *from* —
# deleting them in the runtime stage would only write a whiteout over layers the
# image still carries.
RUN npm prune --omit=dev \
  && rm -rf node_modules/better-sqlite3/deps node_modules/better-sqlite3/src node_modules/@types


FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

# fontconfig + a real font: collage badges and "+N more" tiles are rendered as
# SVG text, which silently draws as boxes without them.
RUN apk add --no-cache fontconfig font-dejavu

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
