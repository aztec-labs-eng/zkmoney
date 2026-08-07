#ifndef BBRN_H
#define BBRN_H

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

// ============================================================================
// Aztec Client IVC Proving (JSI-optimized)
// ============================================================================

/**
 * OPTIMIZED Prove Aztec Client IVC circuit ( Native witness processing)
 *
 * This version eliminates ~4 seconds of JavaScript overhead by performing all
 * witness processing natively:
 * - Native gzip decompression (10-30x faster than JS)
 * - Native hex parsing and witness serialization (50x faster than JS)
 * - Single data transfer via JSI (vs multiple bridge crossings)
 *
 * @param raw_steps_ptr Pointer to MessagePack-encoded array of RawExecutionStep
 *                      Each step contains: functionName, bytecodeGzipped, witnessMapArray, vk
 * @param raw_steps_len Length of raw steps buffer
 * @param proof_out Output pointer for proof buffer (caller must free with bb_free_buffer)
 * @param proof_len_out Output pointer for proof length
 * @param vk_out Output pointer for verification key buffer (caller must free with bb_free_buffer)
 * @param vk_len_out Output pointer for verification key length
 * @return true on success, false on error
 *
 * Expected performance improvement: ~4 seconds per transaction
 *
 * Example:
 *   uint8_t* proof_ptr = NULL;
 *   size_t proof_len = 0;
 *   uint8_t* vk_ptr = NULL;
 *   size_t vk_len = 0;
 *
 *   bool success = bb_acir_prove_aztec_client(
 *       raw_steps_data, raw_steps_len,
 *       &proof_ptr, &proof_len,
 *       &vk_ptr, &vk_len
 *   );
 *
 *   if (success) {
 *       // Use proof_ptr and vk_ptr
 *       bb_free_buffer(proof_ptr, proof_len);
 *       bb_free_buffer(vk_ptr, vk_len);
 *   }
 */
bool bb_acir_prove_aztec_client(
    const uint8_t* raw_steps_ptr,
    size_t raw_steps_len,
    uint8_t** proof_out,
    size_t* proof_len_out,
    uint8_t** vk_out,
    size_t* vk_len_out
);

// ============================================================================
// Gate Counting
// ============================================================================

/**
 * Get gate count for Aztec client circuit
 */
bool bb_acir_gates_aztec_client(
    const uint8_t* ivc_inputs_ptr,
    size_t ivc_inputs_len,
    uint8_t** gates_out,
    size_t* gates_len_out
);

// ============================================================================
// Verification Key Serialization
// ============================================================================

/**
 * Convert verification key to field elements (Mega Honk)
 * @param vk_ptr Pointer to verification key buffer
 * @param vk_len Length of verification key buffer
 * @param out_ptr Output pointer (allocated by function, caller must free with bb_free_buffer)
 * @param out_len Output length (4-byte length prefix + Fr elements)
 * @return true on success, false on error
 *
 * Output format: [count: 4 bytes big-endian] [Fr: 32 bytes] [Fr: 32 bytes] ...
 */
bool bb_acir_vk_as_fields_mega_honk(
    const uint8_t* vk_ptr,
    size_t vk_len,
    uint8_t** out_ptr,
    size_t* out_len
);

// ============================================================================
// SRS Initialization
// ============================================================================

/**
 * Initialize BN254 SRS from bundled .local file
 * Loads from app bundle, deserializes bincode format, and initializes SRS.
 *
 * @param path Path to bn254.local file in app bundle
 * @param num_points Number of SRS points to use
 * @return true on success, false on error
 */
bool bb_srs_init_srs(
    const char* path,
    uint32_t num_points
);

/**
 * Initialize Grumpkin SRS from bundled .local file
 * Loads from app bundle, deserializes bincode format, and initializes SRS.
 *
 * @param path Path to grumpkin.local file in app bundle
 * @param num_points Number of SRS points to use
 * @return true on success, false on error
 */
bool bb_srs_init_grumpkin_srs(
    const char* path,
    uint32_t num_points
);

// ============================================================================
// Memory Management
// ============================================================================

