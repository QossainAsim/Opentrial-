FROM node:24-bookworm-slim AS web
WORKDIR /build
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --ignore-scripts
COPY apps/web/ ./
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /app
ARG RELEASE_COMMIT=development
ENV NODE_ENV=production PORT=3000 RELEASE_COMMIT=${RELEASE_COMMIT}
LABEL org.opencontainers.image.revision=${RELEASE_COMMIT}
LABEL org.opencontainers.image.source="https://github.com/QossainAsim/Opentrial-"
COPY --from=web /build/dist ./apps/web/dist
COPY apps/api/package.json apps/api/package-lock.json ./apps/api/
RUN npm ci --prefix apps/api --omit=dev --ignore-scripts
COPY apps/api/src ./apps/api/src
COPY db/migrations ./db/migrations
USER node
EXPOSE 3000
CMD ["node", "apps/api/src/server.mjs"]
