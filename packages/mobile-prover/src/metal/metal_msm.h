// BN254 G1 multi-scalar multiplication on an Apple GPU through Metal.
//
// The interface is plain C, so the Objective-C++ host (metal_msm.mm) shares no C++ types with
// barretenberg, which the mobile builds compile against another C++ standard library.
#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** The most windows one MSM produces: 255 bits at the smallest window, 8 bits. */
#define BB_METAL_MSM_MAX_WINDOWS 32

/** One MSM: `n` scalars against the points from `point_offset` on. */
typedef struct bb_metal_msm_job {
    /** `n` BN254 scalars in barretenberg's memory form: Montgomery, 4 little-endian 64-bit limbs. */
    const void* scalars;
    uint64_t point_offset;
    uint64_t n;
} bb_metal_msm_job;

/**
 * One MSM's answer: a Jacobian point (x, y, z in Montgomery form) per window, z = 0 for infinity.
 * Window w is `window_bits` wide, plus one bit for the first `wide_windows` windows.
 */
typedef struct bb_metal_msm_result {
    uint32_t window_bits;
    uint32_t wide_windows;
    uint32_t num_windows;
    uint64_t window_sums[BB_METAL_MSM_MAX_WINDOWS][12];
} bb_metal_msm_result;

/** Compiles the kernels if it has not, then returns 1 when they run on this device, else 0. */
int bb_metal_msm_available(void);

/** Starts bb_metal_msm_available on a background queue and returns at once. */
void bb_metal_msm_prepare(void);

/**
 * Starts `num_jobs` MSMs over `points`: BN254 affine points in barretenberg's memory form (x then y,
 * Montgomery, 64 bytes each). It copies the scalars before it returns, so the caller may change
 * them at once. Returns a handle for bb_metal_msm_wait, or NULL when the GPU cannot take the jobs,
 * as before the kernels compile.
 */
void* bb_metal_msm_submit(const void* points, uint64_t num_points, const bb_metal_msm_job* jobs, uint64_t num_jobs);

/**
 * Waits for a submit's jobs, writes one result per job and frees the handle. Writes the GPU's time
 * on the jobs to `gpu_ms` unless it is NULL. Returns 0 on success.
 */
int bb_metal_msm_wait(void* handle, bb_metal_msm_result* results, double* gpu_ms);

#ifdef __cplusplus
}
#endif
