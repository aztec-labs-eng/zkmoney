#ifndef NOIRC_ABI_RN_H
#define NOIRC_ABI_RN_H

#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

// Serialize witness map to binary format (returns JSON with base64 data)
char* noirc_abi_serialize_witness(const char* witness_json);

// Decode error from assertion payload
char* noirc_abi_decode_error(const char* abi_json, const char* payload_json);

// Encode inputs according to ABI
char* noirc_abi_encode(const char* abi_json, const char* inputs_json);

// Decode witness according to ABI
char* noirc_abi_decode(const char* abi_json, const char* witness_json);

// Free C string returned by Rust
void noirc_abi_free_cstr(char* s);

#ifdef __cplusplus
}
#endif

#endif // NOIRC_ABI_RN_H

