# The container a ci3 run of this repository executes in: `./bootstrap.sh ci` runs inside it on a
# developer machine or on the ci3 EC2 build instance. Versions match the GitHub Actions jobs.
FROM node:24.22.1-trixie-slim

ARG PNPM_VERSION=9.14.4
ARG AZTEC_VERSION=6.0.0
ARG FOUNDRY_TAG=nightly-99634144b6c9371982dcfc551a7975c5dbf9fad8
ARG YQ_VERSION=v4.44.3

RUN apt-get update && apt-get install -y --no-install-recommends \
      awscli bash build-essential ca-certificates curl docker-cli docker-compose docker.io git jq lsof \
      netcat-openbsd parallel \
      procps python3 rsync sudo util-linux xxd zstd \
  && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL "https://github.com/mikefarah/yq/releases/download/${YQ_VERSION}/yq_linux_amd64" \
      -o /usr/local/bin/yq && chmod +x /usr/local/bin/yq

RUN mkdir -p /opt/foundry/bin && curl -fsSL --retry 5 \
      "https://github.com/foundry-rs/foundry/releases/download/${FOUNDRY_TAG}/foundry_nightly_linux_amd64.tar.gz" \
    | tar -xz -C /opt/foundry/bin

RUN corepack enable

# The node image's uid 1000 user owns the toolchain, so a container run as the host uid shares it.
USER node
ENV HOME=/home/node
ENV PATH=/opt/foundry/bin:/home/node/.aztec/bin:/home/node/.aztec/current/bin:/home/node/.aztec/current/node_modules/.bin:/home/node/.aztec/current/internal-bin:$PATH
RUN VERSION="${AZTEC_VERSION}" NON_INTERACTIVE=1 bash -c "bash <(curl -fsSL https://install.aztec.network/${AZTEC_VERSION})" \
  && test -x /home/node/.aztec/current/bin/aztec
RUN corepack prepare "pnpm@${PNPM_VERSION}" --activate \
  && git config --global --add safe.directory '*' && git config --global init.defaultBranch main \
  && mkdir -p /home/node/.parallel && touch /home/node/.parallel/will-cite
