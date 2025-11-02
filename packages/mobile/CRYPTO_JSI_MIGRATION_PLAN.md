# Crypto JSI Migration Plan

## Overview

This document outlines the plan to add JSI bindings for all cryptographic methods used by
`foundation/crypto` and `foundation/fields`.

## Status

✅ **Rust C ABI exports added** - All 28 crypto methods now have C ABI wrappers in `lib.rs`  
⏳ **C header declarations** - Need to add to `bbswift.h`  
⏳ **JSI bindings** - Need to implement in `BBNativeJSI.mm`  
⏳ **JavaScript routing** - Need to update `native.ts` to use JSI

## Methods to Migrate (28 total)

### Pedersen (4 methods)

- `pedersenCommit(inputs: Fr[], hashIndex: number): Point` → `bb_pedersen_commit`
- `pedersenHash(inputs: Fr[], hashIndex: number): Fr` → `bb_pedersen_hash`
- `pedersenHashes(inputs: Fr[], hashIndex: number): Fr` → `bb_pedersen_hashes`
- `pedersenHashBuffer(input: Uint8Array, hashIndex: number): Fr` → `bb_pedersen_hash_buffer`

### Poseidon2 (4 methods)

- `poseidon2Hash(inputs: Fr[]): Fr` → `bb_poseidon2_hash`
- `poseidon2Hashes(inputs: Fr[]): Fr` → `bb_poseidon2_hashes`
- `poseidon2Permutation(inputs: Fr[]): Fr[]` → `bb_poseidon2_permutation`
- `poseidon2HashAccumulate(inputs: Fr[]): Fr` → (uses poseidon2Hash internally)

### Blake2s (2 methods)

- `blake2s(data: Uint8Array): Buffer32` → `bb_blake2s`
- `blake2sToField(data: Uint8Array): Fr` → `bb_blake2s_to_field`

### AES-128-CBC (2 methods)

- `aesEncryptBufferCbc(input, iv, key, length): Uint8Array` → `bb_aes_encrypt_buffer_cbc`
- `aesDecryptBufferCbc(input, iv, key, length): Uint8Array` → `bb_aes_decrypt_buffer_cbc`

### BN254 Field (1 method)

- `bn254FrSqrt(fr: Uint8Array): Uint8Array` → `bb_bn254_fr_sqrt`

### Grumpkin ECC (5 methods)

- `eccGrumpkinMul(point: Buffer, scalar: Uint8Array): Uint8Array` → `bb_ecc_grumpkin_mul`
- `eccGrumpkinAdd(point1: Buffer, point2: Buffer): Uint8Array` → `bb_ecc_grumpkin_add`
- `eccGrumpkinBatchMul(points: Buffer, scalar: Uint8Array, numPoints: number): Uint8Array` →
  `bb_ecc_grumpkin_batch_mul`
- `eccGrumpkinGetRandomScalarModCircuitModulus(): Uint8Array` →
  `bb_ecc_grumpkin_get_random_scalar_mod_circuit_modulus`
- `eccGrumpkinReduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Uint8Array` →
  `bb_ecc_grumpkin_reduce512_buffer_mod_circuit_modulus`

### ECDSA secp256k1 (4 methods)

- `ecdsaComputePublicKey(privateKey: Uint8Array): Uint8Array` → `bb_ecdsa_compute_public_key`
- `ecdsaConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Uint8Array` →
  `bb_ecdsa_construct_signature`
- `ecdsaRecoverPublicKey(msg, sigR, sigS, sigV): Uint8Array` →
  `bb_ecdsa_recover_public_key_from_signature`
- `ecdsaVerifySignature(msg, publicKey, sigR, sigS, sigV): boolean` → `bb_ecdsa_verify_signature`

### Schnorr (3 methods)

- `schnorrComputePublicKey(privateKey: Uint8Array): Uint8Array` → `bb_schnorr_compute_public_key`
- `schnorrConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Uint8Array` →
  `bb_schnorr_construct_signature`
- `schnorrVerifySignature(msg, publicKey, sigS, sigE): boolean` → `bb_schnorr_verify_signature`

### Secp256k1 ECC (3 methods)

- `eccSecp256k1Mul(point: Uint8Array, scalar: Uint8Array): Uint8Array` → `bb_ecc_secp256k1_mul`
- `eccSecp256k1GetRandomScalarModCircuitModulus(): Uint8Array` →
  `bb_ecc_secp256k1_get_random_scalar_mod_circuit_modulus`
