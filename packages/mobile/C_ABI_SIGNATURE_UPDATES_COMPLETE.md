# C ABI Signature Updates Complete

## Summary

Updated all C ABI functions in `lib.rs` to match JSI expectations with size validation. This adds
safety without performance degradation.

## Changes Made to `lib.rs`

### 1. Variable-Length Outputs (Changed to Allocated Pointers)

- `bb_pedersen_hashes`: Now returns `uint8_t** out_ptr, size_t* out_len`
- `bb_poseidon2_hashes`: Now returns `uint8_t** out_ptr, size_t* out_len`
- `bb_schnorr_construct_signature`: Now returns `uint8_t** out_ptr, size_t* out_len`

### 2. Added Size Validation for Fixed-Size Inputs

- `bb_aes_encrypt_buffer_cbc`: Added `iv_len`, `key_len` (validates 16 bytes each)
- `bb_aes_decrypt_buffer_cbc`: Added `iv_len`, `key_len` (validates 16 bytes each)
- `bb_bn254_fr_sqrt`: Added `fr_len` (validates 32 bytes), removed `is_sqrt_out` parameter
- `bb_ecc_grumpkin_mul`: Added `point_len`, `scalar_len` (validates 64, 32 bytes)
- `bb_ecc_grumpkin_add`: Added `point_a_len`, `point_b_len` (validates 64 bytes each)
- `bb_ecc_grumpkin_reduce512_buffer_mod_circuit_modulus`: Added `input_len` (validates 64 bytes)
- `bb_ecdsa_compute_public_key`: Added `private_key_len` (validates 32 bytes)
- `bb_ecdsa_construct_signature`: Added `private_key_len` (validates 32 bytes)
- `bb_schnorr_compute_public_key`: Added `private_key_len` (validates 32 bytes)
- `bb_ecc_secp256k1_mul`: Added `point_len`, `scalar_len` (validates 64, 32 bytes)
- `bb_ecc_secp256k1_reduce512_buffer_mod_circuit_modulus`: Added `input_len` (validates 64 bytes)

### 3. Signature Handling (Changed to Accept Full Buffers)

- `bb_ecdsa_recover_public_key_from_signature`: Now accepts `signature_ptr + signature_len` (65
  bytes), splits internally into r, s, v
- `bb_ecdsa_verify_signature`: Now accepts `public_key_len + signature_ptr + signature_len`, splits
  internally
- `bb_schnorr_verify_signature`: Now accepts `public_key_len + signature_ptr + signature_len` (64
  bytes), splits internally into s, e

## Next Steps

1. **Update `bbswift.h`** to match all new signatures
2. **Rebuild XCFramework** with
   `./Scripts/build-dev-cache.sh ios_sim && ./Scripts/create-framework.sh`
3. **Fix JSI lambda capture** for `eccSecp256k1GetRandomScalarModCircuitModulus` (line 1664 in
   BBNativeJSI.mm)
4. **Test build** to verify all 19 errors are resolved

## Performance Impact

**Zero performance degradation** - size validation is just a comparison at the C ABI boundary. The
actual cryptographic operations remain unchanged.

## Benefits

- **Safer**: Validates input sizes at the boundary
- **Cleaner JSI code**: No need to split signatures in JavaScript
- **Consistent**: All functions follow the same pattern
- **Maintainable**: Clear error messages for invalid inputs
