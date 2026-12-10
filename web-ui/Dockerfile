# Local development image for the web UI. VITE_API_URL is the gateway URL as the
# browser sees it; Vite bakes it into the bundle at build time.
# Build from the repository root: docker build -f web-ui/Dockerfile .

FROM node:24-slim AS build
# Corepack installs the pnpm version pinned in the root package.json.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY web-ui/package.json web-ui/
RUN pnpm install --frozen-lockfile --filter @gatepoint/web
ARG VITE_API_URL=http://localhost:3000
ENV VITE_API_URL=$VITE_API_URL
COPY web-ui web-ui
RUN pnpm --filter @gatepoint/web build

FROM nginx:alpine
# The image's entrypoint renders /etc/nginx/templates/*.template into /etc/nginx/conf.d/ with envsubst
# on every start, substituting only the variables the filter matches. The default upstream is the
# compose service; Fly.io sets the gateway app's Flycast name instead (deploy/fly/web/fly.toml).
ENV GATEPOINT_GATEWAY_UPSTREAM=gateway:3000 \
    NGINX_ENVSUBST_FILTER=^GATEPOINT_
COPY web-ui/nginx.conf.template /etc/nginx/templates/default.conf.template
# Staging's password gate; it does nothing unless GATEPOINT_SITE_PASSWORD is set (deploy/fly/staging-web).
COPY web-ui/docker-entrypoint.d/40-gatepoint-site-password.sh /docker-entrypoint.d/
RUN chmod 755 /docker-entrypoint.d/40-gatepoint-site-password.sh
COPY --from=build /repo/web-ui/dist /usr/share/nginx/html
EXPOSE 80
