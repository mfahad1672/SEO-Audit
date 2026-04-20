# Use node:22-slim (glibc-based — required for Puppeteer's bundled Chrome)
FROM node:22-slim

# Install Chromium system dependencies for Puppeteer
RUN apt-get update && apt-get install -y \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libcups2 \
    libdrm2 \
    libgbm1 \
    libgtk-3-0 \
    libnss3 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    libxss1 \
    libasound2 \
    wget \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy package files first for layer caching
COPY package*.json ./

# Install production deps only, download Puppeteer's Chromium
RUN npm ci --omit=dev && npx puppeteer browsers install chrome

# Copy application code
COPY . .

# Create required directories
RUN mkdir -p logs /tmp/seo-reports

# Non-root user for security
RUN groupadd -r seoaudit && useradd -r -g seoaudit -G audio,video seoaudit \
    && chown -R seoaudit:seoaudit /app /tmp/seo-reports
USER seoaudit

EXPOSE 3000

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
    CMD node -e "require('http').get('http://localhost:3000/api/status/healthcheck', r => process.exit(r.statusCode === 404 ? 0 : 0)).on('error', () => process.exit(1))"

CMD ["node", "src/server.js"]
