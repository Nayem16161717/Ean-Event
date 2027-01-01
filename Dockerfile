# Production Dockerfile for EAN Event (Node 22+ required for built-in node:sqlite)
FROM node:22-slim AS builder

WORKDIR /app

COPY package.json ./
RUN npm install --legacy-peer-deps --no-audit --no-fund

COPY . .
RUN npm run build

FROM node:22-slim AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV ERP_DATA_DIR=/app/data

COPY package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server
COPY --from=builder /app/public ./public
COPY --from=builder /app/src ./src
COPY --from=builder /app/server ./server
COPY --from=builder /app/electron ./electron
COPY --from=builder /app/docs ./docs
COPY --from=builder /app/supabase ./supabase
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/.github ./.github
COPY --from=builder /app/Build-Windows-EXE-Installer.bat /app/Install-Mizan-ERP-Shortcut.bat /app/README-START-HERE.txt /app/electron-builder.yml /app/index.html /app/metadata.json /app/server.ts /app/tsconfig.json /app/vite.config.ts /app/.env.example ./

RUN mkdir -p /app/data/backups /app/data/uploads

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist-server/server.mjs"]
