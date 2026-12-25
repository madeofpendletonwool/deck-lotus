# syntax=docker/dockerfile:1

# The simulation runner: Phase's engine and AI (https://github.com/phase-rs/phase, MIT or Apache-2.0)
# behind a small queue. Builds for linux/amd64 and linux/arm64; the compile runs natively on the
# build machine and cross-compiles, so building for the other kind of machine needs no emulation.
#
# Compiling Phase's engine and AI peaks at about 14 GB of memory, even with 4 jobs. Build on a machine
# that has it, never on a small server, and send the image over:
#   docker buildx build --platform linux/amd64 -t deck-lotus-phase-sim:latest --load phase-sim
#   docker save deck-lotus-phase-sim:latest | gzip | ssh SERVER 'gunzip | docker load'
#
# Three pins that go together. To move to another Phase release, take the commit from its tag and
# the card-data.json hash from https://data.phase-rs.dev/desktop/release-server-<tag>.json
ARG PHASE_REF=v0.149.0
ARG PHASE_COMMIT=74f777c6d767cd33ee81cfc7a7eb93c1c04d15cf
ARG CARD_DATA_SHA256=0c1aa202b7a586d2481ffcf5f8a5aa13af05dd2c35509b40f56028e7683702e0

FROM --platform=$BUILDPLATFORM rust:slim-bookworm AS source
ARG PHASE_REF PHASE_COMMIT
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git make libc6-dev \
      gcc-x86-64-linux-gnu libc6-dev-amd64-cross gcc-aarch64-linux-gnu libc6-dev-arm64-cross \
    && rm -rf /var/lib/apt/lists/*
RUN git clone --quiet --depth 1 --branch "$PHASE_REF" https://github.com/phase-rs/phase.git /src \
    && test "$(git -C /src rev-parse HEAD)" = "$PHASE_COMMIT"
WORKDIR /src
RUN rustup show && rustup target add x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu

FROM source AS compile
ARG TARGETARCH
# Fewer jobs keep a small machine usable while it builds: --build-arg CARGO_JOBS=4
ARG CARGO_JOBS=
# Cargo picks up src/bin/*.rs by itself, so Phase's source needs no patch
COPY deck_sim.rs crates/phase-ai/src/bin/deck_sim.rs
# amd64 stops at x86-64-v2 (SSE4.2) by default: virtual machines often have no AVX, and a binary
# that uses it dies there with an illegal instruction. x86-64-v3 needs AVX2.
ARG AMD64_CPU=x86-64-v2
ENV CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=x86_64-linux-gnu-gcc \
    CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUSTFLAGS="-C target-cpu=${AMD64_CPU}" \
    CC_x86_64_unknown_linux_gnu=x86_64-linux-gnu-gcc \
    CFLAGS_x86_64_unknown_linux_gnu="-march=${AMD64_CPU}" \
    CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc \
    CC_aarch64_unknown_linux_gnu=aarch64-linux-gnu-gcc
# server-release unwinds on a panic, which is what lets one crashed game not take the rest with it
RUN --mount=type=cache,target=/usr/local/cargo/registry,id=phase-sim-registry-$TARGETARCH \
    --mount=type=cache,target=/src/target,id=phase-sim-target-$TARGETARCH \
    case "$TARGETARCH" in \
      amd64) target=x86_64-unknown-linux-gnu ;; \
      arm64) target=aarch64-unknown-linux-gnu ;; \
      *) echo "unsupported TARGETARCH=$TARGETARCH" >&2; exit 1 ;; \
    esac; \
    cargo build --locked ${CARGO_JOBS:+-j $CARGO_JOBS} --profile server-release -p phase-ai --bin deck_sim --target "$target" \
    && cp "target/$target/server-release/deck_sim" /deck-sim

FROM source AS data
ARG PHASE_REF PHASE_COMMIT CARD_DATA_SHA256
RUN mkdir -p /opt/phase/feeds && cd /opt/phase \
    && curl -fsSL --retry 3 --compressed -o card-data.json "https://data.phase-rs.dev/card-data-$(printf %.16s "$CARD_DATA_SHA256").json" \
    && echo "$CARD_DATA_SHA256  card-data.json" | sha256sum -c - \
    && cp /src/client/public/feeds/*.json feeds/ \
    && cp /src/LICENSE-MIT /src/LICENSE-APACHE /src/NOTICE . \
    && printf '{"ref":"%s","commit":"%s"}\n' "$PHASE_REF" "$PHASE_COMMIT" > version.json

FROM node:26-bookworm-slim
COPY --from=data /opt/phase /opt/phase
COPY --from=compile /deck-sim /usr/local/bin/deck-sim
WORKDIR /app
COPY package.json server.js queue.js job.js ./
USER node
ENV PHASE_SIM_PORT=4100
EXPOSE 4100
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PHASE_SIM_PORT}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# The heap cap keeps the idle runner small; the simulator is a separate process
CMD ["node", "--max-old-space-size=64", "server.js"]
