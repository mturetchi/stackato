FROM node:26-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY apps/knowledge-server apps/knowledge-server
COPY packages/memory packages/memory
COPY packages/engram-client packages/engram-client
COPY integrations/engram integrations/engram
COPY scripts/core.mjs scripts/memory.mjs scripts/project-store.mjs scripts/
COPY bmad/hosts.json bmad/hosts.json
USER node
CMD ["node","apps/knowledge-server/index.mjs"]
