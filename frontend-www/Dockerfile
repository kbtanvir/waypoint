# Build context: the folder holding pnpm-workspace.yaml (see docker-compose.yml).
FROM node:22-slim AS build
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY backend/package.json backend/
COPY frontend-www/package.json frontend-www/
COPY vitest/package.json vitest/
COPY playwright/package.json playwright/
RUN pnpm install --frozen-lockfile --filter @eg/waypoint-frontend-www
COPY frontend-www frontend-www
RUN pnpm --filter @eg/waypoint-frontend-www build

FROM nginx:1.27-alpine
COPY frontend-www/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend-www/dist /usr/share/nginx/html
EXPOSE 80