/**
 * Free buffers allocated by bb_acir_prove_aztec_client
 *
 * @param ptr Pointer to buffer to free
 * @param len Length of buffer
 */
void bb_free_buffer(uint8_t* ptr, size_t len);

/**
 * Get last error message from a failed operation.
 * The returned string must be freed with bb_free_buffer.
 *
 * @param out Output pointer for error string (caller must free with bb_free_buffer)
 * @param len_out Output pointer for error string length
 * @return true if an error message is available, false if no error
 */
bool bb_get_last_error(char** out, size_t* len_out);

// ============================================================================
// Cryptographic Primitives (JSI-optimized)
// ============================================================================

// ========== Pedersen ==========

/**
 * Pedersen commitment
 * @param inputs_ptr Pointer to concatenated Fr inputs (32 bytes each)
 * @param inputs_len Length of inputs buffer
 * @param hash_index Hash index
 * @param out Output buffer (64 bytes for Point)
 * @return true on success
 */
bool bb_pedersen_commit(
    const uint8_t* inputs_ptr,
    size_t inputs_len,
    uint32_t hash_index,
    uint8_t* out
);

/**
 * Pedersen hash
 * @param inputs_ptr Pointer to concatenated Fr inputs (32 bytes each)
 * @param inputs_len Length of inputs buffer
 * @param hash_index Hash index
 * @param out Output buffer (32 bytes for Fr)
 * @return true on success
 */
bool bb_pedersen_hash(
    const uint8_t* inputs_ptr,
    size_t inputs_len,
    uint32_t hash_index,
    uint8_t* out
);

/**
 * Pedersen hashes (multiple pairs)
 * @param inputs_ptr Pointer to concatenated Fr inputs (32 bytes each)
 * @param inputs_len Length of inputs buffer
 * @param hash_index Hash index
 * @param out_ptr Output pointer (allocated by function, caller must free)
 * @param out_len Output length
 * @return true on success
 */
bool bb_pedersen_hashes(
    const uint8_t* inputs_ptr,
    size_t inputs_len,
    uint32_t hash_index,
    uint8_t** out_ptr,
    size_t* out_len
);

/**
 * Pedersen hash buffer (raw bytes)
 * @param inputs_ptr Pointer to raw byte buffer
 * @param inputs_len Length of inputs buffer
 * @param hash_index Hash index
 * @param out Output buffer (32 bytes for Fr)
 * @return true on success
 */
bool bb_pedersen_hash_buffer(
    const uint8_t* inputs_ptr,
    size_t inputs_len,
    uint32_t hash_index,
    uint8_t* out
);

// ========== Poseidon2 ==========

/**
 * Poseidon2 hash
 * @param inputs_ptr Pointer to concatenated Fr inputs (32 bytes each)
 * @param inputs_len Length of inputs buffer
 * @param out Output buffer (32 bytes for Fr)
 * @return true on success
 */
bool bb_poseidon2_hash(
    const uint8_t* inputs_ptr,
    size_t inputs_len,
    uint8_t* out
);

/**
 * Poseidon2 hashes (multiple)
 * @param inputs_ptr Pointer to concatenated Fr inputs (32 bytes each)
 * @param inputs_len Length of inputs buffer
 * @param out_ptr Output pointer (allocated by function, caller must free)
 * @param out_len Output length
 * @return true on success
 */
bool bb_poseidon2_hashes(
    const uint8_t* inputs_ptr,
    size_t inputs_len,
    uint8_t** out_ptr,
    size_t* out_len
);

/**
 * Poseidon2 permutation
 * @param inputs_ptr Pointer to concatenated Fr inputs (32 bytes each)
 * @param inputs_len Length of inputs buffer
 * @param out_ptr Output pointer (allocated by function, caller must free)
 * @param out_len Output length
 * @return true on success
 */
bool bb_poseidon2_permutation(
    const uint8_t* inputs_ptr,
    size_t inputs_len,
    uint8_t** out_ptr,
    size_t* out_len
);

// ========== Blake2s ==========

/**
 * Blake2s hash
 * @param inputs_ptr Pointer to input data
 * @param inputs_len Length of input data
 * @param out Output buffer (32 bytes)
 * @return true on success
 */
