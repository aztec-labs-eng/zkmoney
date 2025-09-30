#!/usr/bin/env sh

set -e

echo "Building BBSwift.xcframework for aarch64-apple-ios and aarch64-apple-darwin"

IPHONEOS_DEPLOYMENT_TARGET=18 cargo build --manifest-path Rust/Cargo.toml --release --target aarch64-apple-ios -v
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
