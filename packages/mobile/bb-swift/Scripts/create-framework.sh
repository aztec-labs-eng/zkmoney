#!/usr/bin/env sh

set -e

XCFWNAME="BBSwift"
FWNAME="BBSwiftLib"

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

function copy_framework_files() {
    rm -rf ".artifacts/Frameworks/$1"

    local FRAMEWORK_PATH=".artifacts/Frameworks/$1/BBSwiftLib.framework"
    mkdir -p "$FRAMEWORK_PATH/Headers"
    
    # Copy swift-bridge headers
    cp .artifacts/swift-bridge/SwiftBridge/SwiftBridge.h .artifacts/swift-bridge/SwiftBridgeCore.h $FRAMEWORK_PATH/Headers
    
    # Copy C ABI header for JSI
    if [ -f "Rust/include/bbswift.h" ]; then
        cp Rust/include/bbswift.h $FRAMEWORK_PATH/Headers/
        echo "   ✅ Copied bbswift.h (C ABI for JSI)"
    fi
    
    # Copy static library
    cp Rust/target/$1/release/libbbswift.a $FRAMEWORK_PATH/BBSwiftLib
}

# Strip debug symbols to reduce module size (only if files exist)
echo "Stripping debug symbols..."
[ -f "Rust/target/aarch64-apple-darwin/release/libbbswift.a" ] && strip -x Rust/target/aarch64-apple-darwin/release/libbbswift.a
[ -f "Rust/target/aarch64-apple-ios/release/libbbswift.a" ] && strip -x Rust/target/aarch64-apple-ios/release/libbbswift.a
[ -f "Rust/target/aarch64-apple-ios-sim/release/libbbswift.a" ] && strip -x Rust/target/aarch64-apple-ios-sim/release/libbbswift.a

# Determine which frameworks to build based on available targets
frameworks=()

# macOS arm64 (universal)
if [ -f "Rust/target/aarch64-apple-darwin/release/libbbswift.a" ]; then
    echo "✅ Found macOS target, creating universal arm64 module..."
    mkdir -p Rust/target/macos-arm64/release
    lipo -create -output Rust/target/macos-arm64/release/libbbswift.a \
        Rust/target/aarch64-apple-darwin/release/libbbswift.a
    frameworks+=("macos-arm64")
else
    echo "⚠️  macOS target not found, skipping..."
fi

# iOS device
if [ -f "Rust/target/aarch64-apple-ios/release/libbbswift.a" ]; then
    echo "✅ Found iOS device target"
    frameworks+=("aarch64-apple-ios")
else
    echo "⚠️  iOS device target not found, skipping..."
fi

# iOS simulator
if [ -f "Rust/target/aarch64-apple-ios-sim/release/libbbswift.a" ]; then
    echo "✅ Found iOS simulator target"
    frameworks+=("aarch64-apple-ios-sim")
else
    echo "⚠️  iOS simulator target not found, skipping..."
fi

# Check if we have at least one framework
if [ ${#frameworks[@]} -eq 0 ]; then
    echo "❌ Error: No built targets found!"
    echo "Please run ./Scripts/build.sh first to build the Rust library"
    exit 1
fi

echo "Building XCFramework with targets: ${frameworks[@]}"
create_framework "${frameworks[@]}"

echo "Zipping framework"
pushd "Frameworks"
zip -X -9 -r "$XCFWNAME.xcframework.zip" "$XCFWNAME.xcframework"
popd
echo "Created zipped framework at Frameworks/$XCFWNAME.xcframework.zip"
