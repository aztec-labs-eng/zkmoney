# BBNative Integration Guide

This guide explains how to integrate the BBNative module with your bare Expo app.

## What Was Created

### 1. **BBNative Module** (`ios/BBNative.swift`)

The main Swift bridge that connects React Native to BBSwift. Includes:

- ✅ Function registry for validation
- ✅ Async operations on background threads
- ✅ Progress callbacks for long operations
- ✅ Zero-copy data transfers
- ✅ Comprehensive error handling

### 2. **Objective-C Bridge** (`ios/BBNative.m`)

Exports the Swift module to React Native with three interfaces:

- `callNativeFunction` - Main async interface (recommended)
- `callNativeFunctionSync` - Sync interface (use sparingly)
- `callNativeFunctionWithProgress` - Async with progress tracking

### 3. **CocoaPods Spec** (`bb-rn.podspec`)

Defines the native module package with BBSwift dependency.

### 4. **TypeScript Updates** (`src/barretenberg_api/native.ts`)

- Changed from `BarretenbergModule` to `BBNative`
- Added progress callback support
- Enhanced error messages

## Integration Steps

### Step 1: Eject to Bare Expo

```bash
cd packages/mobile/wallet-mobile
npx expo prebuild --clean
```

This creates `ios/` and `android/` folders with native code.

### Step 2: Add bb-rn Dependency

In `wallet-mobile/package.json`, add:

```json
{
  "dependencies": {
    "bb-rn.js": "file:../bb-rn.js"
  }
}
```

### Step 3: Configure Xcode

1. **Open the workspace:**

   ```bash
   cd ios
   open wallet-mobile.xcworkspace
   ```

2. **Add BBSwift package:**
   - In Xcode: File → Add Package Dependencies
   - Click "Add Local..."
   - Navigate to `/packages/mobile/bb-swift`
   - Click "Add Package"

3. **Set environment variable:**
   - Select your target → Build Settings
   - Add User-Defined setting:
     - Key: `BBSWIFT_USE_LOCAL_BUILD`
     - Value: `1`

4. **Configure build settings:**
   - Minimum iOS version: 18.0
   - Swift version: 6.0

### Step 4: Install CocoaPods

```bash
cd ios
pod install
```

This installs React Native dependencies and links bb-rn.

### Step 5: Update Podfile

Edit `ios/Podfile` to add BBSwift:

```ruby
platform :ios, '18.0'

target 'wallet-mobile' do
  # ... existing pods ...

  # Add bb-rn with local BBSwift
  pod 'bb-rn', :path => '../../bb-rn.js'

  # Add BBSwift directly
  pod 'BBSwift', :path => '../../bb-swift'
end

post_install do |installer|
  installer.pods_project.targets.each do |target|
    target.build_configurations.each do |config|
      config.build_settings['SWIFT_VERSION'] = '6.0'
      config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '18.0'

      # Enable local BBSwift build
      config.build_settings['BBSWIFT_USE_LOCAL_BUILD'] = '1'
    end
  end
end
```

### Step 6: Build BBSwift

```bash
cd packages/mobile/bb-swift
export BBSWIFT_USE_LOCAL_BUILD=1
swift build
```

### Step 7: Build and Run

```bash
cd packages/mobile/wallet-mobile
npx expo run:ios
```

## Usage in Your App

### Basic Usage

```typescript
import { BarretenbergNative } from "bb-rn.js"

// Initialize API
const api = await BarretenbergNative.initSingleton()

// Pedersen hash
const inputs = [new Fr(0x123), new Fr(0x456)]
const hash = await api.pedersenHash(inputs, 0)

// Blake2s
const data = new Uint8Array([1, 2, 3, 4])
const hash = await api.blake2s(data)

// ECDSA signature
const message = new Uint8Array(32).fill(1)
const privateKey = new Uint8Array(32).fill(2)
const signature = await api.ecdsaConstructSignature(message, privateKey)
```

### With Progress Tracking

