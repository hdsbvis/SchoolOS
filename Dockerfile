# SchoolOS server: runs SchoolOS without a computer. See docs/CLOUD.md.
FROM node:24-bookworm-slim

# Chromium signs in to MySchool and prints study guides; fonts so pages render properly
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-dejavu-core fonts-liberation fonts-noto-color-emoji ca-certificates tzdata \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.cjs sync.cjs extras.cjs cloud.cjs reports.cjs pdftext.cjs edge-auth.cjs absences.cjs LICENSE ./
COPY app ./app

ENV SCHOOLOS_CLOUD=1 \
    SCHOOLOS_DATA=/data \
    SCHOOLOS_BROWSER=/usr/bin/chromium \
    TZ=Europe/Luxembourg \
    PORT=8080 \
    NODE_ENV=production
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
CMD ["node", "server.cjs"]
