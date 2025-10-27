# CRS Download and Initialization Implementation

This document describes the CRS (Common Reference String) download and caching system implemented
for React Native mobile proving.

## Overview

The Barretenberg proving system requires cryptographic parameters called CRS/SRS (Structured
Reference String) to generate zero-knowledge proofs. These files are large (hundreds of MBs) and
need to be downloaded from Aztec's CDN and cached locally.

## Implementation

### 1. CRS Downloader with Filesystem Caching (`bb-rn.js/src/crs/rn/`)

We created React Native-specific CRS classes that:

- Download CRS files from Aztec's CDN using `react-native-fs`
- Cache files to the iOS Library directory for persistence
- Check file sizes before re-downloading
- Support progress callbacks for UX

**Files Created:**

- `bb-rn.js/src/crs/rn/cached_net_crs.ts` - Main implementation
- `bb-rn.js/src/crs/rn/index.ts` - Exports
- `bb-rn.js/src/types/react-native-fs.d.ts` - Type declarations for react-native-fs

**Key Classes:**

```typescript
export class CachedNetCrs {
  static async new(numPoints: number, onProgress?: ProgressCallback)
  getG1Data(): Uint8Array
  getG2Data(): Uint8Array
}

export class CachedNetGrumpkinCrs {
  static async new(numPoints: number, onProgress?: ProgressCallback)
  getG1Data(): Uint8Array
}
```

### 2. CRS Sources

- **BN254 G1**: `https://crs.aztec.network/g1.dat` (64 bytes per point)
- **BN254 G2**: `https://crs.aztec.network/g2.dat` (fixed 128 bytes)
- **Grumpkin G1**: `https://crs.aztec.network/grumpkin_g1.dat` (64 bytes per point)

### 3. Integration with BBRNPrivateKernelProver

Updated `bb-prover/src/prover/client/rn/bb_rn_private_kernel_prover.ts`:

```typescript
private async ensureCRSInitialized(onProgress?: ProgressCallback): Promise<void> {
  // Download/load BN254 CRS (2^20 = 1M points, ~262 MB)
  const crs = await Crs.new(2 ** 20, onProgress)
  await this.api.srsInitSrs(
    crs.getG1Data(),
    2 ** 20,
    crs.getG2Data(),
  )

  // Download/load Grumpkin CRS (2^16 = 65K points, ~4 MB)
  const grumpkinCrs = await GrumpkinCrs.new(2 ** 16, onProgress)
  await this.api.srsInitGrumpkinSrs(
    grumpkinCrs.getG1Data(),
    2 ** 16,
  )

  this.crsInitialized = true
}
```

This method is called automatically before the first proof generation.

### 4. Native Layer Integration

**Added SRS Initialization to bb_rs:**

Updated `/aztec-packages/barretenberg/bb_rs/src/barretenberg_api/srs.rs`:

```rust
pub unsafe fn init_srs(points_buf: &[u8], num_points: u32, g2_point_buf: &[u8]) {
    bindgen::srs_init_srs(
        points_buf.as_ptr(),
        &num_points.to_be(),
        g2_point_buf.as_ptr(),
    );
}

pub unsafe fn init_grumpkin_srs(points_buf: &[u8], num_points: u32) {
    bindgen::srs_init_grumpkin_srs(
        points_buf.as_ptr(),
        &num_points.to_be(),
    );
}
```

**Added Swift Bridge Functions to bb-swift:**

Updated `packages/mobile/bb-swift/Rust/src/lib.rs`:

- Added import: `use bb_rs::barretenberg_api::srs::{init_srs, init_grumpkin_srs}`
- Added FFI declarations in the `mod ffi` block
- Added wrapper implementations:

```rust
pub fn srs_init_srs_swift(points_buf: &[u8], num_points: u32, g2_point_buf: &[u8]) {
    unsafe {
        init_srs(points_buf, num_points, g2_point_buf);
    }
}

pub fn srs_init_grumpkin_srs_swift(points_buf: &[u8], num_points: u32) {
    unsafe {
        init_grumpkin_srs(points_buf, num_points);
    }
}
```

These functions are automatically exposed to Swift via swift-bridge codegen and become available as:

- `srs_init_srs_swift(_ points_buf: UnsafeBufferPointer<UInt8>, _ num_points: UInt32, _ g2_point_buf: UnsafeBufferPointer<UInt8>)`
- `srs_init_grumpkin_srs_swift(_ points_buf: UnsafeBufferPointer<UInt8>, _ num_points: UInt32)`

