# BBSwift

Swift bindings for the Barretenberg cryptographic library, providing access to advanced
cryptographic functions for iOS and macOS applications.

## Overview

BBSwift is a Swift wrapper around the [Barretenberg](https://github.com/zkpassport/aztec-packages)
cryptographic library, offering:

- **AES Encryption/Decryption** - AES-128-CBC with PKCS#7 padding
- **Blake2s Hashing** - Fast cryptographic hash function
- **ECDSA Signatures** - Support for both secp256k1 and secp256r1 curves
- **Grumpkin Curve Operations** - Point arithmetic and scalar operations
- **Pedersen Commitments/Hashes** - Zero-knowledge friendly hash functions
- **Poseidon2 Hashing** - ZK-SNARK optimized hash function
- **Schnorr Signatures** - Including multisig support
- **ACIR Support** - Limited support for verification key operations

## Requirements

- **iOS 18.0+** or **macOS 15.0+**
- **Swift 6.0+**
- **Xcode 16.0+**

## Installation

BBSwift supports two build modes:

- **Production Mode** (default): Uses pre-built XCFramework binaries
- **Development Mode**: Builds from local Rust source for active development

### Production Mode (Recommended for End Users)

Add BBSwift to your project using Swift Package Manager:

```swift
dependencies: [
    .package(url: "https://github.com/your-repo/bb-swift.git", from: "1.0.0")
]
```

This will automatically download and use the pre-built XCFramework binary. No additional setup
required.

### Development Mode (For Library Development)

If you're actively developing the BBSwift library or need to modify the Rust bindings:

1. **Clone the repository**:

   ```bash
   git clone https://github.com/your-repo/bb-swift.git
   cd bb-swift
   ```

2. **Set the development environment variable**:

   ```bash
   export BBSWIFT_USE_LOCAL_BUILD=1
   ```

3. **Build the Rust library**:

   ```bash
   # Install Rust target for macOS
   rustup target add aarch64-apple-darwin

   # Navigate to Rust directory and build
   cd Rust
   MACOSX_DEPLOYMENT_TARGET=15.0 cargo build --release --target aarch64-apple-darwin

   # Copy the built library
   cp target/aarch64-apple-darwin/release/libbbswift.a ../lib/

   # Copy generated headers
   cp target/aarch64-apple-darwin/release/build/bbswift-*/out/SwiftBridgeCore.h ../Swift/Sources/BBSwiftLib/include/
   cp target/aarch64-apple-darwin/release/build/bbswift-*/out/SwiftBridge.h ../Swift/Sources/BBSwiftLib/include/
   ```

4. **Run tests**:
   ```bash
   cd ..
   swift test
   ```

### Switching Between Modes

You can switch between production and development modes by setting or unsetting the environment
variable:

```bash
# Switch to development mode
export BBSWIFT_USE_LOCAL_BUILD=1
swift build

# Switch to production mode (unset the variable)
unset BBSWIFT_USE_LOCAL_BUILD
swift build
```

### Xcode Integration

For Xcode projects using development mode:

1. In your Xcode project, go to **Build Settings**
2. Find **User-Defined** section
3. Add a new setting: `BBSWIFT_USE_LOCAL_BUILD = 1`
4. Or add to your scheme's environment variables

## Publishing for Production

To create and publish the XCFramework binary for production use:

### 1. Build XCFramework

```bash
# Build for multiple architectures
./Scripts/build-xcframework.sh
```

### 2. Create GitHub Release

1. Create a new release on GitHub
2. Upload the generated `BBSwift.xcframework.zip`
3. Note the download URL and calculate the checksum:

```bash
swift package compute-checksum BBSwift.xcframework.zip
```

### 3. Update Package.swift

Update the binary target in `Package.swift` with the real URL and checksum:

```swift
.binaryTarget(
    name: "BBSwiftFramework",
    url: "https://github.com/your-repo/bb-swift/releases/download/v1.0.0/BBSwift.xcframework.zip",
    checksum: "actual_checksum_here"
)
```

> **Note**: The current binary target URL is a placeholder. You'll need to build and publish the
> XCFramework to use production mode.

## Building from Source

```bash
# Clean previous builds
make clean

# Build the Rust library and Swift framework
make build

# Create the XCFramework
make framework
```

## Usage

### Basic Hashing

```swift
import BBSwift

// Blake2s hashing
let data = "Hello, World!".data(using: .utf8)!
let hash = BBSwift.blake2s(data: data)
print("Hash: \(BBSwift.dataToHex(hash))")

// Pedersen hash
let fieldData = Data(repeating: 0x01, count: 64) // 2 field elements
let pedersenHash = BBSwift.pedersenHash(inputs: fieldData)
```

### ECDSA Operations

```swift
// Generate key pair
let privateKey = Data(repeating: 0x01, count: 32)
guard let publicKey = BBSwift.ecdsaComputePublicKey(privateKey: privateKey) else {
    fatalError("Failed to compute public key")
}

// Sign message
let message = "Hello, BBSwift!".data(using: .utf8)!
guard let signature = BBSwift.ecdsaConstructSignature(message: message, privateKey: privateKey) else {
    fatalError("Failed to create signature")
}

// Verify signature
let sigR = signature.prefix(32)
let sigS = signature.dropFirst(32).prefix(32)
let sigV = signature[64]

let isValid = BBSwift.ecdsaVerifySignature(
    message: message,
    publicKey: publicKey,
    sigR: Data(sigR),
    sigS: Data(sigS),
    sigV: sigV
)
```

### AES Encryption

```swift
// Encrypt data
let plaintext = "Secret message".data(using: .utf8)!
let key = Data(repeating: 0x42, count: 16)
let iv = Data(repeating: 0x24, count: 16)

guard let encrypted = BBSwift.aesEncrypt(data: plaintext, iv: iv, key: key) else {
    fatalError("Encryption failed")
}

// Decrypt data
guard let decrypted = BBSwift.aesDecrypt(data: encrypted, iv: iv, key: key) else {
    fatalError("Decryption failed")
}

let decryptedString = String(data: decrypted, encoding: .utf8)!
```

### Grumpkin Curve Operations

```swift
// Generate random scalar
let scalar = BBSwift.grumpkinGetRandomScalar()

// Point operations (requires valid curve points)
let pointA = Data(repeating: 0x01, count: 64)
let pointB = Data(repeating: 0x02, count: 64)

if let sum = BBSwift.grumpkinAdd(pointA: pointA, pointB: pointB) {
    print("Point addition successful")
}

if let product = BBSwift.grumpkinMultiply(point: pointA, scalar: scalar) {
    print("Scalar multiplication successful")
}
```

### Schnorr Signatures

```swift
// Generate Schnorr key pair
let privateKey = Data(repeating: 0x01, count: 32)
guard let publicKey = BBSwift.schnorrComputePublicKey(privateKey: privateKey) else {
    fatalError("Failed to compute Schnorr public key")
}

// Create signature
let message = "Schnorr message".data(using: .utf8)!
guard let signature = BBSwift.schnorrConstructSignature(message: message, privateKey: privateKey) else {
    fatalError("Failed to create Schnorr signature")
}

// Verify signature
let sigS = signature.prefix(32)
let sigE = signature.suffix(32)

let isValid = BBSwift.schnorrVerifySignature(
    message: message,
    publicKey: publicKey,
    sigS: Data(sigS),
    sigE: Data(sigE)
)
```

### Utility Functions

```swift
// Convert hex string to field element
let hexString = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
guard let fieldData = BBSwift.fieldFromHex(hexString) else {
    fatalError("Invalid hex string")
}

// Convert data to hex
let hexResult = BBSwift.dataToHex(fieldData)

// Work with curve points
let x = Data(repeating: 0x01, count: 32)
let y = Data(repeating: 0x02, count: 32)

guard let point = BBSwift.pointFromCoordinates(x: x, y: y) else {
    fatalError("Failed to create point")
}

guard let coordinates = BBSwift.coordinatesFromPoint(point) else {
    fatalError("Failed to extract coordinates")
}
```

## Supported Functions

### ACIR

- `acirVkAsFieldsMegaHonk(vkData:)` - Convert verification key to fields

### AES

- `aesEncrypt(data:iv:key:)` - AES-128-CBC encryption
- `aesDecrypt(data:iv:key:)` - AES-128-CBC decryption

### Blake2s

- `blake2s(data:)` - Blake2s hash function
- `blake2sToField(data:)` - Blake2s hash to field element

### ECDSA (secp256k1)

- `ecdsaComputePublicKey(privateKey:)` - Compute public key
- `ecdsaConstructSignature(message:privateKey:)` - Create signature
- `ecdsaRecoverPublicKey(message:sigR:sigS:sigV:)` - Recover public key from signature
- `ecdsaVerifySignature(message:publicKey:sigR:sigS:sigV:)` - Verify signature

### ECDSA (secp256r1)

- `ecdsaR1ComputePublicKey(privateKey:)` - Compute public key
- `ecdsaR1ConstructSignature(message:privateKey:)` - Create signature
- `ecdsaR1RecoverPublicKey(message:sigR:sigS:sigV:)` - Recover public key from signature
- `ecdsaR1VerifySignature(message:publicKey:sigR:sigS:sigV:)` - Verify signature

### Grumpkin Curve

- `grumpkinMultiply(point:scalar:)` - Scalar multiplication
- `grumpkinAdd(pointA:pointB:)` - Point addition
- `grumpkinBatchMultiply(points:scalar:numPoints:)` - Batch scalar multiplication
- `grumpkinGetRandomScalar()` - Generate random scalar
- `grumpkinReduce512Buffer(input:)` - Reduce 512-bit buffer

### Pedersen

- `pedersenCommit(inputs:hashIndex:)` - Pedersen commitment
- `pedersenHash(inputs:hashIndex:)` - Pedersen hash
- `pedersenHashes(inputs:hashIndex:)` - Hash multiple pairs
- `pedersenHashBuffer(inputs:hashIndex:)` - Hash raw buffer

### Poseidon2

- `poseidon2Hash(inputs:)` - Poseidon2 hash
- `poseidon2Hashes(inputs:)` - Hash multiple pairs
- `poseidon2Permutation(inputs:)` - Poseidon2 permutation

### Schnorr

- `schnorrComputePublicKey(privateKey:)` - Compute public key
- `schnorrConstructSignature(message:privateKey:)` - Create signature
- `schnorrVerifySignature(message:publicKey:sigS:sigE:)` - Verify signature
- `schnorrCreateMultisigPublicKey(publicKey:)` - Create multisig public key

## Error Handling

BBSwift functions return `nil` for invalid inputs or when operations fail. Always check return
values:

```swift
guard let result = BBSwift.someFunction(input: data) else {
    // Handle error case
    print("Operation failed")
    return
}
// Use result safely
```

## Testing

Run the test suite to verify functionality:

```bash
swift test
```

The test suite covers:

- All cryptographic functions
- Error handling for invalid inputs
- Utility function behavior
- Edge cases and boundary conditions

## Architecture

BBSwift consists of three main layers:

1. **Rust Core** (`bb_rs`) - The underlying Barretenberg cryptographic library
2. **Swift Bridge** - Generated by `swift-bridge` for Rust-Swift interoperability
3. **Swift API** - High-level Swift wrapper providing clean, safe APIs

## Dependencies

- **bb_rs**: Barretenberg cryptographic library from
  [zkpassport/aztec-packages](https://github.com/zkpassport/aztec-packages.git)
- **swift-bridge**: Rust-Swift interoperability layer
- **thiserror**: Rust error handling
- **tracing**: Rust logging framework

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

## License

This project is licensed under the Apache License 2.0. See the LICENSE file for details.

## Support

For issues and questions:

- Open an issue on GitHub
- Check the test suite for usage examples
- Review the inline documentation

## Version History

### 1.0.0-nightly.20250723

- Initial release with comprehensive Barretenberg bindings
- Support for all major cryptographic primitives
- Swift 6.0 compatibility
- iOS 18.0+ and macOS 15.0+ support
