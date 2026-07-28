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

echo ""
echo "✅ CRS download complete!"
echo ""
echo "📝 Don't forget to add the .local files to your Xcode project:"
echo "   - Right-click wallet-mobile in Xcode"
echo "   - 'Add Files to wallet-mobile'"
echo "   - Select bn254.local, grumpkin.local and grumpkin-v1.local"
echo "   - Uncheck 'Copy items if needed'"
echo "   - Check 'Add to targets: wallet-mobile'"

