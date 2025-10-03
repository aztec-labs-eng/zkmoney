# iOS Build Setup

## Important: Auto-Generated Files

The following header files are **auto-generated** by `swift-bridge-build`:

- `packages/mobile/bb-swift/Swift/Sources/BBSwift/SwiftBridgeCore.h`
- `packages/mobile/bb-swift/Swift/Sources/BBSwiftLib/include/SwiftBridgeCore.h`

⚠️ **Do not manually edit these files!** They are regenerated on every Rust build.

Header guards are automatically added via post-processing in
`packages/mobile/bb-swift/Rust/build.rs` to prevent redefinition errors when included multiple
times.

## Prerequisites

### 1. UTF-8 Encoding for CocoaPods

CocoaPods requires UTF-8 encoding to work properly. If you see encoding errors like:

```
Unicode Normalization not appropriate for ASCII-8BIT
```

**Quick Fix (Current Session Only):**

```bash
export LANG=en_US.UTF-8
pod install
```

**Permanent Fix (Recommended):**

Add this to your shell profile (`~/.zshrc` for zsh or `~/.bash_profile` for bash):

```bash
export LANG=en_US.UTF-8
export LC_ALL=en_US.UTF-8
```

Then reload your shell:

```bash
source ~/.zshrc  # or source ~/.bash_profile
```

### 2. Xcode Configuration

- **Xcode Version**: 15.0+
- **iOS Deployment Target**: 18.0
- **Swift Version**:
  - 6.0 for BBSwift and bb-rn
  - 5.0 for other pods (set automatically by Podfile)

## Building

### Option 1: Via Xcode (Recommended for Development)

0. clear cache:

   ```bash
   rm -rf Pods build Podfile.lock
   ```

````

1. Install pods:

   ```bash
   cd ios
   pod install
````

2. Open workspace:

   ```bash
   open walletmobile.xcworkspace
   ```

3. In Xcode:
   - Select "walletmobile" scheme
   - Select iOS Simulator (iPhone 16 or any iOS 18+ device)
   - Click Run (⌘+R)

### Option 2: Via Command Line

```bash
cd ios
xcodebuild \
  -workspace walletmobile.xcworkspace \
  -scheme walletmobile \
  -configuration Debug \
  -sdk iphonesimulator \
  -destination 'platform=iOS Simulator,name=iPhone 16,OS=18.0' \
  build
```

## Native Modules

### BBSwift (Barretenberg Cryptography)

- **Location**: `../../bb-swift`
- **Type**: Local CocoaPods pod
- **Build Mode**: Debug (for iOS Simulator development)
- **Library**: `libbbswift.a` (625MB debug build with symbols)

**Environment Variables** (set automatically by Podfile):

- `BBSWIFT_USE_LOCAL_BUILD=1` - Use local build instead of XCFramework
- `BBSWIFT_BUILD_FOR_EXPO=1` - Build for Expo/React Native (skip CLI tester)
- `BBSWIFT_RUST_TARGET=aarch64-apple-ios-sim` - Target architecture
- `BBSWIFT_BUILD_MODE=debug` - Debug mode for development
- `BBSWIFT_BB_RS_HASH=<hash>` - Build directory hash (auto-detected)

### bb-rn (React Native Bindings)

- **Location**: `../../bb-rn.js`
- **Type**: Local CocoaPods pod
- **Depends on**: BBSwift

## Troubleshooting

### "Module not found" errors

1. Clean build folder: **Product → Clean Build Folder** (⌘+Shift+K)
2. Delete DerivedData:
   ```bash
   rm -rf ~/Library/Developer/Xcode/DerivedData/walletmobile-*
   ```
3. Reinstall pods:
   ```bash
   rm -rf Pods Podfile.lock
   pod install
   ```

### "Redefinition" errors

This was fixed by updating the module map. If you see this:

1. Make sure you have the latest `bb-swift` code
2. The `module.modulemap` should have only ONE module definition
3. Clean and rebuild

### Slow indexing

First build after `pod install` takes 2-5 minutes to index due to:

- Large BBSwift library (625MB)
- Many CocoaPods dependencies
- React Native + Expo modules

Subsequent builds are much faster!

## Build Configurations

### Debug (Development)

- Simulator target
- Full debug symbols
- No optimizations
- Faster compilation

### Release (Production)

- Device target
- Optimized
- Strip debug symbols
- Slower compilation but smaller binary

## Notes

- Always use `walletmobile.xcworkspace`, not `walletmobile.xcodeproj`
- The workspace includes the main app + all CocoaPods
- BBSwift is built separately (via `cd ../../bb-swift && ./Scripts/build-dev-cache.sh ios_sim`)
