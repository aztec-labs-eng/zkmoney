#!/bin/bash

# Build sdk
cd ../../sdk && pnpm build
cd ../backend/auto-shielder

# Install dependencies and start
bun install
bun start