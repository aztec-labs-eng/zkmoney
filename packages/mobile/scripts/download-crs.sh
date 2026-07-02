#!/bin/bash

# Get the directory of the script
DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"

# Detect if Rust is installed
if ! command -v cargo &> /dev/null
then
    echo "❌ Rust is not installed. Please install Rust to use this script."
    read -p "Do you want to install Rust now? (y/n) " -n 1 -r
    echo
    if [[ $REPLY =~ ^[Yy]$ ]]
    then
        echo "📥 Installing Rust..."
        curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
        source $HOME/.cargo/env
    else
        exit 1
    fi
fi

echo "🚀 Running CRS downloader..."
# Run from the scripts directory so relative paths work correctly
cd $DIR
cargo run --manifest-path ./srs_downloader/Cargo.toml

# Also stage the CRS files as Android APK assets (loaded via
# copyFileAssets in bb-rn.js's cached_net_crs.ts)
ANDROID_ASSETS="$DIR/../wallet-mobile/android/app/src/main/assets"
if [ -d "$(dirname "$ANDROID_ASSETS")" ]; then
    mkdir -p "$ANDROID_ASSETS"
    cp "$DIR/../wallet-mobile/ios/bn254.local" "$ANDROID_ASSETS/" 2>/dev/null || true
    cp "$DIR/../wallet-mobile/ios/grumpkin.local" "$ANDROID_ASSETS/" 2>/dev/null || true
    echo "🤖 Copied CRS files to Android assets: $ANDROID_ASSETS"
fi

echo ""
echo "✅ CRS download complete!"
echo ""
echo "📝 Don't forget to add the .local files to your Xcode project:"
echo "   - Right-click wallet-mobile in Xcode"
echo "   - 'Add Files to wallet-mobile'"
echo "   - Select bn254.local and grumpkin.local"
echo "   - Uncheck 'Copy items if needed'"
echo "   - Check 'Add to targets: wallet-mobile'"

