# JSI Signature Fixes Needed

## Problem

The JSI calls in `BBNativeJSI.mm` don't match the actual C ABI signatures in `bbswift.h`. Most
functions expect fixed-size inputs (32 bytes for Fr, 64 bytes for Point) without `size_t` length
parameters.

## Fixes Required

### 1. `bb_pedersen_hashes` (line 440)

**Current (wrong)**:

```cpp
bool success = bb_pedersen_hashes(inputCopy.data(), inputCopy.size(), hashIndex, &out_ptr, &out_len);
```

**Correct signature**:

```c
bool bb_pedersen_hashes(const uint8_t* inputs_ptr, size_t inputs_len, uint32_t hash_index, uint8_t* out);
```

**Fix**: Returns fixed-size output in `out` buffer, not allocated pointer. Need to calculate output
size based on input count.

### 2. `bb_poseidon2_hashes` (line 602)

**Current (wrong)**:

```cpp
bool success = bb_poseidon2_hashes(inputCopy.data(), inputCopy.size(), &out_ptr, &out_len);
```

**Correct signature**:

```c
bool bb_poseidon2_hashes(const uint8_t* inputs_ptr, size_t inputs_len, uint8_t* out);
```

**Fix**: Same as pedersen_hashes - fixed-size output.

### 3. `bb_aes_encrypt_buffer_cbc` (line 825)

**Current (wrong)**:

```cpp
bool success = bb_aes_encrypt_buffer_cbc(
    ivCopy.data(), ivCopy.size(),
    keyCopy.data(), keyCopy.size(),
    plaintextCopy.data(), plaintextCopy.size(),
    &out_ptr, &out_len
);
```

**Correct signature**:

```c
bool bb_aes_encrypt_buffer_cbc(
    const uint8_t* input_ptr, size_t input_len,
    const uint8_t* iv_ptr, const uint8_t* key_ptr,
    uint8_t** out_ptr, size_t* out_len
);
```

**Fix**: IV and key don't have size parameters (always 16 bytes). Order is: input, iv, key.

### 4. `bb_aes_decrypt_buffer_cbc` (line 890)

**Fix**: Same as encrypt - no size parameters for IV/key.

### 5. `bb_bn254_fr_sqrt` (line 951)

**Current (wrong)**:

```cpp
bool success = bb_bn254_fr_sqrt(inputCopy.data(), inputCopy.size(), out);
```

**Correct signature**:

```c
bool bb_bn254_fr_sqrt(const uint8_t* fr_ptr, uint8_t* out, bool* is_sqrt_out);
```

**Fix**: No size parameter (always 32 bytes), has extra `bool* is_sqrt_out` parameter.

### 6. `bb_ecc_grumpkin_mul` (line 1007)

**Current (wrong)**:

```cpp
bool success = bb_ecc_grumpkin_mul(pointCopy.data(), pointCopy.size(), scalarCopy.data(), scalarCopy.size(), out);
```

**Correct signature**:

```c
bool bb_ecc_grumpkin_mul(const uint8_t* point_ptr, const uint8_t* scalar_ptr, uint8_t* out);
```

**Fix**: No size parameters (point is 64 bytes, scalar is 32 bytes).

### 7. `bb_ecc_grumpkin_add` (line 1061)

**Fix**: No size parameters (both points are 64 bytes).

### 8. `bb_ecc_grumpkin_reduce512_buffer_mod_circuit_modulus` (line 1215)

**Fix**: No size parameter (always 64 bytes input).

### 9. `bb_ecdsa_compute_public_key` (line 1269)

**Fix**: No size parameter (always 32 bytes private key).

### 10. `bb_ecdsa_construct_signature` (line 1323)

**Current (wrong)**:

```cpp
bool success = bb_ecdsa_construct_signature(messageCopy.data(), messageCopy.size(), privateKeyCopy.data(), privateKeyCopy.size(), out);
```

**Correct signature**:

