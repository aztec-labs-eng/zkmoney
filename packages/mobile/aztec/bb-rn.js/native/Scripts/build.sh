#!/usr/bin/env bash

set -e

# Parse build target parameter
BUILD_TARGET="${1:-ios}"  # Default to mac if no parameter provided

# Validate and set target configuration
case "$BUILD_TARGET" in
    "mac")
        RUST_TARGET="aarch64-apple-darwin"
        DEPLOYMENT_TARGET_VAR="MACOSX_DEPLOYMENT_TARGET"
        DEPLOYMENT_TARGET_VALUE="15"
        BUILD_MODE="debug"
        TARGET_NAME="macOS"
        ;;
    "ios_sim")
        RUST_TARGET="aarch64-apple-ios-sim"
        DEPLOYMENT_TARGET_VAR="IPHONEOS_DEPLOYMENT_TARGET"
        DEPLOYMENT_TARGET_VALUE="15.1"
        BUILD_MODE="release"
        TARGET_NAME="iOS Simulator"
        ;;
    "ios")
        RUST_TARGET="aarch64-apple-ios"
        DEPLOYMENT_TARGET_VAR="IPHONEOS_DEPLOYMENT_TARGET"
        DEPLOYMENT_TARGET_VALUE="15.1"
        BUILD_MODE="release"
        TARGET_NAME="iOS Device"
        ;;
    *)
        echo "❌ Error: Invalid build target '$BUILD_TARGET'"
        echo "Usage: $0 [mac|ios_sim|ios]"
        echo ""
        echo "Available targets:"
        echo "  mac      - macOS (aarch64-apple-darwin, debug)"
        echo "  ios_sim  - iOS Simulator (aarch64-apple-ios-sim, release)"
        echo "  ios      - iOS Device (aarch64-apple-ios, release)"
        exit 1
        ;;
esac

# Crate dir feeding the static BBRN.xcframework. Default `Rust` (v4). Override
# with BB_RUST_CRATE_DIR=Rust-v5 to link the v5 barretenberg (20260701) build.
RUST_CRATE_DIR="${BB_RUST_CRATE_DIR:-Rust}"
echo "📂 BBRN crate dir: $RUST_CRATE_DIR"

# Optional: Build optimizations for faster compilation
# These are mobile-specific optimizations - change to 0 to disable

# export BUILD_NODEJS_MODULE=OFF

# # Skip VM2 (Aztec Virtual Machine) - not needed for wallet crypto
# # export DISABLE_AZTEC_VM=1
# export AVM=OFF

# # Skip test suite compilation - reduces compile time significantly
# export BB_DISABLE_TESTING=1

# # VM2 is properly disabled via DISABLE_AZTEC_VM flag above
# export BB_BUILD_TARGET="barretenberg"

# # Around line 58, after BB_BUILD_TARGET
# export BB_DISABLE_WORLD_STATE=1  

# Resolve BARRETENBERG_VERSION: env override > Nargo.toml tag > error
# Reads from alpha_account's Nargo.toml (legacy contracts/account/ was removed in
# the alpha cleanup; pick any alpha-branch contract that pins the aztec tag).
if [ -z "$BARRETENBERG_VERSION" ]; then
  NARGO_TOML="$(cd "$(dirname "$0")/../../../../.." && pwd)/contracts/contracts/alpha/alpha_account/Nargo.toml"
  if [ -f "$NARGO_TOML" ]; then
    BARRETENBERG_VERSION=$(grep 'tag = ' "$NARGO_TOML" | head -1 | sed 's/.*tag = "v\{0,1\}\([^"]*\)".*/\1/')
    # Only stable tags publish the barretenberg release asset; a nightly tag 404s. Its base
    # release carries an identical `barretenberg/` tree, so reduce to that.
    BARRETENBERG_VERSION="${BARRETENBERG_VERSION%%-nightly.*}"
  fi
  if [ -z "$BARRETENBERG_VERSION" ]; then
    echo "❌ Error: BARRETENBERG_VERSION not set and could not be read from Nargo.toml"
    exit 1
  fi
fi
echo "📌 Barretenberg version: $BARRETENBERG_VERSION"

echo ""
echo "----------------------------------------------------------------------------------------"
echo "🚀 Building BBRN (Barretenberg React Native) for $TARGET_NAME with CACHING PRIORITY..."
echo "----------------------------------------------------------------------------------------"
echo ""

# Get system info
CPU_CORES=$(sysctl -n hw.ncpu)
MEMORY_GB=$(( $(sysctl -n hw.memsize) / 1024 / 1024 / 1024 ))

