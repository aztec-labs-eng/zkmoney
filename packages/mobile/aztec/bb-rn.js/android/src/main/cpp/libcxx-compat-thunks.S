/*
 * Mangling-compat thunk for the prebuilt Barretenberg archive.
 *
 * Barretenberg's objects were compiled against zig's generic-linux headers
 * where mbstate_t is `struct __mbstate_t`, so the out-of-line
 * basic_streambuf<char>::seekpos they reference mangles with `11__mbstate_t`.
 * The zig-built libc++ we link (compiled against bionic headers) exports the
 * identical function under the `9mbstate_t` mangling. Same layout, same ABI —
 * a tail-branch alias bridges the name difference.
 */

.text
.global _ZNSt3__115basic_streambufIcNS_11char_traitsIcEEE7seekposENS_4fposI11__mbstate_tEEj
_ZNSt3__115basic_streambufIcNS_11char_traitsIcEEE7seekposENS_4fposI11__mbstate_tEEj:
#if defined(__aarch64__)
    b _ZNSt3__115basic_streambufIcNS_11char_traitsIcEEE7seekposENS_4fposI9mbstate_tEEj
#elif defined(__x86_64__)
    jmp _ZNSt3__115basic_streambufIcNS_11char_traitsIcEEE7seekposENS_4fposI9mbstate_tEEj
#else
#error "Unsupported ABI for libcxx-compat-thunks"
#endif
