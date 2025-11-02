# BB-RN.js JSI Migration - Testing Guide

## Overview

This guide walks through building, testing, and verifying the JSI migration for
`acirProveAztecClient`. The JSI fast-path eliminates ~18 seconds of overhead by using zero-copy
`ArrayBuffer` instead of `number[]` conversion.

## Build Steps

### 1. Build BBSwift with C ABI

First, rebuild the BBSwift Rust library to include the new C ABI functions:

```bash
cd packages/mobile/bb-swift

# Clean previous builds
./Scripts/clean.sh

# Build Rust library for iOS device, simulator, and macOS
./Scripts/build.sh

# Create XCFramework with headers (supports all targets)
./Scripts/create-framework.sh
```

**Note:** The build now includes iOS simulator support automatically.

**Expected output:**

- `Frameworks/BBSwift.xcframework/` created
- `bbswift.h` copied to framework Headers directory
- `libbbswift.a` includes `bb_acir_prove_aztec_client` and `bb_free_buffer` symbols

**Verify the C ABI is present:**

```bash
# Check that C ABI symbols are exported
nm -g Rust/target/aarch64-apple-ios/release/libbbswift.a | grep bb_acir_prove_aztec_client
nm -g Rust/target/aarch64-apple-ios/release/libbbswift.a | grep bb_free_buffer
```

You should see:

```
0000000000000000 T _bb_acir_prove_aztec_client
0000000000000000 T _bb_free_buffer
```

### 2. Install Pods

Navigate to the wallet-mobile iOS directory and reinstall pods:

```bash
cd packages/mobile/wallet-mobile/ios

# Clean pod cache
rm -rf Pods Podfile.lock

# Install with updated podspecs
pod install
```

**Expected output:**

- `BBSwift` pod installs with `bbswift.h` as public header
- `bb-rn` pod compiles with C++17 enabled
- `BBNativeJSI.mm` compiles successfully

**Verify the build:**

```bash
# Check that BBNativeJSI module is included
grep -r "BBNativeJSI" Pods/Target\ Support\ Files/bb-rn/
```

### 3. Build the iOS App

```bash
# From wallet-mobile directory
cd packages/mobile/wallet-mobile

# Clean build
npx react-native clean

# Build for iOS
npx react-native run-ios --device
# OR for simulator
npx react-native run-ios --simulator="iPhone 15 Pro"
```

## Testing

### Test 1: Verify JSI Installation

Add this to your app's entry point (e.g., `App.tsx`):

```typescript
import { useEffect } from "react"

function App() {
  useEffect(() => {
    console.log("🔍 Checking JSI availability...")
    const jsi = (globalThis as any).__bbnative

    if (jsi && typeof jsi.acirProveAztecClient === "function") {
      console.log("✅ JSI fast-path is available!")
    } else {
      console.log("⚠️  JSI not available, will use legacy Promise bridge")
    }
  }, [])

  // ... rest of app
}
```

**Expected log output:**

```
[BarretenbergApiNative] ✅ JSI fast-path available (zero-copy)
[BBNativeJSI] ✅ JSI bindings installed on globalThis.__bbnative
✅ JSI fast-path is available!
```

### Test 2: Run a Proof with JSI

Trigger a transaction proof and watch the logs:

**Expected log sequence (JSI path):**

```
[BarretenbergApiNative] acirProveAztecClient called with 35123456 bytes
[BarretenbergApiNative] 🚀 Using JSI fast-path (zero-copy)
[BBNativeJSI] 🔵 acirProveAztecClient called from JS
[BBNativeJSI] 🔵 Input: 35123456 bytes
[BBNativeJSI] 🔵 Copied input to background thread
[BBNativeJSI] 🔵 Starting proof on background thread...
[bb_acir_prove_aztec_client] Called with 35123456 bytes
[BBSwift Rust] 🚀 acir_prove_aztec_client_swift called with 35123456 bytes
... (proving logs - UI stays responsive during this!) ...
[bb_acir_prove_aztec_client] Success! Proof: 12345 bytes, VK: 6789 bytes
[BBNativeJSI] ✅ Native proving complete in 45.23 seconds
[BBNativeJSI] 🔵 Proof: 12345 bytes, VK: 6789 bytes
[BBNativeJSI] 🔵 Copied results, invoking JS callback...
[BBNativeJSI] ✅ Returning results to JS
[BarretenbergApiNative] ✅ JSI returned after 45334ms
```

