# BBSwift Performance Optimization Guide

This document describes advanced performance optimizations for BBSwift on iOS. These are
**optional** optimizations that trade longer compile times for better runtime performance.

## Current Performance Status

✅ **Already Enabled:**

- Release mode with `-O3` optimization
- Multithreading (custom thread pool)
- DISABLE_AZTEC_VM (skips VM2 compilation)
- DISABLE_TESTING (faster compilation)
- **Link-Time Optimization (LTO)** - Added October 28, 2025 ✨

## Advanced Optimizations

### 1. Link-Time Optimization (LTO) 🚀

**Expected Gain:** 5-15% faster runtime  
**Trade-off:** 2-3x slower compile time  
**Difficulty:** Easy

#### What it does

Enables whole-program optimization across compilation units, allowing better inlining and dead code
elimination.

#### How to enable

✅ **ENABLED** - Already configured in `bb_rs/build.rs` lines 158-162:

```rust
// Performance optimizations (Release mode only)
if cmake_build_type == "Release" {
    config.configure_arg("-DCMAKE_INTERPROCEDURAL_OPTIMIZATION=ON");
    println!("cargo:warning=🚀 Performance optimizations enabled: LTO");
}
```

This automatically enables LTO for all iOS release builds.

---

### 2. ARM NEON Vectorization 💨

**Expected Gain:** 10-20% faster for vector operations  
**Trade-off:** Minimal (~5% longer compile)  
**Difficulty:** Easy

#### What it does

Enables SIMD (Single Instruction Multiple Data) vectorization using ARM NEON instructions for
parallel operations.

#### How to enable

Add to `bb_rs/build.rs` around line 150 in the iOS section:

```rust
config
    .generator("Ninja")
    .configure_arg(format!("-DCMAKE_BUILD_TYPE={}", cmake_build_type))
    .configure_arg("-DPLATFORM=OS64")
    .configure_arg("-DDEPLOYMENT_TARGET=15.1")
    .configure_arg("--toolchain=../bb_rs/ios.toolchain.cmake")
    .configure_arg("-DTRACY_ENABLE=OFF")
    .configure_arg("-DCMAKE_CXX_FLAGS=-ftree-vectorize");  // <-- ADD THIS LINE
```

**Note:** You can also add `-ffast-math` for additional speed, but it may slightly affect numerical
precision:

```rust
.configure_arg("-DCMAKE_CXX_FLAGS=-ftree-vectorize -ffast-math")
```

---

### 3. Profile-Guided Optimization (PGO) 📊

**Expected Gain:** 10-30% faster for your specific workload  
**Trade-off:** Complex two-pass build process  
**Difficulty:** Advanced

#### What it does

Uses real runtime data from your app to guide optimization decisions. The compiler focuses on hot
paths.

#### How to enable

**Step 1: Build with instrumentation**

```bash
cd bb-swift

# Set profile generation flags
export RUSTFLAGS="-C profile-generate=/tmp/bbswift-pgo-data"
export CXXFLAGS="-fprofile-generate=/tmp/bbswift-pgo-data"

# Build
./Scripts/build-dev-cache.sh ios_sim
```

**Step 2: Run typical proofs to collect profile data**

```bash
# Run your app and execute typical proof generation operations
# The more representative your test workload, the better the optimization
# Profile data will be written to /tmp/bbswift-pgo-data/

# Example: Run at least 3-5 different proof types if possible
```

**Step 3: Rebuild with profile data**

```bash
# Clean build directory
rm -rf Rust/target/

# Set profile use flags
export RUSTFLAGS="-C profile-use=/tmp/bbswift-pgo-data -C llvm-args=-pgo-warn-missing-function"
export CXXFLAGS="-fprofile-use=/tmp/bbswift-pgo-data"

# Rebuild
./Scripts/build-dev-cache.sh ios_sim
```

**Step 4: Clean up**

```bash
rm -rf /tmp/bbswift-pgo-data
unset RUSTFLAGS CXXFLAGS
```

---

## Recommended Combinations

### For Development

```bash
# Keep current setup - fast compile, good performance
# No changes needed
```

### For Testing Performance Improvements

```bash
# Try LTO + Vectorization first (easiest wins)
# Modify build.rs as shown in sections 1 & 2 above
./Scripts/build-dev-cache.sh ios_sim
```

### For Production (Maximum Performance)

```bash
# Enable all optimizations:
# 1. Modify build.rs with LTO + Vectorization flags
# 2. Run PGO process (sections 1, 2, 3)
# Expected: 20-40% total improvement
# Compile time: ~3-5x longer (one-time cost)
```

---

## Measuring Impact

After enabling optimizations, use the built-in performance monitoring:

```swift
// In your app
BBSwift.printSystemDiagnostics()

// Run proof generation - timing is automatic
let result = BBSwift.acirProveAztecClient(ivcInputsBuf: data)

// Check logs for:
// "⏱️ Proof generation completed in X.XX seconds"
// "✅ Performance: GOOD - Multithreading appears to be working!"
```

**Baseline (current):**

- Debug + no MT: 30 minutes
- Release + MT: ~30-90 seconds

**With full optimizations:**

- Release + MT + LTO + Vectorization + PGO: ~20-50 seconds
- Total improvement: 40-60% faster

---

## Troubleshooting

### LTO Causes Linker Errors

```bash
# Try thin LTO instead of full LTO
.configure_arg("-DCMAKE_INTERPROCEDURAL_OPTIMIZATION_RELEASE=ON")
# or
export RUSTFLAGS="-C lto=thin"  # instead of -C lto=fat
```

### Vectorization Causes Crashes

```bash
# Remove -ffast-math, keep only -ftree-vectorize
.configure_arg("-DCMAKE_CXX_FLAGS=-ftree-vectorize")
```

### PGO Profile Mismatch Warnings

```bash
# Normal - ignore unless you see crashes
# Warnings like "function control flow change" are expected
```

### Build Time Too Long

```bash
# Use only LTO (best effort/performance ratio)
# Skip PGO for development builds
```

---

## References

- [LLVM LTO Documentation](https://llvm.org/docs/LinkTimeOptimization.html)
- [ARM NEON Optimization Guide](https://developer.arm.com/documentation/102467/latest/)
- [Rust Profile-Guided Optimization](https://doc.rust-lang.org/rustc/profile-guided-optimization.html)

---

## Version History

- **2025-01-28**: Initial documentation for BBSwift performance optimizations
- Current baseline: Release + Multithreading + DISABLE_AZTEC_VM

import Foundation

// Conditional import for Swift Package Manager vs CocoaPods compatibility #if canImport(BBSwiftLib)
import BBSwiftLib #endif
