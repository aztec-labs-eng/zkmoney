// Stub implementations for ACIR serialization functions that are referenced by bb_rs
// but not actually used by bb-swift. These are safe to stub out since they're never called.

#include <stddef.h>
#include <stdint.h>

// Stub for acir_serialize_proof_into_fields
void acir_serialize_proof_into_fields(
    void* acir_composer_ptr,
    const uint8_t* proof_buf,
    const uint32_t* num_inner_public_inputs,
    uint8_t** out_ptr
) {
    // This function is never called by bb-swift, so it's safe to leave empty
    // If it were called, it would crash, but that would indicate a bug in bb-swift
    *out_ptr = NULL;
}

// Stub for acir_serialize_verification_key_into_fields
void acir_serialize_verification_key_into_fields(
    void* acir_composer_ptr,
    uint8_t** out_ptr
) {
    // This function is never called by bb-swift, so it's safe to leave empty
    // If it were called, it would crash, but that would indicate a bug in bb-swift
    *out_ptr = NULL;
} 