#pragma once
// Redirects acvm_* -> acvm_*_v5: the generation frameworks export the same
// C ABI, and pod TUs statically co-link into one app image, so the unsuffixed
// names would all bind ONE framework. Regenerate when the crate header changes
// (Scripts/build-generations.sh does).
#define acvm_begin_user_jsi acvm_begin_user_jsi_v5
#define acvm_exec_protocol_jsi acvm_exec_protocol_jsi_v5
#define acvm_free_buffer acvm_free_buffer_v5
#define acvm_resume_user_jsi acvm_resume_user_jsi_v5
