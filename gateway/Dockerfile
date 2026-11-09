# Local development image for the gateway. Not hardened for production.
# Build from the repository root: docker build -f gateway/Dockerfile .

FROM node:24-slim AS build
# Prisma's engines need OpenSSL, which slim images do not ship.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
# Corepack installs the pnpm version pinned in the root package.json.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# `pnpm deploy` resolves the root's workspace dependency on the scaffolder, and the
# scaffolder's workspace devDependency on the SDK; only their manifests are needed.
COPY create-gatepoint-app/package.json create-gatepoint-app/
COPY partner-sdk/package.json partner-sdk/
COPY gateway/package.json gateway/
COPY packages/policy/package.json packages/policy/
# `...` also installs the gateway's workspace dependencies (with their dev dependencies),
# so @gatepoint/policy can be built below.
RUN pnpm install --frozen-lockfile --filter "@gatepoint/gateway..."
COPY gateway/prisma gateway/prisma
COPY tsconfig.base.json ./
COPY gateway/tsconfig.json gateway/
COPY gateway/src gateway/src
# The gateway imports the policy engine from this workspace package's dist/.
COPY packages/policy/tsconfig.json packages/policy/
COPY packages/policy/src packages/policy/src
RUN pnpm --filter @gatepoint/policy build   && pnpm --filter @gatepoint/gateway generate && pnpm --filter @gatepoint/gateway build
# Production dependencies only, in a standalone node_modules for the runtime stage,
# then the Prisma client generated into it with the build stage's Prisma CLI.
RUN pnpm --filter @gatepoint/gateway deploy --prod --legacy /out \
  && rm -rf /out/prisma && cp -r gateway/prisma /out/prisma \
  && gateway/node_modules/.bin/prisma generate --schema /out/prisma/schema.prisma
# The Prisma CLI (schema setup at startup) and tsx (see CMD) are dev dependencies.
# Record their locked versions so the runtime stage can install just those globally.
RUN cd gateway && node -p "['prisma', 'tsx'].map((n) => n + '@' + require('./node_modules/' + n + '/package.json').version).join(' ')" > /global-tools.txt

FROM node:24-slim AS runtime
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY --from=build /global-tools.txt /tmp/global-tools.txt
RUN npm install -g $(cat /tmp/global-tools.txt) && npm cache clean --force && rm /tmp/global-tools.txt
ENV NODE_ENV=production PRISMA_HIDE_UPDATE_MESSAGE=1
COPY --from=build --chown=node:node /out/package.json ./
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/prisma ./prisma
COPY --from=build --chown=node:node /repo/gateway/dist ./dist
COPY --chown=node:node gateway/docker/ensure-indexes.sql ./docker/ensure-indexes.sql
USER node
EXPOSE 3000
# There is no baseline migration yet, so `prisma migrate deploy` fails on an empty
# database. `db push` creates the schema instead (same as the README's manual setup),
# and ensure-indexes.sql adds the indexes db push cannot express.
# tsx runs the compiled output because tsc emits extensionless ESM imports that
# plain `node` cannot resolve.
CMD ["sh", "-c", "prisma db push --skip-generate && prisma db execute --schema prisma/schema.prisma --file docker/ensure-indexes.sql && exec tsx dist/server.js"]
