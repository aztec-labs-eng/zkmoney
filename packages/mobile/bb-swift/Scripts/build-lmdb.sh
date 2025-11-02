#!/usr/bin/env bash

set -e

echo "🔨 Building LMDB for iOS..."

# Clone LMDB if not exists
if [ ! -d "Rust/target/lmdb-src" ]; then
    echo "📥 Cloning LMDB..."
    git clone https://github.com/LMDB/lmdb.git Rust/target/lmdb-src
    cd Rust/target/lmdb-src
    git checkout ddd0a773e2f44d38e4e31ec9ed81af81f4e4ccbb
    cd ../../..
fi

# Build for iOS Simulator (arm64)
echo "🏗️  Building LMDB for iOS Simulator (arm64)..."
cd Rust/target/lmdb-src/libraries/liblmdb

# Clean previous builds
make clean || true

# Build for iOS Simulator
xcrun --sdk iphonesimulator make \
    CC="$(xcrun --sdk iphonesimulator --find clang)" \
    CFLAGS="-arch arm64 -isysroot $(xcrun --sdk iphonesimulator --show-sdk-path) -mios-simulator-version-min=15.1 -O2 -fPIC" \
    liblmdb.a

# Copy to target directory
mkdir -p ../../../../aarch64-apple-ios-sim/release
cp liblmdb.a ../../../../aarch64-apple-ios-sim/release/

echo "✅ LMDB built successfully for iOS Simulator"
echo "   Output: Rust/target/aarch64-apple-ios-sim/release/liblmdb.a"

