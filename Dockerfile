# Multi-stage production Dockerfile for Plenti Backend / API Gateway / Microservices
FROM node:20-alpine AS deps
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

FROM node:20-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=5000

COPY --from=deps /app/node_modules ./node_modules
COPY package*.json ./
COPY server ./server
COPY gateway ./gateway
COPY services ./services
COPY scripts ./scripts
COPY assets ./assets
COPY index.html login.html signup.html business-dashboard.html admin-dashboard.html customer-dashboard.html ./

RUN mkdir -p /app/logs && chown -R node:node /app
USER node

EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || process.env.GATEWAY_PORT || 5000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/server.js"]
