#ifndef ACVMRN_H
#define ACVMRN_H

#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

char* acvm_exec_protocol(const unsigned char* acir_ptr, size_t acir_len, const char* witness_json);
char* acvm_begin_user(const unsigned char* acir_ptr, size_t acir_len, const char* witness_json);
char* acvm_resume_user(const char* token_cstr, const char* responses_json);
void  acvm_free_cstr(char* s);

#ifdef __cplusplus
}
#endif

#endif /* ACVMRN_H */