bool bb_blake2s(
    const uint8_t* inputs_ptr,
    size_t inputs_len,
    uint8_t* out
);

/**
 * Blake2s to field element
 * @param inputs_ptr Pointer to input data
 * @param inputs_len Length of input data
 * @param out Output buffer (32 bytes for Fr)
 * @return true on success
 */
bool bb_blake2s_to_field(
    const uint8_t* inputs_ptr,
    size_t inputs_len,
    uint8_t* out
);

// ========== AES-128-CBC ==========

/**
 * AES-128-CBC encryption
 * @param input_ptr Pointer to plaintext
 * @param input_len Length of plaintext
 * @param iv_ptr Pointer to IV (16 bytes)
 * @param iv_len Length of IV (must be 16)
 * @param key_ptr Pointer to key (16 bytes)
 * @param key_len Length of key (must be 16)
 * @param out_ptr Output pointer (allocated by function, caller must free)
 * @param out_len Output length
 * @return true on success
 */
bool bb_aes_encrypt_buffer_cbc(
    const uint8_t* input_ptr,
    size_t input_len,
    const uint8_t* iv_ptr,
    size_t iv_len,
    const uint8_t* key_ptr,
    size_t key_len,
    uint8_t** out_ptr,
    size_t* out_len
);

/**
 * AES-128-CBC decryption
 * @param input_ptr Pointer to ciphertext
 * @param input_len Length of ciphertext
 * @param iv_ptr Pointer to IV (16 bytes)
 * @param iv_len Length of IV (must be 16)
 * @param key_ptr Pointer to key (16 bytes)
 * @param key_len Length of key (must be 16)
 * @param out_ptr Output pointer (allocated by function, caller must free)
 * @param out_len Output length
 * @return true on success
 */
bool bb_aes_decrypt_buffer_cbc(
    const uint8_t* input_ptr,
    size_t input_len,
    const uint8_t* iv_ptr,
    size_t iv_len,
    const uint8_t* key_ptr,
    size_t key_len,
    uint8_t** out_ptr,
    size_t* out_len
);

// ========== BN254 Field Operations ==========

/**
 * BN254 field element square root
 * @param fr_ptr Pointer to Fr (32 bytes)
 * @param fr_len Length of Fr (must be 32)
 * @param out Output buffer (33 bytes: 1 byte is_sqrt + 32 bytes sqrt if exists)
 * @return true on success
 */
bool bb_bn254_fr_sqrt(
    const uint8_t* fr_ptr,
    size_t fr_len,
    uint8_t* out
);

// ========== Grumpkin ECC ==========

/**
 * Grumpkin point multiplication
 * @param point_ptr Pointer to point (64 bytes)
 * @param point_len Length of point (must be 64)
 * @param scalar_ptr Pointer to scalar (32 bytes)
 * @param scalar_len Length of scalar (must be 32)
 * @param out Output buffer (64 bytes for Point)
 * @return true on success
 */
bool bb_ecc_grumpkin_mul(
    const uint8_t* point_ptr,
    size_t point_len,
    const uint8_t* scalar_ptr,
    size_t scalar_len,
    uint8_t* out
);

/**
 * Grumpkin point addition
 * @param point_a_ptr Pointer to point A (64 bytes)
 * @param point_a_len Length of point A (must be 64)
 * @param point_b_ptr Pointer to point B (64 bytes)
 * @param point_b_len Length of point B (must be 64)
 * @param out Output buffer (64 bytes for Point)
 * @return true on success
 */
bool bb_ecc_grumpkin_add(
    const uint8_t* point_a_ptr,
    size_t point_a_len,
    const uint8_t* point_b_ptr,
    size_t point_b_len,
    uint8_t* out
);

/**
 * Grumpkin batch point multiplication
 * @param points_ptr Pointer to points (64 bytes each)
 * @param points_len Length of points buffer
 * @param scalar_ptr Pointer to scalar (32 bytes)
 * @param num_points Number of points
 * @param out_ptr Output pointer (allocated by function, caller must free)
 * @param out_len Output length
 * @return true on success
 */
