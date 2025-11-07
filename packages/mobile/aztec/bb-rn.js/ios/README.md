# BBNative - React Native Bridge for BBSwift

This directory contains the iOS native module that bridges React Native JavaScript to the BBSwift
cryptographic library.

## Architecture

```
JavaScript (bb-rn.js)
    ↓ (React Native Bridge)
BBNative (Swift/Objective-C)
    ↓ (Swift Package Manager)
BBSwift (Swift)
    ↓ (FFI)
bb_rs (Rust)
    ↓ (C++ Bindings)
Barretenberg (C++)
```

## Files

- **BBNative.m** - Objective-C bridge file that exports the module to React Native
- **BBNative.swift** - Swift implementation that calls BBSwift functions
- **bb-rn.podspec** - CocoaPods specification for iOS integration

## Features

### ✅ Implemented Improvements

1. **Async-first API** - All operations run on background threads to keep UI responsive
2. **Zero-copy transfers** - Uses `Data` directly for efficient memory usage
3. **Function registry** - Validates function calls and argument counts
4. **Progress callbacks** - Support for long-running operations like ZK proving
5. **Sync interface** - Available for very fast operations (use sparingly)

## Usage

### In JavaScript

```typescript
import { BarretenbergNative } from "bb-rn.js"

const api = await BarretenbergNative.initSingleton()

// Async operations (recommended)
const hash = await api.pedersenHash(inputs, hashIndex)

// With progress callback (for proving)
const proof = await api.acirProveUltraHonk(circuit, witness, (progress) => {
  console.log(`Proving: ${Math.round(progress * 100)}%`)
})
```

### Setup for Bare Expo

After ejecting to bare Expo:

1. **Add BBSwift dependency to Xcode:**
   - Open `ios/YourApp.xcworkspace` in Xcode
   - File → Add Package Dependencies
   - Add local package: `../../../packages/mobile/bb-swift`
   - Set environment variable: `BBSWIFT_USE_LOCAL_BUILD=1`

2. **Install CocoaPods:**

   ```bash
   cd ios
   pod install
   ```

3. **Build and run:**
   ```bash
   npx expo run:ios
   ```

## Function Registry

The bridge validates all function calls against a registry. Supported functions:

### Pedersen Functions

- `pedersen_commit(inputs, hashIndex)`
- `pedersen_hash(inputs, hashIndex)`
- `pedersen_hashes(inputs, hashIndex)`
- `pedersen_hash_buffer(buffer, hashIndex)`

### Poseidon2 Functions

- `poseidon2_hash(inputs)`
- `poseidon2_hashes(inputs)`
- `poseidon2_permutation(inputs)`

### Blake2s Functions

- `blake2s(data)`
- `blake2s_to_field_(data)`

### AES Functions

- `aes_encrypt_buffer_cbc(input, iv, key, length)`
- `aes_decrypt_buffer_cbc(input, iv, key, length)`

### ECDSA Functions (secp256k1 & secp256r1)

- `ecdsa_compute_public_key(privateKey)`
- `ecdsa_construct_signature(message, privateKey)`
- `ecdsa_verify_signature(message, pubKey, sigR, sigS, sigV)`
- (And R1 variants: `ecdsa_r1_*`)

### Grumpkin Functions

- `grumpkin_mul(point, scalar)`
- `grumpkin_add(pointA, pointB)`
- `grumpkin_batch_mul(points, scalar, numPoints)`

### Schnorr Functions

- `schnorr_compute_public_key(privateKey)`
- `schnorr_construct_signature(message, privateKey)`
- `schnorr_verify_signature(message, pubKey, sigS, sigE)`

### ACIR Functions

- `acir_prove_ultra_honk(circuit, witness)` - With progress support
- `acir_verify_ultra_honk(proof, vk)`
- `acir_vk_as_fields_mega_honk(vk)`
- (And other Honk variants)

## Error Handling

The bridge provides detailed error messages:

- `INVALID_FUNCTION` - Function not found in registry
- `INVALID_ARGS` - Wrong number of arguments
- `INVALID_PROGRESS` - Function doesn't support progress callbacks
- `BB_ERROR` - BBSwift execution error with details

## Performance Notes

- **Async operations**: Run on `DispatchQueue.global(qos: .userInitiated)`
- **Sync operations**: Block JavaScript thread - use only for < 1-2ms operations
- **Progress callbacks**: Periodic updates during long operations
- **Zero-copy**: Data passed as `Uint8Array` → Swift `Data` without copying

## Development

To modify the bridge:

1. Edit `BBNative.swift` to add/modify function mappings
2. Update function registry with metadata
3. Rebuild the React Native app
4. No need to rebuild bb-swift unless changing Swift API

## Debugging

Enable verbose logging:

```swift
// In BBNative.swift, add to executeFunction:
print("🔍 Calling \(name) with \(args.count) args")
```

Check module loading in JavaScript:

```typescript
import { NativeModules } from "react-native"
console.log("BBNative available:", !!NativeModules.BBNative)
```

## Future Enhancements

- [ ] JSI implementation for even better performance
- [ ] Real-time progress tracking for proving functions
- [ ] Cancellation support for long operations
- [ ] Memory pooling for frequent allocations
- [ ] Android support via JNI bridge to bb_rs
