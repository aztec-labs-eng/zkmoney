#!/bin/bash

# Clean email-registry data
rm -rf data

# Build sdk
cd ../../sdk && pnpm build
cd ../backend/email-registry

# Install dependencies and start
bun install
bun start