bool bb_ecc_grumpkin_batch_mul(
    const uint8_t* points_ptr,
    size_t points_len,
    const uint8_t* scalar_ptr,
    uint32_t num_points,
    uint8_t** out_ptr,
    size_t* out_len
);

/**
 * Get random scalar mod circuit modulus (Grumpkin)
 * @param out Output buffer (32 bytes for Fr)
 * @return true on success
 */
bool bb_ecc_grumpkin_get_random_scalar_mod_circuit_modulus(
    uint8_t* out
);

/**
 * Reduce 512-bit buffer mod circuit modulus (Grumpkin)
 * @param input_ptr Pointer to 512-bit buffer (64 bytes)
 * @param input_len Length of input (must be 64)
 * @param out Output buffer (32 bytes for Fr)
 * @return true on success
 */
bool bb_ecc_grumpkin_reduce512_buffer_mod_circuit_modulus(
    const uint8_t* input_ptr,
    size_t input_len,
    uint8_t* out
);

// ========== ECDSA secp256k1 ==========

/**
 * ECDSA compute public key
 * @param private_key_ptr Pointer to private key (32 bytes)
 * @param private_key_len Length of private key (must be 32)
 * @param out Output buffer (64 bytes for public key)
 * @return true on success
 */
bool bb_ecdsa_compute_public_key(
    const uint8_t* private_key_ptr,
    size_t private_key_len,
    uint8_t* out
);

/**
 * ECDSA construct signature
 * @param message_ptr Pointer to message
 * @param message_len Length of message
 * @param private_key_ptr Pointer to private key (32 bytes)
 * @param private_key_len Length of private key (must be 32)
 * @param out Output buffer (65 bytes: r + s + v)
 * @return true on success
 */
bool bb_ecdsa_construct_signature(
    const uint8_t* message_ptr,
    size_t message_len,
    const uint8_t* private_key_ptr,
    size_t private_key_len,
    uint8_t* out
);

/**
 * ECDSA recover public key from signature
 * @param message_ptr Pointer to message
 * @param message_len Length of message
 * @param signature_ptr Pointer to signature (65 bytes: r + s + v)
 * @param signature_len Length of signature (must be 65)
 * @param out Output buffer (64 bytes for public key)
 * @return true on success
 */
bool bb_ecdsa_recover_public_key_from_signature(
    const uint8_t* message_ptr,
    size_t message_len,
    const uint8_t* signature_ptr,
    size_t signature_len,
    uint8_t* out
);

/**
 * ECDSA verify signature
 * @param message_ptr Pointer to message
 * @param message_len Length of message
 * @param public_key_ptr Pointer to public key (64 bytes)
 * @param public_key_len Length of public key (must be 64)
 * @param signature_ptr Pointer to signature (65 bytes: r + s + v)
 * @param signature_len Length of signature (must be 65)
 * @return true if signature is valid
 */
bool bb_ecdsa_verify_signature(
    const uint8_t* message_ptr,
    size_t message_len,
    const uint8_t* public_key_ptr,
    size_t public_key_len,
    const uint8_t* signature_ptr,
    size_t signature_len
);

// ========== ECDSA secp256r1 ==========

/**
 * ECDSA secp256r1 compute public key
 * @param private_key_ptr Pointer to private key (32 bytes)
 * @param private_key_len Length of private key (must be 32)
 * @param out Output buffer (64 bytes for public key)
 * @return true on success
 */
bool bb_ecdsa_r_compute_public_key(
    const uint8_t* private_key_ptr,
    size_t private_key_len,
    uint8_t* out
);

/**
 * ECDSA secp256r1 construct signature
 * @param message_ptr Pointer to message
 * @param message_len Length of message
 * @param private_key_ptr Pointer to private key (32 bytes)
 * @param private_key_len Length of private key (must be 32)
 * @param out Output buffer (65 bytes: r + s + v)
 * @return true on success
 */
bool bb_ecdsa_r_construct_signature(
    const uint8_t* message_ptr,
    size_t message_len,
    const uint8_t* private_key_ptr,
    size_t private_key_len,
    uint8_t* out
);

