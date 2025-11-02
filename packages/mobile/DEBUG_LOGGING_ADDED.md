# Debug Logging Added - October 29, 2025

## Summary

Added comprehensive debug logging to identify the root cause of:

1. **Rust panic** in `bb_rs acir_prove_aztec_client`
2. **82-second MessagePack encoding** bottleneck in JavaScript

## Changes Made

### 1. Rust Debug Logging (`bb-swift/Rust/src/lib.rs`)

#### A. `serialize_and_gzip_witness()` function

- Added logging for witness pair processing
- Log WitnessMap conversion
- Log serialization size
- Log gzip compression ratio

**Example output:**

```
[BBSwift Rust] 🔍 serialize_and_gzip_witness: Processing 1234 witness pairs
[BBSwift Rust] 🔍 Converted 1234 witness pairs to WitnessMap
[BBSwift Rust] 🔍 Created WitnessStack, serializing...
[BBSwift Rust] 🔍 Serialized witness to 123456 bytes
[BBSwift Rust] 🔍 Gzipped witness to 45678 bytes (compression ratio: 2.70x)
```

#### B. `acir_prove_aztec_client_compressed_swift()` - Step-by-step processing

- Log each step's function name
- Log bytecode decompression (input/output sizes)
- Log witness serialization (pair count)
- Log witness decompression (input/output sizes)
- Show progress (e.g., "Step 3/13")

**Example output:**

```
[BBSwift Rust] 🔍 Processing step 1/13: ObsidionAccount:entrypoint
[BBSwift Rust] 🔍   Decompressing bytecode (12345 bytes)...
[BBSwift Rust] 🔍   Bytecode decompressed to 45678 bytes
[BBSwift Rust] 🔍   Serializing witness (1234 pairs)...
[BBSwift Rust] 🔍   Decompressing witness (5678 bytes)...
[BBSwift Rust] 🔍   Witness decompressed to 23456 bytes
[BBSwift Rust] ✅ Step 1/13 complete: ObsidionAccount:entrypoint
```

#### C. bb_rs call with panic handling

- Log buffer size before calling `bb_rs`
- Use `std::panic::catch_unwind()` to catch panics
- Log panic payload for debugging
- Log success with proof/VK sizes

**Example output:**

```
[BBSwift Rust] Step 4: Calling bb_rs acir_prove_aztec_client with 33681898 bytes...
[BBSwift Rust] 🔍 About to enter unsafe bb_rs function...
[BBSwift Rust] ✅ bb_rs returned successfully!
[BBSwift Rust] ✅ Proof size: 132775 bytes, VK size: 5728 bytes
```

Or on error:

```
[BBSwift Rust] ❌ bb_rs PANICKED!
[BBSwift Rust] ❌ Panic payload: <details>
```

### 2. JavaScript Debug Logging (`bb_rn_private_kernel_prover.ts`)

#### A. Per-step conversion logging

- Log each step's conversion time
- Log witness pair count per step
- Show progress (e.g., "Step 3/13")

**Example output:**

```
[Perf][Proof] 🔍 Step 1/13 (ObsidionAccount:entrypoint): converted in 2ms, witness=1234 pairs
[Perf][Proof] 🔍 Step 2/13 (private_kernel_init): converted in 1ms, witness=567 pairs
...
```

#### B. MessagePack encoding breakdown

- Log total data sizes (bytecode, witness, VK)
- Log Encoder creation time
- Log encoding time
- Log output size

**Example output:**

```
[Perf][Pack] 🔍 Starting MessagePack encoding for 13 steps...
[Perf][Pack] 🔍 Data sizes: bytecode=5.23MB, witness=3.45MB, vk=0.12MB
[Perf][Pack] 🔍 Creating Encoder with useRecords=false...
[Perf][Pack] 🔍 Encoder created in 0ms
[Perf][Pack] 🔍 Calling encoder.pack()...
[Perf][Pack] ✅ MessagePack encoding complete: 11.14MB in 82484ms
[Perf][Pack] 📊 Total packCompressedSteps time: 82484ms (data prep: 0ms, encode: 82484ms)
```

## What to Look For

### For the Panic Issue:

1. **Which step fails?** - Check the last "Processing step X/Y" message
2. **What are the data sizes?** - Compare bytecode/witness sizes to successful runs
3. **Panic location** - The catch_unwind will show exactly where it fails

### For the 82-Second Pack Issue:

1. **Is it the encoder creation or the pack() call?** - Check the breakdown
2. **Data size correlation** - Does the 82s scale with data size?
3. **Per-step timing** - Are specific steps slow to convert?

## Next Steps

1. **Rebuild Rust library** with new logging
2. **Run a test transaction**
3. **Collect and analyze logs**
4. **Identify root cause** from detailed timing data

## Files Modified

- `/packages/mobile/bb-swift/Rust/src/lib.rs` - Added Rust debug logging
- `/packages/mobile/bb-prover/src/prover/client/rn/bb_rn_private_kernel_prover.ts` - Added JS debug
  logging
