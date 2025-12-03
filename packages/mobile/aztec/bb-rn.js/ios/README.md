# BBNativeJSI - React Native JSI Bridge for Barretenberg

This directory contains the iOS native module that bridges React Native JavaScript to the Barretenberg cryptographic library using JSI (JavaScript Interface) for zero-copy ArrayBuffer operations.

## Architecture

```
JavaScript (React Native)
    ↓ JSI (zero-copy ArrayBuffers)
Objective-C++ (BBNativeJSI.mm)
    ↓ C ABI (extern "C" functions)
Rust (libbbrn.a via BBRN.xcframework)
    ↓ FFI
C++ Barretenberg (bb-rs)
```

## Files

- **BBNativeJSI.h** - Header declaring the JSI module interface
- **BBNativeJSI.mm** - Objective-C++ implementation with JSI bindings and C FFI calls
- **bbrn.h** - C header for Rust FFI functions (in `native/Rust/include/`)

## Key Features

### ✅ Zero-Copy JSI Bridge

- Direct ArrayBuffer access from JavaScript to native (no serialization)
- All cryptographic operations run on background threads via GCD
- Promises for async operations, keeping UI responsive

### ✅ Native Rust Implementation

- All heavy computation happens in Rust via `libbbrn.a`
- Bundled as `BBRN.xcframework` for iOS (arm64 + simulator)
- Optimized witness processing in native code (V2 API)

### ✅ Bundle-First SRS Loading

- CRS files can be bundled with the app (`bn254.local`, `grumpkin.local`)
- Eliminates 4.5+ seconds of network download on first run
- Falls back to network download if bundles not found

## Usage

### JavaScript

```typescript
import { BarretenbergApiNative } from '@aztec/bb.js';

const api = new BarretenbergApiNative();

// Hash operations (async via JSI)
const hash = await api.poseidon2Hash(inputs);

// Optimized proving with native witness processing
const [proof, vk] = await api.acirProveAztecClient(rawStepsMsgpack);
```

### JSI Global Object

The module installs bindings on `globalThis.__bbnative`:

```javascript
const bbnative = globalThis.__bbnative;

// Direct JSI calls (zero-copy ArrayBuffer)
const result = await bbnative.poseidon2Hash(inputArrayBuffer);
```

## Supported Functions (36 total)

### Proving & SRS (7)

- `acirProveAztecClient` - Optimized with native witness processing
- `srsInitSrs` / `srsInitGrumpkinSrs` - Initialize from ArrayBuffer
- `srsInitSrsFromBundle` / `srsInitGrumpkinSrsFromBundle` - Initialize from bundled files
- `acirGatesAztecClient` - Gate counting

### VK Serialization (1)

- `acirVkAsFieldsMegaHonk`

### Hash Functions (9)

- Pedersen: `pedersenCommit`, `pedersenHash`, `pedersenHashes`, `pedersenHashBuffer`
- Poseidon2: `poseidon2Hash`, `poseidon2Hashes`, `poseidon2Permutation`
- Blake2s: `blake2s`, `blake2sToField`

### Encryption (2)

- `aesEncryptBufferCbc`, `aesDecryptBufferCbc`

### ECC Operations (13)

- BN254: `bn254FrSqrt`
- Grumpkin: `eccGrumpkinMul`, `eccGrumpkinAdd`, `eccGrumpkinBatchMul`, `eccGrumpkinGetRandomScalarModCircuitModulus`, `eccGrumpkinReduce512BufferModCircuitModulus`
- Secp256k1: `eccSecp256k1Mul`, `eccSecp256k1GetRandomScalarModCircuitModulus`, `eccSecp256k1Reduce512BufferModCircuitModulus`

### Signatures (7)

- ECDSA: `ecdsaComputePublicKey`, `ecdsaConstructSignature`, `ecdsaRecoverPublicKeyFromSignature`, `ecdsaVerifySignature`
- Schnorr: `schnorrComputePublicKey`, `schnorrConstructSignature`, `schnorrVerifySignature`

## Building Native Code

```bash
cd native
./Scripts/build.sh ios      # Build for device (arm64)
./Scripts/build.sh ios_sim  # Build for simulator (arm64)
```

This produces `BBRN.xcframework` containing the static library.

## Performance Notes

- **Zero-copy**: ArrayBuffers passed directly to native code
- **Async by default**: All operations return Promises
- **Background execution**: Heavy computation via `dispatch_async`
- **V2 API**: Native witness processing saves ~4 seconds per proof

## Debugging

Check JSI installation:

```javascript
console.log('JSI available:', !!globalThis.__bbnative);
console.log('Methods:', Object.keys(globalThis.__bbnative));
```

Native logs appear in Xcode console with `[BBNativeJSI]` prefix.

## Platform Support

- ✅ iOS (arm64) - Device
- ✅ iOS Simulator (arm64) - Apple Silicon Macs
- ❌ Android - Not yet supported