echo "💻 System Info:"
echo "   CPU Cores: $CPU_CORES"
echo "   Memory: ${MEMORY_GB}GB"
echo "   Strategy: Cache > Parallelism"
echo "   Target: $TARGET_NAME ($RUST_TARGET)"
echo "   Build Mode: $BUILD_MODE"

# Use native Xcode clang with sccache for maximum compatibility + caching
# Get the actual paths to Xcode's clang (not Homebrew's)
XCODE_CLANG=$(xcrun --find clang)
XCODE_CLANGXX=$(xcrun --find clang++)

if command -v sccache &> /dev/null; then
    echo "✅ sccache detected - using target-specific cache key"
    export RUSTC_WRAPPER=sccache
    # Use the full path to Xcode's clang with sccache
    export CC="sccache $XCODE_CLANG"
    export CXX="sccache $XCODE_CLANGXX"
    
    # CRITICAL: Key cache by target to prevent simulator/device object mixups
    # sccache doesn't properly key on -mios-simulator-version-min vs -miphoneos-version-min
    # so we manually separate caches per RUST_TARGET
    export SCCACHE_CACHE_KEY_PREFIX="$RUST_TARGET"
    export SCCACHE_CACHE_SIZE="10G"
    export SCCACHE_DIR="$HOME/.cache/sccache"
    
    echo "📊 Current sccache stats:"
    sccache --show-stats
    
    echo "🔧 Using Xcode clang with sccache (key: $RUST_TARGET): $XCODE_CLANG"
else
    echo "❌ sccache not found - install with 'brew install sccache'"
    echo "   Using native Xcode clang without caching"
    export CC="$XCODE_CLANG"
    export CXX="$XCODE_CLANGXX"
    echo "🔧 Using Xcode clang: $XCODE_CLANG"
fi

# AGGRESSIVE parallelism - you have plenty of resources locally.
# Honor an env override so CI on small (3-vCPU) macos-15 runners can dial
# this down without thrashing — see .github/workflows/ci-bb-rn.yml.
CONSERVATIVE_JOBS="${CONSERVATIVE_JOBS:-24}"

echo "🔧 Build Configuration:"
echo "   Compilation Jobs: $CONSERVATIVE_JOBS (VERY aggressive)"
echo "   Caching: ENABLED"
echo "   Strategy: Reliability + Cache Speed"

# Set conservative parallel environment variables
export CARGO_BUILD_JOBS=$CONSERVATIVE_JOBS
export CMAKE_BUILD_PARALLEL_LEVEL=$CONSERVATIVE_JOBS
export MAKEFLAGS="-j$CONSERVATIVE_JOBS"

# Use Make instead of Ninja for better compatibility
export CMAKE_GENERATOR="Unix Makefiles"

# EXPLICITLY unset any problematic environment variables
unset LDFLAGS
unset CFLAGS  
unset CXXFLAGS

echo "🧹 Using conservative settings to avoid linker issues"

# Set explicit deployment target flags for C/C++/LD per platform
case "$BUILD_TARGET" in
  "ios_sim")
    export CFLAGS="-mios-simulator-version-min=$DEPLOYMENT_TARGET_VALUE"
    export CXXFLAGS="-mios-simulator-version-min=$DEPLOYMENT_TARGET_VALUE"
    export LDFLAGS="-mios-simulator-version-min=$DEPLOYMENT_TARGET_VALUE"
    ;;
  "ios")
    export CFLAGS="-miphoneos-version-min=$DEPLOYMENT_TARGET_VALUE"
    export CXXFLAGS="-miphoneos-version-min=$DEPLOYMENT_TARGET_VALUE"
    export LDFLAGS="-miphoneos-version-min=$DEPLOYMENT_TARGET_VALUE"
    ;;
  "mac")
    export CFLAGS="-mmacosx-version-min=$DEPLOYMENT_TARGET_VALUE"
    export CXXFLAGS="-mmacosx-version-min=$DEPLOYMENT_TARGET_VALUE"
    export LDFLAGS="-mmacosx-version-min=$DEPLOYMENT_TARGET_VALUE"
    ;;
esac

# Clean everything to start fresh
rm -f lib/libbbrn.a

echo "🔨 Starting CACHE-OPTIMIZED build..."
echo "   Using $CONSERVATIVE_JOBS parallel jobs (aggressive)"
echo "   Using Make (not Ninja)"
echo "   Target: $RUST_TARGET ($BUILD_MODE)"

# Build with timing
start_time=$(date +%s)

# Set deployment target and build
if [ "$BUILD_MODE" = "release" ]; then
    eval "BB_BUILD_TARGET=barretenberg BARRETENBERG_VERSION=$BARRETENBERG_VERSION $DEPLOYMENT_TARGET_VAR=$DEPLOYMENT_TARGET_VALUE rustup run 1.89.0 cargo build \
        --manifest-path $RUST_CRATE_DIR/Cargo.toml \
        --target $RUST_TARGET \
        --release \
        --jobs $CONSERVATIVE_JOBS"
