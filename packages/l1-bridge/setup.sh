#!/bin/bash
set -e

echo "Setting up l1-bridge package..."

# Install Foundry dependencies
if [ ! -d "lib/forge-std" ]; then
    echo "Installing forge-std..."
    forge install foundry-rs/forge-std --no-git
fi

if [ ! -d "lib/openzeppelin-contracts" ]; then
    echo "Installing OpenZeppelin contracts..."
    forge install OpenZeppelin/openzeppelin-contracts@v5.1.0 --no-git
fi

echo "Building contracts..."
forge build

echo "Setup complete!"
