# Local development image for the gateway. Not hardened for production.

FROM node:24-slim AS build
WORKDIR /app
# Prisma's engines need OpenSSL, which slim images do not ship.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
RUN npx prisma generate
COPY tsconfig.json ./
COPY src ./src
RUN npm run build
# Drop dev dependencies; the generated client in node_modules/.prisma is kept.
RUN npm prune --omit=dev

FROM node:24-slim AS runtime
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
# The Prisma CLI (schema setup at startup) and tsx (see CMD) are dev dependencies.
# Install them globally at the versions locked in package-lock.json instead of
# shipping all dev dependencies.
COPY package-lock.json ./
RUN lock() { node -p "require('./package-lock.json').packages['node_modules/$1'].version"; } \
  && npm install -g "prisma@$(lock prisma)" "tsx@$(lock tsx)" \
  && npm cache clean --force
ENV NODE_ENV=production PRISMA_HIDE_UPDATE_MESSAGE=1
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node docker/ensure-indexes.sql ./docker/ensure-indexes.sql
USER node
EXPOSE 3000
# There is no baseline migration yet, so `prisma migrate deploy` fails on an empty
# database. `db push` creates the schema instead (same as the README's manual setup),
# and ensure-indexes.sql adds the indexes db push cannot express.
# tsx runs the compiled output because tsc emits extensionless ESM imports that
# plain `node` cannot resolve.
CMD ["sh", "-c", "prisma db push --skip-generate && prisma db execute --schema prisma/schema.prisma --file docker/ensure-indexes.sql && exec tsx dist/index.js"]
