# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
RUN apt-get update && apt-get install -y --no-install-recommends build-essential python3 musl-tools git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --exclude=deploy --exclude=Dockerfile --exclude=compose.yaml . .
RUN npm install --global "$(node -p "require('./package.json').packageManager")"
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
ARG SOURCE_COMMIT=0000000
ARG BUILD_CONCURRENCY=1
RUN DSH_CLIENT_COMMIT_HASH=${SOURCE_COMMIT} DSH_GATE_CONCURRENCY=${BUILD_CONCURRENCY} pnpm run build
RUN pnpm exec tsx native/system/scripts/build.ts
RUN --mount=type=cache,target=/root/.local/share/pnpm/store DSH_HOME=/opt/dsh-template node vendor/external/install-web.mjs

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl xz-utils tini python3 git bash \
    libx11-6 libxi6 libxxf86vm1 libxfixes3 libxrender1 libgl1 libegl1 \
    libxkbcommon0 libsm6 libice6 libdbus-1-3 libglib2.0-0 libgomp1 \
    libfontconfig1 libfreetype6 libxcb1 xvfb xauth libxcb-util1 \
    && rm -rf /var/lib/apt/lists/*
ARG BLENDER_VERSION=4.2.3
RUN test "$(dpkg --print-architecture)" = amd64 \
    && curl --fail --location --retry 3 "https://download.blender.org/release/Blender4.2/blender-${BLENDER_VERSION}-linux-x64.tar.xz" -o /tmp/blender.tar.xz \
    && curl --fail --location --retry 3 "https://download.blender.org/release/Blender4.2/blender-${BLENDER_VERSION}.sha256" -o /tmp/blender.sha256 \
    && cd /tmp \
    && awk -v file="blender-${BLENDER_VERSION}-linux-x64.tar.xz" '$2 == file {print $1 "  blender.tar.xz"}' blender.sha256 > selected.sha256 \
    && test -s selected.sha256 && sha256sum -c selected.sha256 \
    && mkdir /opt/blender && tar -xJf blender.tar.xz --strip-components=1 -C /opt/blender \
    && rm blender.tar.xz blender.sha256 selected.sha256
COPY --from=build /app /app
COPY --from=build /opt/dsh-template /opt/dsh-template
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=3 update && apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
    bubblewrap procps ripgrep file unzip zip tmux fonts-noto-cjk fonts-dejavu-core \
    tesseract-ocr tesseract-ocr-eng tesseract-ocr-chi-sim freecad-python3 python3-pil \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global "$(node -p "require('./package.json').packageManager")" \
    && chmod -R a+rX /opt/dsh-template \
    && mkdir -p /data/architecture /home/node/.dsh \
    && chown -R node:node /data/architecture /home/node
ARG MONID_VERSION=0.1.9
RUN npm install --global "@monid-ai/cli@${MONID_VERSION}"
COPY --exclude=oda deploy/docker/ /app/deploy/docker/
ENV DSH_HOME=/home/node/.dsh \
    DSH_ARCH_WORKSPACE=/data/architecture \
    DSH_BLENDER_EXE=/opt/blender/blender \
    FREECAD_BIN=/usr/bin/freecadcmd \
    QT_QPA_PLATFORM=offscreen \
    DSH_WEB_PORT=3080
EXPOSE 3080
USER node
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "node", "/app/deploy/docker/entrypoint.mjs"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
    CMD ["node", "/app/deploy/docker/healthcheck.mjs"]

# Supply an independently obtained ODA Linux x64 DEB and its SHA-256.
FROM runtime AS with-oda
USER root
ARG ODA_DEB_SHA256
COPY deploy/docker/oda/ /tmp/oda/
RUN test -n "${ODA_DEB_SHA256}" \
    && echo "${ODA_DEB_SHA256}  /tmp/oda/ODAFileConverter.deb" | sha256sum -c - \
    && apt-get update && apt-get install -y --no-install-recommends /tmp/oda/ODAFileConverter.deb \
    && rm -rf /var/lib/apt/lists/* /tmp/oda
USER node

FROM runtime AS default