else
    eval "BB_BUILD_TARGET=barretenberg BARRETENBERG_VERSION=$BARRETENBERG_VERSION $DEPLOYMENT_TARGET_VAR=$DEPLOYMENT_TARGET_VALUE rustup run 1.89.0 cargo build \
        --manifest-path $RUST_CRATE_DIR/Cargo.toml \
        --target $RUST_TARGET \
        --jobs $CONSERVATIVE_JOBS"
fi

end_time=$(date +%s)
build_duration=$((end_time - start_time))

# Verify the library was built
TARGET_LIB_PATH="$RUST_CRATE_DIR/target/$RUST_TARGET/$BUILD_MODE/libbbrn.a"

if [ ! -f "$TARGET_LIB_PATH" ]; then
    echo "❌ Error: Library not found at $TARGET_LIB_PATH"
    exit 1
fi

echo "✅ Rust build completed in ${build_duration}s!"
echo "📦 Built library at: $TARGET_LIB_PATH"

# Show sccache stats after build
if command -v sccache &> /dev/null; then
    echo "📊 sccache stats after build:"
    sccache --show-stats
    echo ""
    echo "💡 NEXT BUILD WILL BE MUCH FASTER thanks to sccache!"
fi

# Framework creation logic
XCFWNAME="BBRN"
FWNAME="BBRNLib"

function copy_framework_files() {
    local target=$1
    rm -rf ".artifacts/Frameworks/$target"

    local FRAMEWORK_PATH=".artifacts/Frameworks/$target/BBRNLib.framework"
    mkdir -p "$FRAMEWORK_PATH/Headers"
    
    # Copy C ABI header for JSI
    if [ -f "$RUST_CRATE_DIR/include/bbrn.h" ]; then
        cp $RUST_CRATE_DIR/include/bbrn.h $FRAMEWORK_PATH/Headers/
        echo "   ✅ Copied bbrn.h (C ABI for JSI)"
    fi
    
    # Copy static library from the appropriate build mode
    local lib_path="$RUST_CRATE_DIR/target/$target/$BUILD_MODE/libbbrn.a"
    if [ "$target" = "macos-arm64" ]; then
        lib_path="$RUST_CRATE_DIR/target/macos-arm64/$BUILD_MODE/libbbrn.a"
    fi
    cp "$lib_path" $FRAMEWORK_PATH/BBRNLib
}

function create_framework() {
    for fw in "$@"; do
        copy_framework_files "${fw}"
    done

    # For static libraries, we manually create the XCFramework structure
    # xcodebuild doesn't handle ar archives well
    rm -rf "Frameworks/$XCFWNAME.xcframework"
    mkdir -p "Frameworks/$XCFWNAME.xcframework"
    
    # Create Info.plist for XCFramework
    {
        echo "<?xml version=\"1.0\" encoding=\"UTF-8\"?>"
        echo "<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">"
        echo "<plist version=\"1.0\">"
        echo "<dict>"
        echo "    <key>AvailableLibraries</key>"
        echo "    <array>"
        for fw in "$@"; do
            local arch="arm64"
            local platform=""
            case "$fw" in
                "macos-arm64")
                    platform="macos"
                    ;;
                "aarch64-apple-ios")
                    platform="ios"
                    ;;
                "aarch64-apple-ios-sim")
                    platform="ios-simulator"
                    ;;
            esac
            echo "        <dict>"
            echo "            <key>HeadersPath</key>"
            echo "            <string>Headers</string>"
            echo "            <key>LibraryIdentifier</key>"
            echo "            <string>$platform-$arch</string>"
            echo "            <key>LibraryPath</key>"
            echo "            <string>lib$FWNAME.a</string>"
            echo "            <key>SupportedArchitectures</key>"
            echo "            <array>"
            echo "                <string>$arch</string>"
            echo "            </array>"
            echo "            <key>SupportedPlatform</key>"
            echo "            <string>$platform</string>"
            echo "        </dict>"
        done
        echo "    </array>"
        echo "    <key>CFBundlePackageType</key>"
        echo "    <string>XFWK</string>"
        echo "    <key>XCFrameworkFormatVersion</key>"
        echo "    <string>1.0</string>"
        echo "</dict>"
        echo "</plist>"
    } > "Frameworks/$XCFWNAME.xcframework/Info.plist"
    
    # Copy library slices
    for fw in "$@"; do
        local arch="arm64"
        local platform=""
        case "$fw" in
            "macos-arm64")
                platform="macos"
                ;;
            "aarch64-apple-ios")
                platform="ios"
                ;;
            "aarch64-apple-ios-sim")
                platform="ios-simulator"
                ;;
        esac
        
        local slice_dir="Frameworks/$XCFWNAME.xcframework/$platform-$arch"
        mkdir -p "$slice_dir/Headers"
        
        # Copy library
        cp ".artifacts/Frameworks/$fw/$FWNAME.framework/$FWNAME" "$slice_dir/lib$FWNAME.a"
        
        # Copy headers
        cp -r ".artifacts/Frameworks/$fw/$FWNAME.framework/Headers/"* "$slice_dir/Headers/"
    done

    # Set the SIGNING_IDENTITY environment variable to enable signing of the framework
    # It's the name of the certificate you want to use to sign the framework
    # e.g. "Apple Distribution: Company Name (ID)"
    if [ -n "$SIGNING_IDENTITY" ]; then
        codesign --timestamp -s "$SIGNING_IDENTITY" "Frameworks/$XCFWNAME.xcframework"
    fi
}

