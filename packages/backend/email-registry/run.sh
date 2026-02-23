#!/bin/bash

# Clean email-registry data
rm -rf data

# Build aztec-contracts
cd ../../aztec-contracts && pnpm build
cd ../backend/email-registry

# Install dependencies and start
bun install
bun start