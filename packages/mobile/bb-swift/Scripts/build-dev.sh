#!/usr/bin/env sh

set -e

echo "Building dev version of BBSwift for aarch64-apple-darwin"

# Get CPU core count for parallel builds
CPU_CORES=$(sysctl -n hw.ncpu)
echo "Using $CPU_CORES CPU cores for parallel compilation"

# Clean the current library
rm -f lib/libbbswift.a

# Set parallel build environment variables
export CARGO_BUILD_JOBS=$CPU_CORES
export CMAKE_BUILD_PARALLEL_LEVEL=$CPU_CORES
export MAKEFLAGS="-j$CPU_CORES"

# Use debug build for faster compilation during development
# Change to --release only when you need optimized builds for testing
echo "Building in DEBUG mode for faster compilation..."
MACOSX_DEPLOYMENT_TARGET=15 cargo build --manifest-path Rust/Cargo.toml --target aarch64-apple-darwin

# Copy the new library (debug version)
cp Rust/target/aarch64-apple-darwin/debug/libbbswift.a lib/

echo "Build completed successfully!"

# Move generated Swift files to avoid duplicate symbols
echo "🔄 Organizing Swift bridge files..."
if [ -f "Swift/Sources/BBSwift/bbswift/bbswift.swift" ]; then
    mv Swift/Sources/BBSwift/bbswift/bbswift.swift Swift/Sources/BBSwift/GeneratedBridge.swift
    echo "   ✅ Moved bbswift.swift -> GeneratedBridge.swift"
fi
if [ -d "Swift/Sources/BBSwift/bbswift" ]; then
    rm -rf Swift/Sources/BBSwift/bbswift
    echo "   ✅ Removed bbswift/ subdirectory"
fi

# Now test Swift build
echo "Testing Swift build..."
BBSWIFT_USE_LOCAL_BUILD=1 swift build