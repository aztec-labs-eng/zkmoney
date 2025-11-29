# bb-rn.js - Barretenberg React Native

React Native bindings for the Barretenberg cryptographic library, providing zero-copy JSI
(JavaScript Interface) access to advanced cryptographic functions for iOS and Android applications.

## Overview

bb-rn.js is a high-performance React Native module that bridges JavaScript to the
[Barretenberg](https://github.com/AztecProtocol/aztec-packages) cryptographic library using JSI for
zero-copy data transfers.

### Features

- **Zero-Copy JSI Architecture** - Direct memory access between JavaScript and native code
- **AES Encryption/Decryption** - AES-128-CBC with PKCS#7 padding
- **Blake2s Hashing** - Fast cryptographic hash function
- **ECDSA Signatures** - Support for both secp256k1 and secp256r1 curves
- **Grumpkin Curve Operations** - Point arithmetic and scalar operations
- **Pedersen Commitments/Hashes** - Zero-knowledge friendly hash functions
- **Poseidon2 Hashing** - ZK-SNARK optimized hash function
- **Schnorr Signatures** - Including multisig support
- **ACIR Proving/Verification** - Aztec Client IVC support with optimized witness processing

## Architecture

```
JavaScript (React Native)
    ↓ JSI (zero-copy)
Objective-C++ (BBNativeJSI.mm)
    ↓ C ABI (bbrn.h)
Rust (libbbrn.a)
    ↓ FFI
C++ Barretenberg
```

### Why JSI?

- **Zero-Copy**: ArrayBuffers are shared directly between JS and native code
- **Synchronous**: No bridge serialization overhead
- **Fast**: 10-100x faster than React Native bridge for large data transfers

## Requirements

- **iOS 15.1+**
- **React Native 0.71+**
- **Xcode 16.0+**
- **Rust 1.85.0** (for building from source)

## Installation

```bash
npm install bb-rn.js
# or
yarn add bb-rn.js
# or
pnpm add bb-rn.js
```

### iOS Setup

The package includes pre-built native binaries (XCFramework). For CocoaPods integration:

```bash
cd ios
pod install
```

## Usage

### Basic Example

```typescript
import { BarretenbergApiNative } from "bb-rn.js"

// Initialize the API
const api = await BarretenbergApiNative.initSingleton()

// Blake2s hashing
const data = new Uint8Array([1, 2, 3, 4, 5])
const hash = await api.blake2s(data)

// Pedersen hash
const inputs = new Uint8Array(64) // 2 field elements
const pedersenHash = await api.pedersenHash(inputs, 0)

// ECDSA operations
const privateKey = new Uint8Array(32).fill(1)
const publicKey = await api.ecdsaComputePublicKey(privateKey)
const message = new Uint8Array([1, 2, 3])
const signature = await api.ecdsaConstructSignature(message, privateKey)
```

### Advanced: Aztec Client IVC Proving

```typescript
import { BarretenbergApiNative } from "bb-rn.js"

const api = await BarretenbergApiNative.initSingleton()

// Prepare execution steps with compressed bytecode
const executionSteps = [
  {
    functionName: "transfer",
    bytecodeGzipped: compressedBytecode, // gzipped ACIR
    witnessMapArray: witnessData, // binary witness values
    vk: verificationKey,
  },
  // ... more steps
]

// Prove (native witness processing - 4+ seconds faster!)
const { proof, vk } = await api.acirProveAztecClientV2(executionSteps)

// Verify
const isValid = await api.acirVerifyAztecClient(proof, vk)
```

## Native Library

This package includes an embedded Rust library (`native/`) that provides the core cryptographic
operations.

### Directory Structure

```
bb-rn.js/
├── ios/
│   ├── BBNativeJSI.h          # JSI interface header
│   └── BBNativeJSI.mm         # JSI implementation (Objective-C++)
├── native/                     # Embedded native library
│   ├── Rust/                  # Rust source code
│   │   ├── src/
│   │   ├── Cargo.toml
│   │   └── include/bbrn.h  # C ABI header
│   ├── Frameworks/            # Pre-built XCFramework
│   │   └── BBRN.xcframework/
│   │       ├── ios-arm64/             # Device
│   │       │   ├── libBBRNLib.a
│   │       │   └── Headers/bbrn.h
│   │       └── ios-simulator-arm64/   # Simulator
│   │           ├── libBBRNLib.a
│   │           └── Headers/bbrn.h
│   └── Scripts/               # Build scripts
│       └── build-dev-cache.sh
├── src/                       # TypeScript/JavaScript API
└── bb-rn.podspec             # iOS CocoaPods spec
```

### Rebuilding Native Library (Development Only)

If you need to modify the Rust code:

```bash
cd native

# For iOS Simulator
./Scripts/build-dev-cache.sh ios_sim

# For iOS Device
./Scripts/build-dev-cache.sh ios

# For macOS (testing)
./Scripts/build-dev-cache.sh mac
```

The build script will:

1. Compile Rust code to static library (`libbbrn.a`)
2. Package into XCFramework with headers
3. Create optimized build with sccache (5-10x faster on subsequent builds)

See `native/Scripts/build-dev-cache.sh` for build options and optimizations.

## Performance Optimizations

### Native Witness Processing (V2 API)

The V2 API (`acirProveAztecClientV2`) performs witness processing natively, providing significant
speedups:

- **Native gzip decompression**: 10-30x faster than JavaScript
- **Native hex parsing**: 50x faster than JavaScript
- **Single JSI transfer**: Eliminates multiple bridge crossings
- **Total speedup**: ~4 seconds per transaction

### Zero-Copy ArrayBuffers

All cryptographic functions use JSI ArrayBuffers for zero-copy data transfer:

```typescript
// Create ArrayBuffer directly (zero-copy)
const buffer = new Uint8Array(1024)
const result = await api.someFunction(buffer) // No serialization!
```

## Supported Cryptographic Functions

### ACIR (Aztec Circuits)

- `acirProveAztecClient` - Prove Aztec Client IVC circuit
- `acirProveAztecClientV2` - Optimized version with native witness processing
- `acirVerifyAztecClient` - Verify Aztec Client IVC proof
- `acirGatesAztecClient` - Get circuit gate count
- `acirVkAsFieldsMegaHonk` - Convert verification key to fields

### AES

- `aesEncrypt` - AES-128-CBC encryption
- `aesDecrypt` - AES-128-CBC decryption

### Blake2s

- `blake2s` - Blake2s hash function
- `blake2sToField` - Blake2s hash to field element

### ECDSA (secp256k1)

- `ecdsaComputePublicKey` - Compute public key
- `ecdsaConstructSignature` - Create signature
- `ecdsaRecoverPublicKey` - Recover public key from signature
- `ecdsaVerifySignature` - Verify signature

### ECDSA (secp256r1)

- `ecdsaR1ComputePublicKey` - Compute public key
- `ecdsaR1ConstructSignature` - Create signature
- `ecdsaR1RecoverPublicKey` - Recover public key from signature
- `ecdsaR1VerifySignature` - Verify signature

### Grumpkin Curve

- `grumpkinMultiply` - Scalar multiplication
- `grumpkinAdd` - Point addition
- `grumpkinBatchMultiply` - Batch scalar multiplication
- `grumpkinGetRandomScalar` - Generate random scalar
- `grumpkinReduce512Buffer` - Reduce 512-bit buffer

### Pedersen

- `pedersenCommit` - Pedersen commitment
- `pedersenHash` - Pedersen hash
- `pedersenHashes` - Hash multiple pairs
- `pedersenHashBuffer` - Hash raw buffer

### Poseidon2

- `poseidon2Hash` - Poseidon2 hash
- `poseidon2Hashes` - Hash multiple pairs
- `poseidon2Permutation` - Poseidon2 permutation

### Schnorr

- `schnorrComputePublicKey` - Compute public key
- `schnorrConstructSignature` - Create signature
- `schnorrVerifySignature` - Verify signature
- `schnorrCreateMultisigPublicKey` - Create multisig public key

### SRS (Structured Reference String)

- `initSrs` - Initialize SRS for proving
- `initGrumpkinSrs` - Initialize Grumpkin SRS

## Error Handling

All functions return Promises that reject on error:

```typescript
try {
  const result = await api.someFunction(input)
  // Use result
} catch (error) {
  console.error("Operation failed:", error)
}
```

## Testing

Run the test suite:

```bash
npm test
# or
yarn test
```

## Dependencies

### Native Dependencies

- **bb_rs**: Barretenberg cryptographic library from
  [Aztec](https://github.com/AztecProtocol/aztec-packages)
- **Rust toolchain**: 1.85.0 with iOS targets

### JavaScript Dependencies

See `package.json` for the full list.

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests for new functionality
5. Ensure all tests pass
6. Submit a pull request

## Security Considerations

- Always validate input sizes before calling cryptographic functions
- Use secure random number generation for keys and nonces
- Clear sensitive data from memory when no longer needed
- Verify signatures before trusting signed data
- Be aware that JSI operations are synchronous and may block the JS thread for large computations

## License

This project is licensed under the Apache License 2.0. See the LICENSE file for details.

## Support

For issues and questions:

- Open an issue on GitHub
- Check the test suite for usage examples
- Review the TypeScript type definitions in `src/`

## Version History

### Current Version

- JSI-based zero-copy architecture
- Native witness processing optimization
- Support for Aztec Client IVC proving
- Comprehensive Barretenberg bindings
- iOS 15.1+ support
