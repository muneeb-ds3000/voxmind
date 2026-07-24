# VoxMind frontend — multi-stage build (brief §13.6, Decision 23).
#
# Frontend containerization is trivial and honors the documented toolchain.
# The backend stays host-run for the demo: it needs the host's Ollama server,
# GPU passthrough for Chatterbox on Tier A, and system binaries (Tesseract,
# LibreOffice) that don't belong in this image.
#
# Fonts are self-hosted at BUILD time by next/font/google, so the running
# container makes no outbound font request — the offline posture holds inside
# the container too (§13.2).

# --- deps: install once, cached on package files ---------------------------
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# --- build: compile the standalone server ----------------------------------
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# The API base URL is baked in at build time (NEXT_PUBLIC_*). Override per
# environment via the build arg; it defaults to the documented local backend.
ARG NEXT_PUBLIC_API_BASE_URL=http://localhost:8000
ENV NEXT_PUBLIC_API_BASE_URL=${NEXT_PUBLIC_API_BASE_URL}
RUN npm run build

# --- runner: minimal runtime image -----------------------------------------
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
# Run as a non-root user.
RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

# Standalone output + the static assets it references.
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000
ENV PORT=3000 HOSTNAME=0.0.0.0
CMD ["node", "server.js"]
