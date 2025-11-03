#ifndef ACVMRN_H
#define ACVMRN_H

#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

// Legacy Promise bridge APIs (DEPRECATED - use JSI APIs instead)
char* acvm_exec_protocol(const unsigned char* acir_ptr, size_t acir_len, const char* witness_json);
char* acvm_begin_user(const unsigned char* acir_ptr, size_t acir_len, const char* witness_json);
char* acvm_resume_user(const char* token_cstr, const char* responses_json);
void  acvm_free_cstr(char* s);

// JSI-optimized APIs (zero-copy ArrayBuffer communication)
// All MessagePack-encoded for efficiency

/**
 * Execute protocol circuit with JSI (zero-copy)
 * @param acir_ptr ACIR bytecode (zero-copy from JSI ArrayBuffer)
 * @param acir_len ACIR bytecode length
 * @param witness_msgpack_ptr MessagePack-encoded witness map [[index, hex_value], ...]
 * @param witness_msgpack_len MessagePack length
 * @param result_msgpack_ptr Output: MessagePack-encoded result {witness: [[index, hex_value], ...], durationMs: number}
 * @param result_msgpack_len Output: MessagePack length
 * @return true on success, false on error
 */
bool acvm_exec_protocol_jsi(
    const uint8_t* acir_ptr,
    size_t acir_len,
    const uint8_t* witness_msgpack_ptr,
    size_t witness_msgpack_len,
    uint8_t** result_msgpack_ptr,
    size_t* result_msgpack_len
);

/**
 * Begin user circuit execution with JSI (zero-copy)
 * @param acir_ptr ACIR bytecode (zero-copy from JSI ArrayBuffer)
 * @param acir_len ACIR bytecode length
 * @param witness_msgpack_ptr MessagePack-encoded witness map
 * @param witness_msgpack_len MessagePack length
 * @param result_msgpack_ptr Output: MessagePack-encoded BeginOrResumeResult
 * @param result_msgpack_len Output: MessagePack length
 * @return true on success, false on error
 */
bool acvm_begin_user_jsi(
    const uint8_t* acir_ptr,
    size_t acir_len,
    const uint8_t* witness_msgpack_ptr,
    size_t witness_msgpack_len,
    uint8_t** result_msgpack_ptr,
    size_t* result_msgpack_len
);

/**
 * Resume user circuit execution with JSI (zero-copy)
 * @param token Token from previous begin/resume call
 * @param responses_msgpack_ptr MessagePack-encoded foreign call responses
 * @param responses_msgpack_len MessagePack length
 * @param result_msgpack_ptr Output: MessagePack-encoded BeginOrResumeResult
 * @param result_msgpack_len Output: MessagePack length
 * @return true on success, false on error
 */
bool acvm_resume_user_jsi(
    const char* token,
    const uint8_t* responses_msgpack_ptr,
    size_t responses_msgpack_len,
    uint8_t** result_msgpack_ptr,
    size_t* result_msgpack_len
);

/**
 * Free buffer allocated by JSI functions
 * @param ptr Buffer pointer
 * @param len Buffer length
 */
void acvm_free_buffer(uint8_t* ptr, size_t len);

#ifdef __cplusplus
}
#endif

#endif /* ACVMRN_H */


