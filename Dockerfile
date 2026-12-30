# One image for the web app, the worker and the migrations:
#   docker run ... stockpilot                              web app on port 3000
#   docker run ... stockpilot node --import tsx jobs/worker.ts
#   docker run ... stockpilot node --import tsx scripts/migrate.ts
# Secrets come in as environment variables at run time. None are in the image.
FROM node:22-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm install -g pnpm@11.22.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build && rm -rf .next/cache

FROM base AS prod-deps
RUN pnpm install --frozen-lockfile --prod

FROM node:22-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY . .
COPY --from=build /app/.next ./.next
RUN chown -R node:node .next
USER node
EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start"]