### 5. Dependencies Added

- `react-native-fs`: For filesystem operations (download, read, write, check existence)
- Custom TypeScript declarations for `react-native-fs` (as the package doesn't ship with types)

### 6. Cache Location

CRS files are stored in:

```
${RNFS.LibraryDirectoryPath}/aztec-crs/
```

On iOS, this maps to:

```
<App Container>/Library/aztec-crs/
```

Files are named with their size to allow multiple versions:

- `bn254_g1_1048576.dat` (BN254 G1 for 2^20 points)
- `bn254_g2.dat` (BN254 G2, fixed size)
- `grumpkin_g1_65536.dat` (Grumpkin G1 for 2^16 points)

### 7. Architecture Pattern

The implementation follows the existing Aztec architecture:

```
crs/
├── net_crs.ts          # Upstream fetch-based implementation (commented out)
├── browser/            # IndexedDB-based caching for web
│   ├── cached_net_crs.ts
│   └── index.ts
├── node/               # Node.js filesystem-based caching
│   └── index.ts
└── rn/                 # ✨ NEW: React Native filesystem-based caching
    ├── cached_net_crs.ts
    └── index.ts
```

This mirrors the browser implementation but uses `react-native-fs` instead of `idb-keyval`.

## Usage

### Automatic Initialization

CRS initialization happens automatically on the first call to `createClientIvcProof()`:

```typescript
const prover = new BBRNPrivateKernelProver(simulator)
const proof = await prover.createClientIvcProof(executionSteps)
// CRS is downloaded/cached automatically before proving
```

### With Progress Callback

To show download progress in UI:

```typescript
const onProgress = (downloaded: number, total: number, phase: string) => {
  console.log(`${phase}: ${((downloaded / total) * 100).toFixed(1)}%`)
}

// Pass callback to prover initialization
await prover.ensureCRSInitialized(onProgress)
```

## Performance Characteristics

### First Run (Cold Cache)

- Downloads ~266 MB total (262 MB BN254 + 4 MB Grumpkin)
- Takes 30-120 seconds depending on network speed
- Files are written to persistent storage

### Subsequent Runs (Warm Cache)

- Loads ~266 MB from disk
- Takes 1-3 seconds
- No network required

### File Size Verification

- Before downloading, checks if cached files exist and have correct sizes
- Re-downloads if size mismatch detected
- Ensures cache integrity

## Testing

To test the implementation:

```typescript
// In your React Native app
import { Crs, GrumpkinCrs } from "bb-rn.js"

// Test BN254 CRS download
const crs = await Crs.new(2 ** 20, (downloaded, total, phase) => {
  console.log(`${phase}: ${downloaded}/${total} bytes`)
})

// Test Grumpkin CRS download
const grumpkinCrs = await GrumpkinCrs.new(2 ** 16)

console.log("BN254 G1 size:", crs.getG1Data().length)
console.log("BN254 G2 size:", crs.getG2Data().length)
console.log("Grumpkin G1 size:", grumpkinCrs.getG1Data().length)
```

## Future Improvements

### Dynamic Size Computation

Currently uses fixed sizes (2^20 for BN254, 2^16 for Grumpkin). Could be enhanced to:

1. Analyze circuit bytecode with `acirGetCircuitSizes()`
2. Compute required SRS size dynamically
3. Download only what's needed for the specific circuits

### Progressive Download

For very large circuits, could implement:

1. Download minimal size first
2. Start proving with partial CRS
3. Download additional points in background if needed

### Cache Management

Could add:

- Cache size limits
- LRU eviction policy
- Manual cache clearing API
- Cache info/statistics API

## Troubleshooting

### CRS Download Fails

- Check network connectivity
- Verify Aztec CDN is accessible: `https://crs.aztec.network/`
- Check device has sufficient storage (need ~300 MB free)

### Cache Directory Issues

- iOS: Check app has write permissions to Library directory
- Check available disk space
- Try clearing cache and re-downloading

### TypeScript Compilation Issues

- Ensure `react-native-fs` is installed: `pnpm add react-native-fs`
- Check `src/types/react-native-fs.d.ts` exists
- Rebuild with `pnpm build`

## References

- [Noir RN Starter SRS Implementation](https://github.com/madztheo/noir-react-native-starter)
- [Aztec Barretenberg CRS](https://github.com/AztecProtocol/aztec-packages/tree/master/barretenberg/ts/src/crs)
- [React Native FS](https://github.com/itinance/react-native-fs)