/**
 * ECDSA secp256r1 recover public key from signature
 * @param message_ptr Pointer to message
 * @param message_len Length of message
 * @param signature_ptr Pointer to signature (65 bytes: r + s + v)
 * @param signature_len Length of signature (must be 65)
 * @param out Output buffer (64 bytes for public key)
 * @return true on success
 */
bool bb_ecdsa_r_recover_public_key_from_signature(
    const uint8_t* message_ptr,
    size_t message_len,
    const uint8_t* signature_ptr,
    size_t signature_len,
    uint8_t* out
);

/**
 * ECDSA secp256r1 verify signature
 * @param message_ptr Pointer to message
 * @param message_len Length of message
 * @param public_key_ptr Pointer to public key (64 bytes)
 * @param public_key_len Length of public key (must be 64)
 * @param signature_ptr Pointer to signature (65 bytes: r + s + v)
 * @param signature_len Length of signature (must be 65)
 * @return true if signature is valid
 */
bool bb_ecdsa_r_verify_signature(
    const uint8_t* message_ptr,
    size_t message_len,
    const uint8_t* public_key_ptr,
    size_t public_key_len,
    const uint8_t* signature_ptr,
    size_t signature_len
);

// ========== Schnorr ==========

/**
 * Schnorr compute public key
 * @param private_key_ptr Pointer to private key (32 bytes)
 * @param private_key_len Length of private key (must be 32)
 * @param out Output buffer (64 bytes for public key)
 * @return true on success
 */
bool bb_schnorr_compute_public_key(
    const uint8_t* private_key_ptr,
    size_t private_key_len,
    uint8_t* out
);

/**
 * Schnorr construct signature
 * @param message_ptr Pointer to message
 * @param message_len Length of message
 * @param private_key_ptr Pointer to private key (32 bytes)
 * @param private_key_len Length of private key (must be 32)
 * @param out_ptr Output pointer (allocated by function, caller must free)
 * @param out_len Output length (64 bytes: s + e)
 * @return true on success
 */
bool bb_schnorr_construct_signature(
    const uint8_t* message_ptr,
    size_t message_len,
    const uint8_t* private_key_ptr,
    size_t private_key_len,
    uint8_t** out_ptr,
    size_t* out_len
);

/**
 * Schnorr verify signature
 * @param message_ptr Pointer to message
 * @param message_len Length of message
 * @param public_key_ptr Pointer to public key (64 bytes)
 * @param public_key_len Length of public key (must be 64)
 * @param signature_ptr Pointer to signature (64 bytes: s + e)
 * @param signature_len Length of signature (must be 64)
 * @return true if signature is valid
 */
bool bb_schnorr_verify_signature(
    const uint8_t* message_ptr,
    size_t message_len,
    const uint8_t* public_key_ptr,
    size_t public_key_len,
    const uint8_t* signature_ptr,
    size_t signature_len
);

// ========== Secp256k1 ECC ==========

/**
 * Secp256k1 point multiplication
 * @param point_ptr Pointer to point (64 bytes)
 * @param point_len Length of point (must be 64)
 * @param scalar_ptr Pointer to scalar (32 bytes)
 * @param scalar_len Length of scalar (must be 32)
 * @param out Output buffer (64 bytes for Point)
 * @return true on success
 */
bool bb_ecc_secp256k1_mul(
    const uint8_t* point_ptr,
    size_t point_len,
    const uint8_t* scalar_ptr,
    size_t scalar_len,
    uint8_t* out
);

/**
 * Get random scalar mod circuit modulus (Secp256k1)
 * @param out Output buffer (32 bytes for Fr)
 * @return true on success
 */
bool bb_ecc_secp256k1_get_random_scalar_mod_circuit_modulus(
    uint8_t* out
);

/**
 * Reduce 512-bit buffer mod circuit modulus (Secp256k1)
 * @param input_ptr Pointer to 512-bit buffer (64 bytes)
 * @param input_len Length of input (must be 64)
 * @param out Output buffer (32 bytes for Fr)
 * @return true on success
 */
bool bb_ecc_secp256k1_reduce512_buffer_mod_circuit_modulus(
    const uint8_t* input_ptr,
    size_t input_len,
    uint8_t* out
);

