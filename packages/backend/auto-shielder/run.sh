#!/bin/bash

# Build aztec-contracts
cd ../../aztec-contracts && pnpm build
cd ../backend/auto-shielder

# Install dependencies and start
bun install
bun start