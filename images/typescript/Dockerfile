FROM node:22-bookworm-slim
RUN (groupadd -g 10001 sandbox 2>/dev/null || true) && (useradd -m -u 10001 -g 10001 sandbox 2>/dev/null || true) \
    && mkdir -p /workspace && chown -R 10001:10001 /workspace
RUN apt-get update && apt-get install -y --no-install-recommends findutils && rm -rf /var/lib/apt/lists/*
RUN npm install --global typescript@5.7
WORKDIR /workspace
USER 10001:10001
ENV HOME=/tmp
