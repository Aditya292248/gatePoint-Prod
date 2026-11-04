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
RUN pnpm install --frozen-lockfile --filter gatepoint-web-ui
ARG VITE_API_URL=http://localhost:3000
ENV VITE_API_URL=$VITE_API_URL
COPY web-ui web-ui
RUN pnpm --filter gatepoint-web-ui build

FROM nginx:alpine
COPY web-ui/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/web-ui/dist /usr/share/nginx/html
EXPOSE 80