// ============================================================================
// Verification Key Serialization
// ============================================================================

/**
 * Convert verification key to field elements (Mega Honk)
 * @param vk_ptr Pointer to verification key buffer
 * @param vk_len Length of verification key buffer
 * @param out_ptr Output pointer (allocated by function, caller must free with bb_free_buffer)
 * @param out_len Output length (4-byte length prefix + Fr elements)
 * @return true on success, false on error
 *
 * Output format: [count: 4 bytes big-endian] [Fr: 32 bytes] [Fr: 32 bytes] ...
 */
bool bb_acir_vk_as_fields_mega_honk(
    const uint8_t* vk_ptr,
    size_t vk_len,
    uint8_t** out_ptr,
    size_t* out_len
);

// ============================================================================
// BN254 Field Operations (Phase C)
// ============================================================================

/**
 * BN254 Fq (base field) square root
 * @param input_ptr Pointer to Fq element (32 bytes)
 * @param input_len Length of input (must be 32)
 * @param out Output buffer (33 bytes: 1 byte bool + 32 bytes Fq)
 * @return true on success
 */
bool bb_bn254_fq_sqrt(
    const uint8_t* input_ptr,
    size_t input_len,
    uint8_t* out
);

// ============================================================================
// BN254 G1 Curve Operations (Phase C)
// ============================================================================

/**
 * BN254 G1 point multiplication
 * @param point_ptr Pointer to G1 point (64 bytes)
 * @param point_len Length of point (must be 64)
 * @param scalar_ptr Pointer to scalar Fr (32 bytes)
 * @param scalar_len Length of scalar (must be 32)
 * @param out Output buffer (64 bytes for G1 point)
 * @return true on success
 */
bool bb_ecc_bn254_g1_mul(
    const uint8_t* point_ptr,
    size_t point_len,
    const uint8_t* scalar_ptr,
    size_t scalar_len,
    uint8_t* out
);

/**
 * BN254 G1 point addition
 * @param point_a_ptr Pointer to first G1 point (64 bytes)
 * @param point_a_len Length of first point (must be 64)
 * @param point_b_ptr Pointer to second G1 point (64 bytes)
 * @param point_b_len Length of second point (must be 64)
 * @param out Output buffer (64 bytes for G1 point)
 * @return true on success
 */
bool bb_ecc_bn254_g1_add(
    const uint8_t* point_a_ptr,
    size_t point_a_len,
    const uint8_t* point_b_ptr,
    size_t point_b_len,
    uint8_t* out
);

/**
 * BN254 G1 point negation
 * @param point_ptr Pointer to G1 point (64 bytes)
 * @param point_len Length of point (must be 64)
 * @param out Output buffer (64 bytes for G1 point)
 * @return true on success
 */
bool bb_ecc_bn254_g1_neg(
    const uint8_t* point_ptr,
    size_t point_len,
    uint8_t* out
);

/**
 * BN254 G1 point equality check
 * @param point_a_ptr Pointer to first G1 point (64 bytes)
 * @param point_a_len Length of first point (must be 64)
 * @param point_b_ptr Pointer to second G1 point (64 bytes)
 * @param point_b_len Length of second point (must be 64)
 * @return true if points are equal
 */
bool bb_ecc_bn254_g1_eq(
    const uint8_t* point_a_ptr,
    size_t point_a_len,
    const uint8_t* point_b_ptr,
    size_t point_b_len
);

/**
 * Check if a point is on the BN254 G1 curve
 * @param point_ptr Pointer to G1 point (64 bytes)
 * @param point_len Length of point (must be 64)
 * @return true if point is on curve
 */
bool bb_ecc_bn254_g1_is_on_curve(
    const uint8_t* point_ptr,
    size_t point_len
);

// ============================================================================
// BN254 G2 Curve Operations (Phase C)
// ============================================================================

/**
 * BN254 G2 point multiplication
 * @param point_ptr Pointer to G2 point (128 bytes)
 * @param point_len Length of point (must be 128)
 * @param scalar_ptr Pointer to scalar Fr (32 bytes)
 * @param scalar_len Length of scalar (must be 32)
 * @param out Output buffer (128 bytes for G2 point)
 * @return true on success
 */