**Key observations:**

- No "serialize" or "parse" timing logs (those are from the legacy bridge)
- Total time should be ~18 seconds faster than before
- Logs show "JSI fast-path" instead of "Promise bridge"
- **UI remains responsive** - proving runs on background thread
- Input copy adds ~100ms, output copy adds ~10ms (minimal overhead)

### Test 3: Compare JSI vs Promise Bridge

To verify the performance improvement, you can temporarily disable JSI and compare:

**Disable JSI (for testing only):**

In `packages/mobile/bb-rn.js/src/barretenberg_api/native.ts`, change:

```typescript
const hasJSI = false // Force legacy path
```

**Run the same proof and compare logs:**

Legacy Promise bridge logs:

```
[BarretenbergApiNative] 🔽 Using legacy Promise bridge (number[] conversion)
[BarretenbergApiNative] 🔍 callNative: serialize start
[BarretenbergApiNative] 🔍 callNative: serialize end (5823ms)
[BarretenbergApiNative] 🔍 callNative: bridge call start
[BBNative] 🔍 acir_prove_aztec_client: tParse = 6234ms
[BBNative] 🔍 acir_prove_aztec_client: tMapEnd = 5987ms
[BarretenbergApiNative] ✅ Promise bridge returned after 63456ms
```

**Expected difference:**

- JSI: ~45 seconds total
- Promise bridge: ~63 seconds total
- **Savings: ~18 seconds** (for 35MB input)

### Test 4: Verify Correctness

The proof and VK bytes should be identical between JSI and Promise paths:

```typescript
// In your test code
const [proofJSI, vkJSI] = await api.acirProveAztecClient(ivcInputs)

// Force legacy path (temporarily)
const [proofLegacy, vkLegacy] = await api.acirProveAztecClient(ivcInputs)

console.log("Proof match:", Buffer.from(proofJSI).equals(Buffer.from(proofLegacy)))
console.log("VK match:", Buffer.from(vkJSI).equals(Buffer.from(vkLegacy)))
```

**Expected output:**

```
Proof match: true
VK match: true
```

## Troubleshooting

### Issue: "JSI not available"

**Symptoms:**

```
[BarretenbergApiNative] ⚠️  Using legacy Promise bridge (number[] conversion)
```

**Possible causes:**

1. **BBNativeJSI module not loaded:**
   - Check that `BBNativeJSI.mm` is compiled (look for it in Xcode project)
   - Verify `BBNativeJSI` is in `RCT_EXTERN_MODULE` list

2. **Runtime not available when `setBridge` called:**
   - This is usually fine - the module will retry
   - Check logs for "[BBNativeJSI] ⚠️ Runtime not available yet"

3. **JSI bindings not installed:**
   - Add breakpoint in `BBNativeJSI.mm` `installJSIBindings` method
   - Verify it's being called

**Fix:**

```bash
# Clean and rebuild
cd packages/mobile/wallet-mobile/ios
rm -rf Pods Podfile.lock
pod install
cd ..
npx react-native clean
npx react-native run-ios
```

### Issue: "bb_acir_prove_aztec_client failed"

**Symptoms:**

```
[BBNativeJSI] ❌ bb_acir_prove_aztec_client failed
```

**Possible causes:**

1. **C ABI not linked:**
   - Check that `bbswift.h` is in framework headers
   - Verify `libbbswift.a` contains the symbol (see Build Steps)

2. **Input data corrupted:**
   - Check that `ArrayBuffer.slice()` is creating a proper copy
   - Verify input length matches expected size

**Debug:**

```objc++
// Add to BBNativeJSI.mm before calling C ABI
NSLog(@"Input data first 32 bytes: %@", [[NSData dataWithBytes:data length:MIN(32, len)] description]);
```