# Only create framework for release builds
if [ "$BUILD_MODE" = "release" ]; then
    echo ""
    echo "📦 Creating XCFramework..."
    
    # Strip debug symbols to reduce module size (only if files exist)
    echo "Stripping debug symbols..."
    [ -f "$RUST_CRATE_DIR/target/aarch64-apple-darwin/release/libbbrn.a" ] && strip -x $RUST_CRATE_DIR/target/aarch64-apple-darwin/release/libbbrn.a
    [ -f "$RUST_CRATE_DIR/target/aarch64-apple-ios/release/libbbrn.a" ] && strip -x $RUST_CRATE_DIR/target/aarch64-apple-ios/release/libbbrn.a
    [ -f "$RUST_CRATE_DIR/target/aarch64-apple-ios-sim/release/libbbrn.a" ] && strip -x $RUST_CRATE_DIR/target/aarch64-apple-ios-sim/release/libbbrn.a

    # Determine which frameworks to build based on available targets
    frameworks=()

    # macOS arm64 (universal)
    if [ -f "$RUST_CRATE_DIR/target/aarch64-apple-darwin/release/libbbrn.a" ]; then
        echo "✅ Found macOS target, creating universal arm64 module..."
        mkdir -p $RUST_CRATE_DIR/target/macos-arm64/release
        lipo -create -output $RUST_CRATE_DIR/target/macos-arm64/release/libbbrn.a \
            $RUST_CRATE_DIR/target/aarch64-apple-darwin/release/libbbrn.a
        frameworks+=("macos-arm64")
    else
        echo "⚠️  macOS target not found, skipping..."
    fi

    # iOS device
    if [ -f "$RUST_CRATE_DIR/target/aarch64-apple-ios/release/libbbrn.a" ]; then
        echo "✅ Found iOS device target"
        frameworks+=("aarch64-apple-ios")
    else
        echo "⚠️  iOS device target not found, skipping..."
    fi

    # iOS simulator
    if [ -f "$RUST_CRATE_DIR/target/aarch64-apple-ios-sim/release/libbbrn.a" ]; then
        echo "✅ Found iOS simulator target"
        frameworks+=("aarch64-apple-ios-sim")
    else
        echo "⚠️  iOS simulator target not found, skipping..."
    fi

    # Check if we have at least one framework
    if [ ${#frameworks[@]} -eq 0 ]; then
        echo "❌ Error: No built targets found for framework creation!"
        exit 1
    fi

    echo "Building XCFramework with targets: ${frameworks[@]}"
    create_framework "${frameworks[@]}"

    echo "Zipping framework"
    pushd "Frameworks"
    zip -X -9 -r "$XCFWNAME.xcframework.zip" "$XCFWNAME.xcframework"
    popd
    echo "✅ Created zipped framework at Frameworks/$XCFWNAME.xcframework.zip (BBRN)"
fi

echo ""
echo "🎉 BUILD COMPLETE!"
echo "📦 Target: $TARGET_NAME ($RUST_TARGET)"
echo "🔧 Build Mode: $BUILD_MODE"
echo "⏱️  Timing:"
echo "   Rust build: ${build_duration}s"
echo ""
echo "🚀 Performance Notes:"
echo "   - First build: Slower (building cache)"
echo "   - Next builds: 5-10x FASTER (cache hits)"
echo "   - Conservative parallelism avoids linker issues"
echo ""
echo "💡 Usage examples:"
echo "   ./Scripts/build-dev-cache.sh mac      # Build for macOS (debug)"
echo "   ./Scripts/build-dev-cache.sh ios_sim  # Build for iOS Simulator (release)"
echo "   ./Scripts/build-dev-cache.sh ios      # Build for iOS Device (release)" 