bool bb_ecc_bn254_g2_mul(
    const uint8_t* point_ptr,
    size_t point_len,
    const uint8_t* scalar_ptr,
    size_t scalar_len,
    uint8_t* out
);

/**
 * BN254 G2 point addition
 * @param point_a_ptr Pointer to first G2 point (128 bytes)
 * @param point_a_len Length of first point (must be 128)
 * @param point_b_ptr Pointer to second G2 point (128 bytes)
 * @param point_b_len Length of second point (must be 128)
 * @param out Output buffer (128 bytes for G2 point)
 * @return true on success
 */
bool bb_ecc_bn254_g2_add(
    const uint8_t* point_a_ptr,
    size_t point_a_len,
    const uint8_t* point_b_ptr,
    size_t point_b_len,
    uint8_t* out
);

/**
 * BN254 G2 point negation
 * @param point_ptr Pointer to G2 point (128 bytes)
 * @param point_len Length of point (must be 128)
 * @param out Output buffer (128 bytes for G2 point)
 * @return true on success
 */
bool bb_ecc_bn254_g2_neg(
    const uint8_t* point_ptr,
    size_t point_len,
    uint8_t* out
);

/**
 * BN254 G2 point equality check
 * @param point_a_ptr Pointer to first G2 point (128 bytes)
 * @param point_a_len Length of first point (must be 128)
 * @param point_b_ptr Pointer to second G2 point (128 bytes)
 * @param point_b_len Length of second point (must be 128)
 * @return true if points are equal
 */
bool bb_ecc_bn254_g2_eq(
    const uint8_t* point_a_ptr,
    size_t point_a_len,
    const uint8_t* point_b_ptr,
    size_t point_b_len
);

// ============================================================================
// UltraHonk Circuit Proving (standalone Noir circuits)
// ============================================================================

/**
 * Prove a standalone ACIR circuit with UltraHonk backend.
 *
 * @param bytecode_ptr Circuit bytecode (gzipped or raw)
 * @param bytecode_len Length of bytecode
 * @param witness_ptr Binary witness data
 * @param witness_len Length of witness
 * @param result_out Output pointer for msgpack-serialized CircuitProveResponse
 *                   Contains: proof (Vec<Vec<u8>>), public_inputs (Vec<Vec<u8>>), vk
 *                   Caller must free with bb_free_buffer.
 * @param result_len_out Output pointer for result length
 * @return true on success, false on error
 */
bool bb_circuit_prove(
    const uint8_t* bytecode_ptr,
    size_t bytecode_len,
    const uint8_t* witness_ptr,
    size_t witness_len,
    uint8_t** result_out,
    size_t* result_len_out
);

/**
 * circuit_prove with an explicit proof flavor.
 *
 * @param oracle_hash_type 0 = poseidon2, 1 = keccak (EVM verifiers)
 * @param disable_zk true = the no-zk flavor EVM HonkVerifiers expect
 */
bool bb_circuit_prove_flavored(
    const uint8_t* bytecode_ptr,
    size_t bytecode_len,
    const uint8_t* witness_ptr,
    size_t witness_len,
    uint32_t oracle_hash_type,
    bool disable_zk,
    uint8_t** result_out,
    size_t* result_len_out
);

/**
 * Verify a standalone ACIR circuit proof with UltraHonk backend.
 *
 * @param vk_ptr Verification key buffer
 * @param vk_len Length of vk
 * @param public_inputs_ptr Concatenated public input fields (32 bytes each)
 * @param public_inputs_len Total length of public inputs buffer
 * @param proof_ptr Concatenated proof fields (32 bytes each)
 * @param proof_len Total length of proof buffer
 * @return true if proof is valid
 */
bool bb_circuit_verify(
    const uint8_t* vk_ptr,
    size_t vk_len,
    const uint8_t* public_inputs_ptr,
    size_t public_inputs_len,
    const uint8_t* proof_ptr,
    size_t proof_len
);

#ifdef __cplusplus
}
#endif

#endif // BBRN_H

