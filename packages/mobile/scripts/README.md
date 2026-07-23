# Mobile Scripts

## CRS Download Script

### Purpose

The `download-crs.sh` script downloads cryptographic reference strings (CRS) and packages them as
`.local` files for bundling with the mobile app. This eliminates network download time on first run
(~4.5 seconds saved!).

### Usage

```bash
cd packages/mobile/scripts
./download-crs.sh
```

### What It Does

1. Downloads BN254 CRS (2^20 = 1,048,576 points, ~67 MB)
2. Downloads both Grumpkin CRS point sets (2^16+1 = 65,537 points, ~4 MB each): v2 for the current
   bb, v1 for the frozen v4 generation
3. Serializes them as bincode `.local` files
4. Saves to `../wallet-mobile/ios/`:
   - `bn254.local`
   - `grumpkin.local` (v2)
   - `grumpkin-v1.local`

### After Running

You must add the `.local` files to your Xcode project:

1. Open Xcode project: `packages/mobile/wallet-mobile/ios/walletmobile.xcworkspace`
2. Right-click on the `walletmobile` project (root level)
3. Select "Add Files to wallet-mobile"
4. Navigate to `packages/mobile/wallet-mobile/ios/`
5. Select `bn254.local`, `grumpkin.local` and `grumpkin-v1.local`
6. **IMPORTANT**: Uncheck "Copy items if needed" (use reference only)
7. **IMPORTANT**: Check "Add to targets: walletmobile"
8. Click "Add"

The files will now be bundled in your app's Resources.

### When to Re-run

Only re-run this script if:

- CRS size requirements change (e.g., circuits grow larger)
- Aztec updates the CRS format
- Files become corrupted

For normal development, run once and commit the Xcode project reference (but not the `.local` files
themselves).

### Performance Impact

**Without bundling (network download):**

- BN254: ~4,500ms download
- Grumpkin: ~300ms download
- **Total: ~4,800ms**

**With bundling (local load):**

- BN254: ~100ms load
- Grumpkin: ~20ms load
- **Total: ~120ms (40x faster!)**

### File Size

Bundling adds ~75 MB to the app size, which is acceptable for the UX improvement of eliminating
network dependency and 4.8 seconds of startup time.

## Other Scripts

(Add documentation for other scripts as needed)
