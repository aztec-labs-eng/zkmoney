# NoircAbiRN Build Notes

## Summary

Successfully created `@obsidion/noirc_abi_rn` - a native React Native module that replaces the
WASM-based `@aztec/noir-noirc_abi` package for mobile platforms.

## Build Status

✅ **All tasks completed successfully**

- Rust FFI implementation with JSON I/O
- iOS native module with Swift bridge
- XCFramework built for iOS device and simulator
- TypeScript wrapper with API parity
- Workspace integration (pnpm overrides, Metro alias)
- Pod installation successful

## Issues Resolved

### 1. Rust Compilation Errors

**Problem**: Initial Rust code had type mismatches and moved value errors.

**Solutions**:

- Fixed `ErrorSelector` type mismatch by parsing the string selector to `u64` and creating an
  `ErrorSelector` instance
- Fixed moved value errors by cloning strings before moving them into closures
- Added missing dependencies: `num-bigint`, `num-traits`, `toml`
- Added `bn254` feature flags to `noirc_abi` and `acvm` dependencies

### 2. Missing Rust Dependencies

**Problem**: `Cargo.toml` was missing several dependencies required by `noirc_abi`.

**Solution**: Added all required dependencies from the Noir workspace:

```toml
num-bigint = "0.4"
num-traits = "0.2"
toml = "0.8"
```

### 3. Cargo Build Script Issues

**Problem**: The build script using `eval` was failing to resolve git dependencies, even though
direct `cargo build` commands worked fine.

**Root Cause**: The `eval` command was interfering with environment variable expansion and git
dependency resolution.

**Solution**: Replaced the `eval` approach with direct cargo execution:

```bash
# Before (failed):
eval "$DEPLOYMENT_TARGET_VAR=$DEPLOYMENT_TARGET_VALUE cargo build ..."

# After (works):
cd "$RUST_DIR"
export "$DEPLOYMENT_TARGET_VAR"="$DEPLOYMENT_TARGET_VALUE"
cargo build ...
cd - > /dev/null
```

### 4. sccache Interference

**Problem**: sccache was causing issues with git dependency resolution.

**Solution**: Temporarily disabled sccache in the build script. This can be re-enabled once the
dependency resolution issues are fully understood.

## Build Commands

### Build Native Module

```bash
cd packages/mobile/noirc_abi_rn

# Build for iOS Simulator
./Scripts/build-noirc-abi-dev-cache.sh ios_sim

# Build for iOS Device (creates XCFramework)
./Scripts/build-noirc-abi-dev-cache.sh ios
```

### Build TypeScript

```bash
cd packages/mobile/noirc_abi_rn
pnpm build
```

### Install Dependencies & Pods

```bash
cd packages/mobile
pnpm install

cd wallet-mobile/ios
pod install
```

## File Structure

```
packages/mobile/noirc_abi_rn/
├── native/rust/          # Rust FFI implementation
│   ├── src/lib.rs       # Main FFI functions
│   ├── Cargo.toml       # Dependencies
│   └── include/         # C headers
├── ios/                  # Swift/Objective-C bridge
│   ├── NoircAbiNative.swift
│   ├── NoircAbiNative.m
│   └── NoircAbiNative.h
├── src/                  # TypeScript wrapper
│   └── index.ts
├── dest/                 # Compiled TypeScript
├── XCFrameworks/         # Built XCFramework
│   └── NoircAbiRN.xcframework/
├── Scripts/              # Build scripts
│   └── build-noirc-abi-dev-cache.sh
├── package.json
├── noirc-abi-rn.podspec
└── README.md
```

## Integration Points

### 1. Workspace Configuration

- Added to `packages/mobile/pnpm-workspace.yaml`
- pnpm override in `packages/mobile/package.json`:
  ```json
  "@aztec/noir-noirc_abi": "workspace:../noirc_abi_rn"
  ```

### 2. Metro Configuration

- Alias in `wallet-mobile/metro.config.js`:
  ```javascript
  "@aztec/noir-noirc_abi": path.resolve(__dirname, "../noirc_abi_rn/dest/index.js")
  ```
- Removed mock from `metroResolvers/nodePolyfills.js`

### 3. Podfile

- Added `pod 'noirc-abi-rn', :path => '../../noirc_abi_rn'`
- Pre-install hook builds XCFramework if missing
- Post-install sets Swift 6.0 for the module

## API Implementation

The module implements the following functions from `@aztec/noir-noirc_abi`:

- `serializeWitness(witnessMap: WitnessMap): Uint8Array`
- `abiEncode(abi: Abi, inputs: InputMap, returnValue?: InputValue): WitnessMap`
- `abiDecode(abi: Abi, witnessMap: WitnessMap): DecodedReturn`
- `abiDecodeError(abi: Abi, errorPayload: RawAssertionPayload): string`

All functions use JSON string serialization for data transfer between JavaScript and Rust,
consistent with the `acvm_rn_js` approach.

## Next Steps

1. **Testing**: Run the iOS app and verify that the noirc_abi functions are called correctly
2. **Android**: Implement Android native module (deferred for now)
3. **sccache**: Investigate and fix the sccache issues for faster rebuilds
4. **Optimization**: Profile and optimize the JSON serialization overhead if needed

## Notes

- The Noir repository is pinned to commit `5b65f9637e85a4177692c3190cb35ea678fb15e9`
- All dependencies are fetched from the Noir monorepo via git
- The module uses Swift 6.0 for consistency with other native modules
- Debug builds are used for simulator, release builds for device
