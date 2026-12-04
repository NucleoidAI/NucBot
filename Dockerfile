FROM oven/bun:1-debian
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates ripgrep tini \
  && rm -rf /var/lib/apt/lists/* \
  && git config --system safe.directory '*' \
  && useradd --create-home --uid 10001 --shell /usr/sbin/nologin agent
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY tsconfig.json ./
COPY src ./src
COPY engine/config.json ./engine/config.json
COPY engine/agent ./engine/agent
ENV NODE_ENV=production \
    NUCBOT_DATA_DIR=/data \
    NUCBOT_AGENT_UID=10001 \
    NUCBOT_AGENT_GID=10001 \
    NUCBOT_AGENT_HOME=/home/agent
VOLUME ["/data", "/home/agent"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["bun", "src/server/main.ts"]
