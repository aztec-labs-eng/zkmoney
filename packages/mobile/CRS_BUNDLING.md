# CRS Bundling Strategy

## Overview

The mobile wallet bundles CRS (Common Reference String) files locally to eliminate 4.5+ seconds of
network download time on first run. This document explains how it works and how to set it up.

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         CRS Loading Flow                         │
└─────────────────────────────────────────────────────────────────┘

1. Try to load from iOS app bundle (FAST - ~100ms)
   ├─ Check for bn254.local in app Resources
   ├─ Check for grumpkin.local in app Resources
   └─ If found, deserialize and init SRS natively

2. Fall back to cached filesystem (MEDIUM - ~300ms)
   ├─ Check LibraryDirectory/aztec-crs/
   └─ If found, load and init

3. Fall back to network download (SLOW - ~4.5s)
   ├─ Download from https://crs.aztec.network/
   ├─ Cache to filesystem for next time
   └─ Init SRS

Bundle-first strategy eliminates Step 3 on first run!
```

## Implementation Details

### 1. CRS Download Script

Location: `packages/mobile/scripts/download-crs.sh`

This script:

- Downloads CRS data from Aztec CDN
- Serializes as bincode `.local` files
- Saves to `wallet-mobile/ios/` for Xcode bundling

### 2. Rust Deserialization

Location: `packages/mobile/bb-swift/Rust/src/local_srs.rs`

Functions:

- `srs_init_srs_from_bundle_swift()` - Load BN254 from bundle
- `srs_init_grumpkin_srs_from_bundle_swift()` - Load Grumpkin from bundle

These read `.local` files, deserialize using `bincode`, and initialize `bb_rs` directly.

### 3. TypeScript CRS Classes

Location: `packages/mobile/bb-rn.js/src/crs/rn/cached_net_crs.ts`

Classes:

- `CachedNetCrs` - BN254 CRS loader
- `CachedNetGrumpkinCrs` - Grumpkin CRS loader

Both classes:

1. Try `tryLoadFromBundle()` first (calls native Rust)
2. Fall back to network download if bundle not found

### 4. API Binding

Location: `packages/mobile/bb-rn.js/src/barretenberg_api/native.ts`

Methods:

- `srsInitSrsFromBundle(path, numPoints)` - BN254 bundle init
- `srsInitGrumpkinSrsFromBundle(path, numPoints)` - Grumpkin bundle init

These call the Swift-bridged Rust functions via the native bridge.

## Setup Instructions

### Step 1: Download CRS Files

```bash
cd packages/mobile/scripts
./download-crs.sh
```

This creates:

- `../wallet-mobile/ios/bn254.local` (~67 MB)
- `../wallet-mobile/ios/grumpkin.local` (~4 MB)

### Step 2: Add Files to Xcode

1. Open Xcode workspace:

   ```bash
   open packages/mobile/wallet-mobile/ios/walletmobile.xcworkspace
   ```

2. In Xcode:
   - Right-click on `walletmobile` project (root level)
   - Select "Add Files to wallet-mobile"
   - Navigate to `packages/mobile/wallet-mobile/ios/`
   - Select `bn254.local` and `grumpkin.local`
   - **IMPORTANT**: Uncheck "Copy items if needed"
   - **IMPORTANT**: Check "Add to targets: walletmobile"
   - Click "Add"

3. Verify in Xcode:
   - Select `walletmobile` target
   - Go to "Build Phases" tab
   - Expand "Copy Bundle Resources"
   - You should see `bn254.local` and `grumpkin.local` listed

### Step 3: Rebuild

```bash
cd packages/mobile/wallet-mobile/ios
pod install  # If needed
cd ..
# Then rebuild in Xcode or via React Native CLI
```

## Verification

After setup, check the logs when proving:

### Without Bundle (Network Download)

```
[CachedNetCrs] 📦 No bundled CRS found at .../bn254.local
[CachedNetCrs] 📥 Falling back to network download...
[CachedNetCrs] Downloading BN254 G1 (1048576 points)...
[Perf][CRS][RN] BN254 G1 download ms=4559
```

### With Bundle (Local Load) ✅

```
[CachedNetCrs] 🚀 Loading BN254 SRS from bundle (FAST!)...
[local_srs] Loading BN254 SRS from bundle: .../bn254.local
[local_srs] Loaded BN254 SRS: 1048576 points (64.00 MB G1, 128 bytes G2)
[local_srs] ✅ BN254 SRS initialized from bundle
[CachedNetCrs] ✅ Bundle load complete in 103ms (vs ~4500ms network download!)
[Perf][CRS][RN] BN254 init (BUNDLE): 103ms 🚀
```

## Performance Comparison

| Strategy            | BN254 Load | Grumpkin Load | Total     | Improvement |
| ------------------- | ---------- | ------------- | --------- | ----------- |
| Network (first run) | 4,559ms    | 300ms         | 4,859ms   | -           |
| Network (cached)    | 3,200ms    | 150ms         | 3,350ms   | -31%        |
| Bundle (fast!)      | 103ms      | 20ms          | **123ms** | **-97%** 🚀 |

## File Size Impact

Bundling adds ~71 MB to the app:

- BN254: ~67 MB
- Grumpkin: ~4 MB

This is acceptable because:

- Eliminates network dependency (works offline)
- Saves 4.8 seconds on first run
- Modern phones have plenty of storage

## Maintenance

### When to Re-download

Only re-run `download-crs.sh` if:

- Circuit sizes grow (e.g., need more than 2^20 points)
- Aztec updates CRS format
- Files become corrupted

### Git Strategy

- `.local` files are gitignored (too large for repo)
- Xcode project file (`.xcodeproj`) includes references
- Developers run `download-crs.sh` once locally
- CI/CD can cache these files or download on demand

## Troubleshooting

### "No bundled CRS found"

Check:

1. Files exist: `ls -lh packages/mobile/wallet-mobile/ios/*.local`
2. Xcode includes them: Check "Copy Bundle Resources" build phase
3. Clean and rebuild Xcode project

### "Failed to load from bundle"

Check:

1. File paths are correct (use `${RNFS.MainBundlePath}/bn254.local`)
2. Rust bincode deserialization works (check Rust build logs)
3. Files aren't corrupted (re-run `download-crs.sh`)

### Build Errors

If the Rust library fails to compile after adding `local_srs` module:

1. Clean Rust build: `rm -rf packages/mobile/bb-swift/Rust/target`
2. Rebuild framework: `cd packages/mobile/bb-swift/Scripts && ./create-framework.sh`
3. Clean Xcode derived data: `rm -rf ~/Library/Developer/Xcode/DerivedData/walletmobile-*`
4. Rebuild app

## Future Improvements

Potential optimizations:

- On-demand download: Only bundle for production builds
- Compressed bundles: gzip `.local` files, decompress at runtime
- Partial CRS: Bundle smaller subset, download rest if needed
- Platform-specific: Different sizes for iOS vs Android
