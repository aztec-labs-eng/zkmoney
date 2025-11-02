# BB-RN.js JSI Migration - Quick Start

## 🚀 Build & Run (3 Steps)

### 1. Build BBSwift with C ABI

```bash
cd packages/mobile/bb-swift
./Scripts/build.sh  # Builds for iOS device, simulator, and macOS
./Scripts/create-framework.sh  # Creates XCFramework with all targets
```

**Note:** The build script now supports iOS simulator! It will build:
- iOS device (`aarch64-apple-ios`)
- iOS simulator (`aarch64-apple-ios-sim`)
- macOS (`aarch64-apple-darwin`)

### 2. Install Pods

```bash
cd packages/mobile/wallet-mobile/ios
rm -rf Pods Podfile.lock
pod install
```

### 3. Run App

```bash
cd packages/mobile/wallet-mobile
npx react-native run-ios
```

## ✅ Verify It's Working

**Check logs for:**

```
[BarretenbergApiNative] ✅ JSI fast-path available (zero-copy)
[BBNativeJSI] ✅ JSI bindings installed
[BarretenbergApiNative] 🚀 Using JSI fast-path (zero-copy)
```

**When proving:**

```
[BBNativeJSI] ✅ Native proving complete in 45.23 seconds
```

## 📊 Expected Performance

| Before | After | Savings        |
| ------ | ----- | -------------- |
| 68s    | 50s   | **18s faster** |

## 🔧 Troubleshooting

### JSI not available?

```bash
# Clean rebuild
cd packages/mobile/wallet-mobile/ios
rm -rf Pods Podfile.lock ~/Library/Developer/Xcode/DerivedData
pod install
cd ..
npx react-native clean
npx react-native run-ios
```

### Build errors?

```bash
# Verify C ABI symbols
cd packages/mobile/bb-swift
nm -g Rust/target/aarch64-apple-ios/release/libbbswift.a | grep bb_acir_prove_aztec_client
```

## 📚 Full Documentation

- **Testing Guide**: `BB_JSI_TESTING_GUIDE.md`
- **Implementation Details**: `BB_JSI_MIGRATION_COMPLETE.md`

## 🎯 What Changed

- ✅ Zero-copy `ArrayBuffer` instead of `number[]` conversion
- ✅ Direct C ABI call from ObjC++ JSI
- ✅ Automatic fallback to Promise bridge
- ✅ ~18 second improvement per proof

## 🔄 Rollback (if needed)

Comment out in `packages/mobile/bb-rn.js/ios/BBNativeJSI.m`:

```objc
// @interface RCT_EXTERN_MODULE(BBNativeJSI, NSObject)
// @end
```

App will automatically use legacy Promise bridge.