- `eccSecp256k1Reduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Uint8Array` →
  `bb_ecc_secp256k1_reduce512_buffer_mod_circuit_modulus`

## Implementation Steps

### Step 1: Update C Header (`bbswift.h`) ✅ (Rust code complete)

Add declarations for all 28 crypto functions. The Rust implementations are already complete in
`lib.rs`.

### Step 2: Implement JSI Bindings (`BBNativeJSI.mm`)

For each method, create a JSI host function that:

1. Extracts `ArrayBuffer` arguments from JavaScript
2. Calls the corresponding C ABI function
3. Returns the result as an `ArrayBuffer` or primitive type

**Synchronous vs Asynchronous**:

- **Synchronous** (fast, <10ms): Most crypto primitives (hash, sign, verify, ECC ops)
- **Asynchronous** (slow, >100ms): None of these methods are slow enough to warrant async

All crypto methods should be **synchronous** JSI calls since they complete in <10ms.

### Step 3: Update JavaScript Routing (`native.ts`)

For each method in `BarretenbergApiNative`:

1. Check if JSI is available (`hasJSI`)
2. If yes, extract `ArrayBuffer` from `Uint8Array` and call JSI method
3. If no, fall back to legacy Promise bridge (removed in full JSI migration)

## Performance Impact

### Expected Improvements

| Operation          | Before (Promise Bridge) | After (JSI) | Improvement     |
| ------------------ | ----------------------- | ----------- | --------------- |
| **Pedersen hash**  | ~5-10ms + bridge        | ~1-2ms      | **3-5x faster** |
| **Poseidon2 hash** | ~3-5ms + bridge         | ~1-2ms      | **2-3x faster** |
| **Blake2s**        | ~2-4ms + bridge         | ~0.5-1ms    | **3-4x faster** |
| **AES encrypt**    | ~5-10ms + bridge        | ~2-3ms      | **2-3x faster** |
| **ECDSA sign**     | ~10-15ms + bridge       | ~5-7ms      | **2x faster**   |
| **Schnorr sign**   | ~8-12ms + bridge        | ~4-6ms      | **2x faster**   |
| **ECC mul**        | ~5-8ms + bridge         | ~2-4ms      | **2x faster**   |

**Total savings**: ~5-10ms per crypto operation × hundreds of operations per transaction =
**significant improvement**

## Testing Strategy

1. **Unit tests**: Test each JSI binding individually with known inputs/outputs
2. **Integration tests**: Test full transaction flow using JSI crypto methods
3. **Performance tests**: Benchmark JSI vs Promise bridge for each method
4. **Regression tests**: Ensure JSI results match Promise bridge results

## Next Steps

1. ✅ Add Rust C ABI exports (COMPLETE)
2. ⏳ Add C header declarations to `bbswift.h`
3. ⏳ Implement JSI bindings in `BBNativeJSI.mm` (28 methods)
4. ⏳ Update `native.ts` to route to JSI (28 methods)
5. ⏳ Build and test on iOS simulator
6. ⏳ Benchmark performance improvements
7. ⏳ Document final results

## File Changes

### Modified

- `/packages/mobile/bb-swift/Rust/src/lib.rs` - ✅ Added 28 C ABI exports
- `/packages/mobile/bb-swift/Rust/include/bbswift.h` - ⏳ Need to add 28 declarations
- `/packages/mobile/bb-rn.js/ios/BBNativeJSI.mm` - ⏳ Need to add 28 JSI bindings
- `/packages/mobile/bb-rn.js/src/barretenberg_api/native.ts` - ⏳ Need to update 28 methods

### No Changes Needed

- `/packages/mobile/foundation/src/crypto/**` - Already calls `BarretenbergNative` API
- `/packages/mobile/foundation/src/fields/**` - No changes needed

## Notes

- All crypto methods are **synchronous** (no need for Promises or background threads)
- All methods use **zero-copy `ArrayBuffer` transfer** (no serialization overhead)
- **No breaking changes** to the public API - `foundation` code remains unchanged
- **Backward compatible** - Falls back to Promise bridge if JSI unavailable (though we removed
  Promise bridge in full migration)

---

**Status**: Rust C ABI complete, ready for JSI bindings implementation  
**Est. Time**: 2-3 hours for JSI bindings + testing  
**Priority**: High (blocks full JSI migration completion)
