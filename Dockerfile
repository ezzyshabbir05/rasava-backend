# Multi-stage build for Rasava Rust Backend API ONLY
FROM rust:slim-bookworm AS builder

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config ca-certificates && rm -rf /var/lib/apt/lists/*

COPY Cargo.toml Cargo.lock* ./
COPY migrations ./migrations
COPY src ./src

RUN cargo build --release --locked || cargo build --release

# Minimal runtime image
FROM debian:bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl tzdata && rm -rf /var/lib/apt/lists/* \
    && useradd -r -s /usr/sbin/nologin rasava

WORKDIR /app
COPY --from=builder /app/target/release/rasava-api /usr/local/bin/rasava-api

USER rasava
EXPOSE 8080

ENTRYPOINT ["/usr/local/bin/rasava-api"]