```c
bool bb_ecdsa_construct_signature(
    const uint8_t* message_ptr, size_t message_len,
    const uint8_t* private_key_ptr,
    uint8_t* out
);
```

**Fix**: Private key has no size parameter (always 32 bytes).

### 11. `bb_ecdsa_recover_public_key_from_signature` (line 1377)

**Current (wrong)**:

```cpp
bool success = bb_ecdsa_recover_public_key_from_signature(messageCopy.data(), messageCopy.size(), signatureCopy.data(), signatureCopy.size(), out);
```

**Correct signature**:

```c
bool bb_ecdsa_recover_public_key_from_signature(
    const uint8_t* message_ptr, size_t message_len,
    const uint8_t* sig_r_ptr, const uint8_t* sig_s_ptr, uint8_t sig_v,
    uint8_t* out
);
```

**Fix**: Signature must be split into r (32 bytes), s (32 bytes), v (1 byte).

### 12. `bb_ecdsa_verify_signature` (line 1432)

**Current (wrong)**:

```cpp
bool result = bb_ecdsa_verify_signature(messageCopy.data(), messageCopy.size(), publicKeyCopy.data(), publicKeyCopy.size(), signatureCopy.data(), signatureCopy.size());
```

**Correct signature**:

```c
bool bb_ecdsa_verify_signature(
    const uint8_t* message_ptr, size_t message_len,
    const uint8_t* public_key_ptr,
    const uint8_t* sig_r_ptr, const uint8_t* sig_s_ptr, uint8_t sig_v
);
```

**Fix**: Public key has no size (64 bytes), signature split into r, s, v.

### 13. `bb_schnorr_compute_public_key` (line 1474)

**Fix**: No size parameter (always 32 bytes private key).

### 14. `bb_schnorr_construct_signature` (line 1529)

**Current (wrong)**:

```cpp
bool success = bb_schnorr_construct_signature(messageCopy.data(), messageCopy.size(), privateKeyCopy.data(), privateKeyCopy.size(), &out_ptr, &out_len);
```

**Correct signature**:

```c
bool bb_schnorr_construct_signature(
    const uint8_t* message_ptr, size_t message_len,
    const uint8_t* private_key_ptr,
    uint8_t* out
);
```

**Fix**: Private key has no size (32 bytes), output is fixed 64 bytes (not allocated).

### 15. `bb_schnorr_verify_signature` (line 1586)

**Current (wrong)**:

```cpp
bool result = bb_schnorr_verify_signature(messageCopy.data(), messageCopy.size(), publicKeyCopy.data(), publicKeyCopy.size(), signatureCopy.data(), signatureCopy.size());
```

**Correct signature**:

```c
bool bb_schnorr_verify_signature(
    const uint8_t* message_ptr, size_t message_len,
    const uint8_t* public_key_ptr,
    const uint8_t* sig_s_ptr, const uint8_t* sig_e_ptr
);
```

**Fix**: Public key has no size (64 bytes), signature split into s (32 bytes), e (32 bytes).

### 16. `bb_ecc_secp256k1_mul` (line 1630)

**Fix**: No size parameters (point 64 bytes, scalar 32 bytes).

### 17. `eccSecp256k1GetRandomScalarModCircuitModulus` lambda capture (line 1664)

**Fix**: Need to capture `runtime` in lambda for `forAscii` call.

### 18. `bb_ecc_secp256k1_reduce512_buffer_mod_circuit_modulus` (line 1727)

**Fix**: No size parameter (always 64 bytes input).

## Strategy

Due to the complexity of these fixes (especially signature splitting for ECDSA/Schnorr), I
recommend:

1. First rebuild XCFramework with updated `bbswift.h` (now includes
   `bb_acir_vk_as_fields_mega_honk`)
2. Then systematically fix all JSI calls to match actual C ABI
3. Test build after each batch of fixes

The most complex fixes are ECDSA/Schnorr where signatures need to be split/combined.