### Issue: Compilation errors in BBNativeJSI.mm

**Symptoms:**

```
'jsi/jsi.h' file not found
```

**Fix:**

1. Verify `React-callinvoker` is installed:

   ```bash
   grep "React-callinvoker" Podfile
   ```

2. Check C++17 is enabled:

   ```bash
   grep "CLANG_CXX_LANGUAGE_STANDARD" Pods/Target\ Support\ Files/bb-rn/bb-rn.xcconfig
   ```

3. Clean and rebuild:
   ```bash
   cd ios
   pod deintegrate
   pod install
   ```

### Issue: "Cannot find bbswift.h"

**Symptoms:**

```
'bbswift.h' file not found
```

**Fix:**

1. Verify header was copied to XCFramework:

   ```bash
   ls -la packages/mobile/bb-swift/Frameworks/BBSwift.xcframework/ios-arm64/BBSwiftLib.framework/Headers/bbswift.h
   ```

2. Check header search paths in `bb-rn.podspec`:

   ```ruby
   'HEADER_SEARCH_PATHS' => [
     '"$(PODS_TARGET_SRCROOT)/../bb-swift/Frameworks/BBSwift.xcframework/ios-arm64/BBSwiftLib.framework/Headers"',
     # ...
   ]
   ```

3. Rebuild BBSwift:
   ```bash
   cd packages/mobile/bb-swift
   ./Scripts/clean.sh
   ./Scripts/build.sh
   ./Scripts/create-framework.sh
   ```

## Performance Benchmarks

### Expected Timings (35MB IVC inputs)

| Path        | JS Serialize | Bridge | Native Parse | Proving | Total   |
| ----------- | ------------ | ------ | ------------ | ------- | ------- |
| **JSI**     | 0ms          | 0ms    | 0ms          | 45s     | **45s** |
| **Promise** | 6s           | 6s     | 6s           | 45s     | **63s** |
| **Savings** | 6s           | 6s     | 6s           | 0s      | **18s** |

### Breakdown by Phase

**JSI Path:**

```
acirProveAztecClient: 45234ms
  ├─ ArrayBuffer slice: <1ms
  ├─ JSI call: <1ms
  ├─ ObjC++ pointer wrap: <1ms
  ├─ C ABI call: <1ms
  ├─ Rust proving: 45000ms
  ├─ memcpy back to JS: ~200ms
  └─ Uint8Array wrap: <1ms
```

**Promise Bridge Path:**

```
acirProveAztecClient: 63456ms
  ├─ Array.from(Uint8Array): 5823ms ❌
  ├─ RN bridge marshal: 6234ms ❌
  ├─ Swift parseData: 5987ms ❌
  ├─ Rust proving: 45000ms
  ├─ Array map back: 200ms
  └─ Uint8Array conversion: 212ms
```

## Next Steps

After verifying JSI works for `acirProveAztecClient`:

1. **Add JSI for SRS initialization** (save ~27s on first proof)
   - `srsInitSrs`
   - `srsInitGrumpkinSrs`

2. **Add JSI for other large-payload methods:**
   - `acirGatesAztecClient`
   - `acirProveAztecClientCompressed` (if still needed)

3. **Consider removing Promise bridge** once JSI is stable

4. **Android implementation** (using C++ JNI instead of ObjC++)

## Success Criteria

✅ JSI bindings install successfully  
✅ Logs show "JSI fast-path" being used  
✅ Proof generation is ~18 seconds faster  
✅ Proof and VK bytes are identical to legacy path  
✅ No crashes or memory leaks  
✅ Works on both device and simulator

## Rollback Plan

If JSI causes issues, the automatic fallback to Promise bridge ensures the app continues working:

```typescript
// This is already implemented in native.ts
if (hasJSI) {
  // Use JSI
} else {
  // Fall back to Promise bridge (existing code)
}
```

To force rollback, simply comment out the JSI module in `BBNativeJSI.m`:

```objc
// @interface RCT_EXTERN_MODULE(BBNativeJSI, NSObject)
// @end
```

This will cause `hasJSI` to be `false` and the app will use the legacy path.
