#ifndef NOIRC_ABI_RN_H
#define NOIRC_ABI_RN_H

#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

// ============================================================================
// JSI-optimized APIs (zero-copy ArrayBuffer communication)
// All MessagePack-encoded for efficiency
// ============================================================================

/**
 * Serialize witness with JSI (zero-copy)
 * @param witness_msgpack MessagePack-encoded witness map [[index, hex_value], ...]
 * @param witness_len MessagePack length
 * @param result_out Output: Raw binary witness data
 * @param result_len_out Output: Binary data length
 * @return true on success, false on error
 */
bool noirc_abi_serialize_witness_jsi(
    const uint8_t* witness_msgpack,
    size_t witness_len,
    uint8_t** result_out,
    size_t* result_len_out
);

/**
 * ABI encode with JSI (zero-copy)
 * @param abi_msgpack MessagePack-encoded ABI
 * @param abi_len MessagePack length
 * @param inputs_msgpack MessagePack-encoded inputs
 * @param inputs_len MessagePack length
 * @param result_out Output: MessagePack-encoded witness [[index, hex], ...]
 * @param result_len_out Output: MessagePack length
 * @return true on success, false on error
 */
bool noirc_abi_encode_jsi(
    const uint8_t* abi_msgpack,
    size_t abi_len,
    const uint8_t* inputs_msgpack,
    size_t inputs_len,
    uint8_t** result_out,
    size_t* result_len_out
);

/**
 * ABI decode with JSI (zero-copy)
 * @param abi_msgpack MessagePack-encoded ABI
 * @param abi_len MessagePack length
 * @param witness_msgpack MessagePack-encoded witness map
 * @param witness_len MessagePack length
 * @param result_out Output: MessagePack-encoded {inputs, return_value}
 * @param result_len_out Output: MessagePack length
 * @return true on success, false on error
 */
bool noirc_abi_decode_jsi(
    const uint8_t* abi_msgpack,
    size_t abi_len,
    const uint8_t* witness_msgpack,
    size_t witness_len,
    uint8_t** result_out,
    size_t* result_len_out
);

/**
 * ABI decode error (SYNCHRONOUS - for error path only)
 * Decodes an assertion error payload using the ABI error_types.
 * @param input_json JSON string: {"error_types": {...}, "selector": "123", "data": ["0x...", ...]}
 * @param input_len JSON string length
 * @param result_out Output: JSON result (string or object)
 * @param result_len_out Output: JSON result length
 * @return true on success, false on error
 */
bool noirc_abi_decode_error_jsi(
    const uint8_t* input_json,
    size_t input_len,
    uint8_t** result_out,
    size_t* result_len_out
);

/**
 * Free buffer allocated by JSI functions
 * @param ptr Buffer pointer
 * @param len Buffer length
 */
void noirc_abi_free_buffer(uint8_t* ptr, size_t len);

#ifdef __cplusplus
}
#endif

#endif /* NOIRC_ABI_RN_H */
