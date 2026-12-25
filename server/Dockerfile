# Production Container for RD TIME DASHBOARD Express Backend
# Build from repository root:
#   docker build -f server/Dockerfile -t rd-dashboard-server .
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
COPY shared/package.json ./shared/
COPY database/package.json ./database/
COPY server/package.json ./server/
COPY client/package.json ./client/

RUN npm ci

COPY shared ./shared
COPY database ./database
COPY server ./server

RUN npm run build:shared && npm run build:database && npm run build:server

FROM node:22-alpine AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV TZ=Asia/Kolkata
ENV PORT=3001
ENV HOST=0.0.0.0

COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/shared/package.json ./shared/
COPY --from=builder /app/shared/dist ./shared/dist
COPY --from=builder /app/database/package.json ./database/
COPY --from=builder /app/database/dist ./database/dist
COPY --from=builder /app/database/schema.sql ./database/schema.sql
COPY --from=builder /app/server/package.json ./server/
COPY --from=builder /app/server/dist ./server/dist

RUN addgroup -S rdgroup && adduser -S rduser -G rdgroup
USER rduser

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3001/api/health || exit 1

CMD ["node", "server/dist/index.js"]
