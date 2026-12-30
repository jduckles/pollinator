FROM node:22-bookworm-slim

ARG OPENCODE_VERSION=v2.7.0
ARG TARGETARCH

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates curl tar \
 && rm -rf /var/lib/apt/lists/*

# opencode is the default agent runtime. Pin the version; the worker's driver
# commands reference agents defined in agents/*.md, mounted at runtime.
RUN set -eux; \
    case "${TARGETARCH:-amd64}" in \
      amd64) A=x64 ;; \
      arm64) A=arm64 ;; \
      *) echo "unsupported arch: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/sst/opencode/releases/download/${OPENCODE_VERSION}/opencode-linux-${A}.tar.gz" -o /tmp/opencode.tgz; \
    tar -xzf /tmp/opencode.tgz -C /tmp; \
    install -m 0755 "$(find /tmp -type f -name opencode | head -n1)" /usr/local/bin/opencode; \
    rm -rf /tmp/opencode.tgz /tmp/opencode

COPY receiver.mjs worker.mjs lib.mjs format.mjs entrypoint.sh /app/
RUN chmod +x /app/entrypoint.sh

ENV QUEUE_DIR=/queue \
    LENS_DIR=/lenses \
    REPOS_DIR=/repos

ENTRYPOINT ["/app/entrypoint.sh"]
