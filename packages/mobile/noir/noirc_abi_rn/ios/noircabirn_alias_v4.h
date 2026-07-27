#pragma once
// Redirects noirc_abi_* -> noirc_abi_*_v4: the generation frameworks export the same
// C ABI, and pod TUs statically co-link into one app image, so the unsuffixed
// names would all bind ONE framework. Regenerate when the crate header changes
// (Scripts/build-generations.sh does).
#define noirc_abi_decode_error_jsi noirc_abi_decode_error_jsi_v4
#define noirc_abi_decode_jsi noirc_abi_decode_jsi_v4
#define noirc_abi_encode_jsi noirc_abi_encode_jsi_v4
#define noirc_abi_free_buffer noirc_abi_free_buffer_v4
#define noirc_abi_serialize_witness_jsi noirc_abi_serialize_witness_jsi_v4
