# kaiwu praxis-neo Web production image (build on Linux x86_64 such as Hygon/openEuler)

ARG NODE_IMAGE=node:24.21.0-bookworm-slim
ARG KAIWU_UID=1000
ARG KAIWU_GID=1000

FROM ${NODE_IMAGE} AS builder

ARG APT_MIRROR=
ARG NPM_REGISTRY=
ARG PNPM_VERSION=11.28.5

ENV DEBIAN_FRONTEND=noninteractive

RUN set -eu; \
  if [ -n "${APT_MIRROR}" ]; then \
    sed -i "s|http://deb.debian.org|${APT_MIRROR}|g; s|https://deb.debian.org|${APT_MIRROR}|g" /etc/apt/sources.list.d/* 2>/dev/null || true; \
  fi; \
  apt-get update; \
  apt-get install -y --no-install-recommends \
    ca-certificates \
    git \
    procps \
    python3 \
    make \
    g++; \
  rm -rf /var/lib/apt/lists/*

# Never invoke corepack (AGENTS.md redline #11): install exact pnpm globally.
RUN set -eu; \
  if [ -n "${NPM_REGISTRY}" ]; then \
    npm config set registry "${NPM_REGISTRY}"; \
  fi; \
  npm install -g "pnpm@${PNPM_VERSION}"; \
  if [ -n "${NPM_REGISTRY}" ]; then \
    pnpm config set registry "${NPM_REGISTRY}"; \
  fi; \
  pnpm --version

WORKDIR /src

# Copy full workspace manifests & sources (minus .dockerignore artifacts).
COPY .gitignore package.json pnpm-workspace.yaml pnpm-lock.yaml upstream.json AGENTS.md CLAUDE.md ./
COPY patches ./patches
COPY profiles ./profiles
COPY packages ./packages
COPY apps ./apps
COPY scripts ./scripts

# sync-runtime.mjs queries `git ls-files` and pack-enterprise-connection queries `git rev-parse HEAD`.
RUN set -eu; \
  git init -q; \
  git config user.name builder; \
  git config user.email builder@local; \
  git commit --allow-empty -qm builder; \
  pnpm install --frozen-lockfile; \
  pnpm run runtime; \
  pnpm --filter workdsh-plugin-official-writing build

# Stage stripped runtime layout (apps/web + packages/instance + yaml + scripts + workdsh-runtime).
RUN set -eu; \
  test -f /src/apps/desktop/build/workdsh-runtime/profiles/kaiwu/profile-installation.json; \
  mkdir -p /opt/staging/app/node_modules /opt/staging/app/apps /opt/staging/app/packages /opt/staging/app/profiles /opt/staging/app/scripts; \
  cp /src/package.json /src/pnpm-workspace.yaml /src/upstream.json /opt/staging/app/; \
  cp -a /src/profiles/shared /opt/staging/app/profiles/; \
  cp -a /src/apps/web /opt/staging/app/apps/; \
  rm -rf /opt/staging/app/apps/web/node_modules /opt/staging/app/apps/web/tests; \
  cp -a /src/packages/instance /opt/staging/app/packages/; \
  rm -rf /opt/staging/app/packages/instance/node_modules /opt/staging/app/packages/instance/tests; \
  cp /src/scripts/migrate-legacy-web.mjs /src/scripts/migrate-m6-to-m7.mjs /src/scripts/repair-instance-paths.mjs /opt/staging/app/scripts/; \
  cp -a /src/scripts/migration /opt/staging/app/scripts/; \
  mkdir -p /opt/staging/app/packages/asset-core/dist; \
  cp /src/packages/asset-core/package.json /opt/staging/app/packages/asset-core/; \
  cp /src/packages/asset-core/dist/formats.js /opt/staging/app/packages/asset-core/dist/; \
  YAML_DIR="$(node -e "const path=require('node:path');console.log(path.dirname(require.resolve('yaml/package.json',{paths:['/src/packages/instance/node_modules','/src/node_modules']})))")"; \
  cp -rL "$YAML_DIR" /opt/staging/app/node_modules/yaml; \
  ln -s ../packages/instance /opt/staging/app/node_modules/workdsh-instance; \
  mv /src/apps/desktop/build/workdsh-runtime /opt/staging/workdsh-runtime; \
  rm -rf /opt/staging/workdsh-runtime/package-cache/*.tmp \
    /opt/staging/workdsh-runtime/profiles/kaiwu/node_modules/@deepseek-ai/libreoffice-kit \
    /opt/staging/workdsh-runtime/profiles/kaiwu/node_modules/@deepseek-ai/libreoffice-kit-* \
    /opt/staging/workdsh-runtime/profiles/kaiwu/node_modules/.pnpm/@deepseek-ai+libreoffice-kit* 2>/dev/null || true

FROM ${NODE_IMAGE} AS runtime

ARG APT_MIRROR=
ARG KAIWU_UID=1000
ARG KAIWU_GID=1000

ENV DEBIAN_FRONTEND=noninteractive \
  NODE_ENV=production \
  DSH_TELEMETRY_DISABLED=1 \
  HOME=/home/kaiwu-runner \
  WORKDSH_WEB_INSTALLATION=/opt/kaiwu/workdsh-runtime/profiles/kaiwu \
  KAIWU_BIND=127.0.0.1 \
  KAIWU_PORT=39077 \
  KAIWU_INSTANCE=/var/lib/kaiwu-instance

RUN set -eu; \
  if [ -n "${APT_MIRROR}" ]; then \
    sed -i "s|http://deb.debian.org|${APT_MIRROR}|g; s|https://deb.debian.org|${APT_MIRROR}|g" /etc/apt/sources.list.d/* 2>/dev/null || true; \
  fi; \
  apt-get update; \
  apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    fonts-noto-cjk \
    tini; \
  rm -rf /var/lib/apt/lists/*; \
  groupadd --gid "${KAIWU_GID}" kaiwu || true; \
  useradd --uid "${KAIWU_UID}" --gid "${KAIWU_GID}" --home-dir /home/kaiwu-runner --create-home --shell /bin/bash kaiwu || true; \
  mkdir -p /home/kaiwu-runner /var/lib/kaiwu-instance /opt/kaiwu; \
  chown -R "${KAIWU_UID}:${KAIWU_GID}" /home/kaiwu-runner /var/lib/kaiwu-instance

COPY --from=builder /opt/staging/workdsh-runtime /opt/kaiwu/workdsh-runtime
COPY --from=builder /opt/staging/app /opt/kaiwu/app

WORKDIR /opt/kaiwu/app
USER ${KAIWU_UID}:${KAIWU_GID}

EXPOSE 39077

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${KAIWU_PORT}/health" >/dev/null || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "-c", "exec node apps/web/scripts/start.mjs --bind \"${KAIWU_BIND}\" --port \"${KAIWU_PORT}\" --instance \"${KAIWU_INSTANCE}\" ${KAIWU_EXTRA_ARGS:-}"]
