# syntax=docker/dockerfile:1
# Server Panel image. Dependencies are vendored in node_modules/, so no npm install / network is needed to build.
FROM node:22-alpine

ENV NODE_ENV=production \
    PANEL_HOST=0.0.0.0 \
    PANEL_ALLOW_OPEN=true \
    PANEL_PORT=8080 \
    PANEL_DATA_DIR=/data

WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node node_modules ./node_modules
COPY --chown=node:node server ./server
COPY --chown=node:node public ./public

# Stateless by default: nothing is written to /data. The volume only matters with PANEL_STATELESS=false (users, servers, keys, audit log).
# PANEL_ALLOW_OPEN: inside the container the panel listens on all interfaces; docker-compose publishes it on 127.0.0.1 only by default.
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]

USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "require('http').get({host:'127.0.0.1',port:process.env.PANEL_PORT||8080,path:'/api/session',timeout:4000},r=>process.exit(r.statusCode<500?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "server/index.js"]