```typescript
// For long operations like proving
const proof = await api.acirProveUltraHonk(circuit, witness, (progress) => {
  console.log(`Proving: ${Math.round(progress * 100)}%`)
  // Update UI progress bar
})
```

### Error Handling

```typescript
try {
  const result = await api.pedersenHash(inputs, 0)
} catch (error) {
  if (error.code === "INVALID_FUNCTION") {
    console.error("Function not supported")
  } else if (error.code === "INVALID_ARGS") {
    console.error("Wrong arguments")
  } else {
    console.error("Crypto error:", error.message)
  }
}
```

## Architecture Flow

```
┌─────────────────────────────────────────────────────────────┐
│ React Native App (wallet-mobile)                            │
│                                                              │
│  import { BarretenbergApiNative } from "bb-rn"             │
│  const hash = await api.pedersenHash(inputs, 0)            │
└────────────────────────┬────────────────────────────────────┘
                         │
                         ↓ (React Native Bridge)
┌─────────────────────────────────────────────────────────────┐
│ BBNative (Swift)                                             │
│                                                              │
│  • Validates function call                                   │
│  • Dispatches to background thread                           │
│  • Calls BBSwift API                                         │
│  • Returns result via Promise                                │
└────────────────────────┬────────────────────────────────────┘
                         │
                         ↓ (Swift Package)
┌─────────────────────────────────────────────────────────────┐
│ BBSwift (Swift wrapper)                                      │
│                                                              │
│  public static func pedersenHash(...)                        │
└────────────────────────┬────────────────────────────────────┘
                         │
                         ↓ (FFI)
┌─────────────────────────────────────────────────────────────┐
│ bb_rs (Rust bindings)                                        │
└────────────────────────┬────────────────────────────────────┘
                         │
                         ↓ (C++ FFI)
┌─────────────────────────────────────────────────────────────┐
│ Barretenberg (C++)                                           │
│                                                              │
│  • Actual cryptographic implementations                      │
└─────────────────────────────────────────────────────────────┘
```

## Troubleshooting

### Module not found

```
⚠️ BBNative module not available
```

**Solution:**

1. Ensure `ios/BBNative.m` and `ios/BBNative.swift` exist
2. Clean build: `cd ios && rm -rf build && pod install`
3. Rebuild: `npx expo run:ios --clean`

### BBSwift not found

```
Module 'BBSwift' not found
```

**Solution:**

1. Verify BBSwift is added in Xcode (File → Add Package Dependencies)
2. Check `BBSWIFT_USE_LOCAL_BUILD=1` is set
3. Build BBSwift: `cd bb-swift && swift build`

### Swift version mismatch

```
Swift version mismatch
```

**Solution:**

1. Update to Xcode 16+ (includes Swift 6.0)
2. Set Swift version in Podfile post_install

### Function not implemented

```
Function acir_prove_ultra_honk not yet implemented in BBSwift
```

**Solution:** This is expected - some ACIR functions are stubs. BBSwift currently supports:

- ✅ Pedersen, Poseidon2, Blake2s
- ✅ ECDSA (secp256k1 & secp256r1)
- ✅ Schnorr, Grumpkin
- ❌ Full ACIR proving (coming soon)

## Performance Tips

1. **Use async operations** - Don't use sync unless absolutely necessary
2. **Batch operations** - Group multiple hashes into one call when possible
3. **Progress callbacks** - Use for operations > 100ms to keep UI responsive
4. **Profile with Instruments** - Check for memory leaks and performance bottlenecks

## Next Steps

1. Test the integration with a simple Pedersen hash
2. Add progress UI for proving operations
3. Implement error recovery strategies
4. Add logging/analytics for crypto operations
5. Consider JSI implementation for even better performance

## Support

For issues:

1. Check the iOS logs in Xcode
2. Enable verbose logging in BBNative.swift
3. Verify BBSwift tests pass: `cd bb-swift && swift test`
4. Check function registry in BBNative.swift
