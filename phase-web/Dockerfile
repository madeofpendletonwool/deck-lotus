# syntax=docker/dockerfile:1
#
# Phase's web client with the patches in patches/: a deck opens from a link, and finished games are
# reported back to the site the deck came from. Everything else is Phase as published.
#
#   ./phase-web/build.sh            see that script
#
# The pieces below belong together: the source is the commit the published image was built from, so
# the engine inside it, the card pool and phase-server's protocol all match. To move to a newer
# Phase, change all five ARGs (build.sh --help says where each comes from) and rebuild; git stops the
# build if a patch no longer applies.
ARG PHASE_WEB_IMAGE=ghcr.io/phase-rs/phase-web@sha256:9b323967c832f10d53791f4f6dcc33c7b1ca113ee799423f629601adb8ccd457
ARG PHASE_REPO=https://github.com/phase-rs/phase.git
# v0.152.0
ARG PHASE_COMMIT=229df7d6247f387b645da95862ecddd4572f6f89
ARG ENGINE_SHA256=0bad56a3eb8a0876047a532467fc8357e24baee5226cc2ff8eeab9e2cc3e1a4e
ARG CARD_DATA_FILE=card-data-18cd98e658b6572c.json

FROM --platform=$BUILDPLATFORM ${PHASE_WEB_IMAGE} AS published

FROM --platform=$BUILDPLATFORM node:22-bookworm AS build
ARG PHASE_REPO PHASE_COMMIT ENGINE_SHA256 CARD_DATA_FILE
ENV CI=true
RUN corepack enable
WORKDIR /phase
RUN git init -q . && git fetch -q --depth 1 "$PHASE_REPO" "$PHASE_COMMIT" && git checkout -q FETCH_HEAD
COPY phase-web/patches /patches
# Applied without committing: the build stamps the commit it is on, which players compare to check
# they run the same version
RUN git apply --verbose /patches/*.patch
COPY --from=published /usr/share/nginx/html/assets /published
COPY phase-web/reuse-published-wasm.mjs /
RUN mkdir -p client/src/wasm && node /reuse-published-wasm.mjs /published client/src/wasm "$ENGINE_SHA256"
RUN cd client && pnpm install --frozen-lockfile
# As scripts/build-selfhost-web.sh does: card data comes from Phase's own servers and stays out of
# the image, the engine is bundled. Types are checked when a patch is made, not here.
RUN cd client \
  && export DATA_BASE_URL=https://data.phase-rs.dev \
  && export AUDIO_BASE_URL="$DATA_BASE_URL/audio" CARD_DATA_URL="$DATA_BASE_URL/$CARD_DATA_FILE" RELEASE_BUILD=true \
  && pnpm run protocol:generate && pnpm run protocol:check && NODE_OPTIONS=--max-old-space-size=6144 pnpm exec vite build \
  && node -e 'for (const f of [...require("../data-files.json"), "card-data.json"]) for (const e of ["", ".br"]) fs.rmSync(`dist/${f}${e}`, { force: true })'

# From here on nothing runs, so the image builds for any architecture without emulation
FROM nginxinc/nginx-unprivileged:1.27-alpine@sha256:65e3e85dbaed8ba248841d9d58a899b6197106c23cb0ff1a132b7bfe0547e4c0
COPY --from=build --chmod=0644 /phase/client/deploy/phase-web/nginx.conf /etc/nginx/nginx.conf
COPY --from=build --chmod=0755 /phase/client/deploy/phase-web/40-phase-web-config.sh /docker-entrypoint.d/
COPY --from=build /phase/client/dist/ /usr/share/nginx/html/
