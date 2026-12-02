# syntax=docker/dockerfile:1.7
FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:26-bookworm-slim
# git + ssh for Claude execution runs (clone, worktrees, push); ripgrep for the agent's search tools.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git openssh-client ca-certificates ripgrep tini \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=8080 \
    TASKLANE_DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY instrument.mjs ./
COPY server ./server
COPY mcp ./mcp
RUN mkdir -p /data && chown -R node:node /data
# Claude Code refuses to skip permission prompts as root, and runs should not be root anyway.
USER node
RUN git config --global user.name "Claude (Tasklane)" && git config --global user.email "claude@tasklane.local" \
 && git config --global init.defaultBranch main
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server/index.ts"]
