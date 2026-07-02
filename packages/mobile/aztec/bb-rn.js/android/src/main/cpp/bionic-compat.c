/*
 * Bionic compatibility shims for the prebuilt Barretenberg archive.
 *
 * aztec-packages builds barretenberg-static-<arch>-android.tar.gz with
 * `zig cc` against a headers-only NDK sysroot and never links it, so the
 * objects reference a handful of glibc/musl-flavored libc symbols (and
 * post-API-24 bionic additions) that bionic does not provide at our
 * minSdk. These small shims satisfy them.
 */

#include <ctype.h>
#include <errno.h>
#include <locale.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <unistd.h>

/* glibc: errno access goes through __errno_location; bionic calls it __errno. */
int* __errno_location(void) {
  return __errno();
}

/* Resolver re-init; nothing on the Barretenberg mobile paths does DNS. */
int __res_init(void) {
  return 0;
}

/* bionic gains aligned_alloc at API 28; provide it for the API-24 link. */
void* aligned_alloc(size_t alignment, size_t size) {
  void* ptr = NULL;
  if (posix_memalign(&ptr, alignment < sizeof(void*) ? sizeof(void*) : alignment, size) != 0) {
    return NULL;
  }
  return ptr;
}

int bcmp(const void* a, const void* b, size_t n) {
  return memcmp(a, b, n);
}

/* bionic gains the getrandom wrapper at API 28; the syscall exists earlier. */
ssize_t getrandom(void* buf, size_t buflen, unsigned int flags) {
  return syscall(__NR_getrandom, buf, buflen, flags);
}

/* bionic gains the *_l variants at API 26; Barretenberg never sets a custom
 * locale, so the default-locale functions are equivalent. bionic's headers
 * already provide static-inline shims under these names at minSdk 24, so the
 * out-of-line symbols are emitted via asm labels to avoid redefinition. */
double bb_compat_strtod_l(const char* nptr, char** endptr, locale_t locale) __asm__("strtod_l");
double bb_compat_strtod_l(const char* nptr, char** endptr,
                          locale_t locale __attribute__((unused))) {
  return strtod(nptr, endptr);
}

float bb_compat_strtof_l(const char* nptr, char** endptr, locale_t locale) __asm__("strtof_l");
float bb_compat_strtof_l(const char* nptr, char** endptr,
                         locale_t locale __attribute__((unused))) {
  return strtof(nptr, endptr);
}

/*
 * glibc ctype table ABI. Code compiled against glibc/musl headers reads
 * character classes through __ctype_b_loc() / __ctype_tolower_loc().
 * Tables cover indices [-128, 255] per the glibc contract.
 */

#define GLIBC_ISupper 0x0100
#define GLIBC_ISlower 0x0200
#define GLIBC_ISalpha 0x0400
#define GLIBC_ISdigit 0x0800
#define GLIBC_ISxdigit 0x1000
#define GLIBC_ISspace 0x2000
#define GLIBC_ISprint 0x4000
#define GLIBC_ISgraph 0x8000
#define GLIBC_ISblank 0x0001
#define GLIBC_IScntrl 0x0002
#define GLIBC_ISpunct 0x0004
#define GLIBC_ISalnum 0x0008

static unsigned short g_ctype_b_table[384];
static const unsigned short* g_ctype_b_ptr = g_ctype_b_table + 128;
static int32_t g_ctype_tolower_table[384];
static const int32_t* g_ctype_tolower_ptr = g_ctype_tolower_table + 128;

__attribute__((constructor)) static void init_ctype_tables(void) {
  for (int i = -128; i < 256; i++) {
    int c = i < 0 ? i + 256 : i; /* glibc replicates the high half below zero */
    unsigned short flags = 0;
    if (isupper(c)) flags |= GLIBC_ISupper;
    if (islower(c)) flags |= GLIBC_ISlower;
    if (isalpha(c)) flags |= GLIBC_ISalpha;
    if (isdigit(c)) flags |= GLIBC_ISdigit;
    if (isxdigit(c)) flags |= GLIBC_ISxdigit;
    if (isspace(c)) flags |= GLIBC_ISspace;
    if (isprint(c)) flags |= GLIBC_ISprint;
    if (isgraph(c)) flags |= GLIBC_ISgraph;
    if (isblank(c)) flags |= GLIBC_ISblank;
    if (iscntrl(c)) flags |= GLIBC_IScntrl;
    if (ispunct(c)) flags |= GLIBC_ISpunct;
    if (isalnum(c)) flags |= GLIBC_ISalnum;
    g_ctype_b_table[i + 128] = flags;
    g_ctype_tolower_table[i + 128] = tolower(c);
  }
}

const unsigned short** __ctype_b_loc(void) {
  return &g_ctype_b_ptr;
}

const int32_t** __ctype_tolower_loc(void) {
  return &g_ctype_tolower_ptr;
}
