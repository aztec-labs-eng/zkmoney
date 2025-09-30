#!/usr/bin/env sh

set -e

echo "Building BBSwift.xcframework for aarch64-apple-ios and aarch64-apple-darwin"

IPHONEOS_DEPLOYMENT_TARGET=18 cargo build --manifest-path Rust/Cargo.toml --release --target aarch64-apple-ios -v
MACOSX_DEPLOYMENT_TARGET=15 cargo build --manifest-path Rust/Cargo.toml --release --target aarch64-apple-darwin -v
