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
COPY gateway/package.json gateway/
COPY packages/policy/package.json packages/policy/
COPY packages/connectors/package.json packages/connectors/
# `...` also installs the gateway's workspace dependencies (with their dev dependencies),
# so @gatepoint/policy and @gatepoint/connectors can be built below.
RUN pnpm install --frozen-lockfile --filter "@gatepoint/gateway..."
COPY gateway/prisma gateway/prisma
COPY tsconfig.base.json ./
COPY gateway/tsconfig.json gateway/
COPY gateway/src gateway/src
# The gateway imports the policy engine and the connector manifests from these workspace
# packages' dist/ (connectors depends on policy, so policy builds first).
COPY packages/policy/tsconfig.json packages/policy/
COPY packages/policy/src packages/policy/src
COPY packages/connectors/tsconfig.json packages/connectors/
COPY packages/connectors/src packages/connectors/src
RUN pnpm --filter @gatepoint/policy build   && pnpm --filter @gatepoint/connectors build   && pnpm --filter @gatepoint/gateway generate   && pnpm --filter @gatepoint/gateway build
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
# Where the gateway keeps the secrets it generates (src/lib/bootstrapSecrets.ts). Mount a volume here:
# a new named volume takes this directory's owner, so the node user can write to it. Without a mount
# the gateway does not use it, since secrets written into the container would vanish with it.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
USER node
EXPOSE 3000
# `migrate deploy` builds an empty database from prisma/migrations and applies new
# migrations on later starts (same as the README's manual setup).
# tsx runs the compiled output because tsc emits extensionless ESM imports that
# plain `node` cannot resolve.
# --liftoff-only: after the first few SQL parses, V8 recompiles libpg-query's WebAssembly parser
# (Supabase run_query and apply_migration) with its optimizing compiler in the background, which
# briefly needs about 500 MB more; on a 512 MB machine the kernel kills the gateway. The baseline
# compiler keeps a parse well under a millisecond. NODE_OPTIONS does not accept this flag.
CMD ["sh", "-c", "prisma migrate deploy && exec tsx --liftoff-only dist/server.js"]
