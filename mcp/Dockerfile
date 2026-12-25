# Deck Lotus MCP server: runs beside the API container (see docker-compose.yml)
FROM node:26-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src

ENV NODE_ENV=production
ENV MCP_PORT=3001
ENV DECK_LOTUS_API_URL=http://deck-lotus:3000
ENV MCP_SECRET_FILE=/data/mcp-internal.secret

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "require('http').get('http://localhost:3001/health', (r) => {process.exit(r.statusCode === 200 ? 0 : 1)})"

CMD ["node", "src/server.js"]
