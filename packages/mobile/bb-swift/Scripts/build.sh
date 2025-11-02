#!/usr/bin/env sh

set -e

echo "Building BBSwift for iOS (device + simulator) and macOS"

# Build for iOS device
echo "📱 Building for iOS device (aarch64-apple-ios)..."
IPHONEOS_DEPLOYMENT_TARGET=18 cargo build --manifest-path Rust/Cargo.toml --release --target aarch64-apple-ios -v

# Build for iOS simulator
echo "📱 Building for iOS simulator (aarch64-apple-ios-sim)..."
IPHONEOS_DEPLOYMENT_TARGET=18 cargo build --manifest-path Rust/Cargo.toml --release --target aarch64-apple-ios-sim -v

# Build for macOS
echo "💻 Building for macOS (aarch64-apple-darwin)..."
MACOSX_DEPLOYMENT_TARGET=15 cargo build --manifest-path Rust/Cargo.toml --release --target aarch64-apple-darwin -v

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
