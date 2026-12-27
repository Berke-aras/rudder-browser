FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    DUMEN_PORT=4450 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-audit && \
    npx playwright install --with-deps chromium && \
    groupadd --system --gid 1001 dumen && \
    useradd --system --uid 1001 --gid dumen --shell /usr/sbin/nologin --home-dir /app dumen && \
    mkdir -p /app/.runtime /var/dumen && \
    chown -R dumen:dumen /app /var/dumen /ms-playwright && \
    chmod 700 /app/.runtime /var/dumen

COPY . .
RUN chown -R dumen:dumen /app

USER dumen
EXPOSE 4450

CMD ["sh", "-c", "flags='--chrome --passkey --pair --profiles --quarantine --port='\"${DUMEN_PORT:-4450}\"; if [ ! -f .runtime/panel.db ]; then flags=\"--init $flags\"; fi; if [ \"${DUMEN_REMOTE_MCP:-0}\" = \"1\" ]; then flags=\"$flags --remote-mcp\"; fi; exec node local/panel.js $flags"]
