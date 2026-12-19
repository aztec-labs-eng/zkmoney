// Installs the Metal MSM (metal_msm.h) as barretenberg's BN254 MSM offload: the GPU sums the
// leading scalars of each large commitment while the CPU sums the rest.
#include "barretenberg/ecc/curves/bn254/bn254.hpp"
#include "barretenberg/ecc/scalar_multiplication/scalar_multiplication.hpp"

#include "metal_msm.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

namespace {

using bb::scalar_multiplication::Bn254MsmOffload;
using Element = bb::curve::BN254::Element;
using Fr = bb::curve::BN254::ScalarField;

struct Pending {
    void* handle;
    size_t num_jobs;
    size_t points;
    double fraction; // the share the jobs were cut at
    std::chrono::steady_clock::time_point submitted;
};

// ZKM_METAL_MSM_LOG=1 prints each offloaded call: its jobs and points, how long the CPU's part
// took, how long the CPU then waited for the GPU, and the GPU's own time.
const bool log_calls = std::getenv("ZKM_METAL_MSM_LOG") != nullptr;

// The GPU's share of an MSM. It starts at ZKM_METAL_MSM_SHARE, or one half, and after each call
// moves toward the share at which the GPU and the CPU would have finished together, so it fits
// whatever GPU and CPU a phone has. A ZKM_METAL_MSM_SHARE of 0 turns the GPU off.
const char* const fixed_share = std::getenv("ZKM_METAL_MSM_SHARE");
std::atomic<double> gpu_fraction{ fixed_share != nullptr ? std::atof(fixed_share) : 0.5 };

// Whether the GPU helps with these scalars. Barretenberg's CPU MSM skips zeros and is far quicker
// on small and repeated values, while the GPU's cost barely depends on the values, and a repeated
// value piles its points into one bucket that one GPU thread sums. So an MSM goes to the GPU only
// when most of 32 sampled scalars are nonzero, at least 128 bits long and distinct.
bool gpu_helps(const Fr* scalars, size_t size)
{
    constexpr size_t SAMPLES = 32;
    Fr seen[SAMPLES];
    size_t nonzero = 0;
    size_t cheap = 0;
    for (size_t i = 0; i < SAMPLES; ++i) {
        const Fr& scalar = scalars[i * (size / SAMPLES)];
        if (scalar.is_zero()) {
            continue;
        }
        bool repeated = false;
        for (size_t j = 0; j < nonzero && !repeated; ++j) {
            repeated = seen[j] == scalar;
        }
        if (repeated || static_cast<uint256_t>(scalar).get_msb() < 128) {
            ++cheap;
        }
        seen[nonzero++] = scalar;
    }
    return nonzero >= SAMPLES / 2 && cheap * 4 <= nonzero;
}

size_t share(const Fr* scalars, size_t size)
{
    // ponytail: below 2^14 points the GPU's fixed cost of about 2 ms loses to the CPU on an M5 Pro.
    if (size < (size_t{ 1 } << 14) || !gpu_helps(scalars, size)) {
        return 0;
    }
    const double fraction = gpu_fraction.load(std::memory_order_relaxed);
    return static_cast<size_t>(static_cast<double>(size) * fraction) & ~size_t{ 255 };
}

void* submit(const bb::curve::BN254::AffineElement* points,
             size_t num_points,
             const Bn254MsmOffload::Job* jobs,
             size_t num_jobs)
{
    const auto submitted = std::chrono::steady_clock::now();
    std::vector<bb_metal_msm_job> metal(num_jobs);
    size_t total = 0;
    for (size_t i = 0; i < num_jobs; ++i) {
        metal[i] = { jobs[i].scalars, jobs[i].point_offset, jobs[i].size };
        total += jobs[i].size;
    }
    void* handle = bb_metal_msm_submit(points, num_points, metal.data(), num_jobs);
    const double fraction = gpu_fraction.load(std::memory_order_relaxed);
    return handle == nullptr ? nullptr : new Pending{ handle, num_jobs, total, fraction, submitted };
}

/**
 * Moves the share toward the one that would have balanced this call. With GPU time proportional to
 * the share f and CPU time to 1 - f, and r the GPU's time over the CPU's, that share is
 * f / (f + r (1 - f)). When the CPU waited, the GPU finished `waited_ms` after it. Otherwise the
 * GPU's own clock gives its time, which the iOS simulator reports too short.
 */
void rebalance(double fraction, double cpu_ms, double waited_ms, double gpu_ms)
{
    if (fixed_share != nullptr || cpu_ms <= 0) {
        return;
    }
    const double r = waited_ms > 0.05 ? (cpu_ms + waited_ms) / cpu_ms : std::min(gpu_ms / cpu_ms, 1.0);
    const double balanced = fraction / (fraction + r * (1 - fraction));
    gpu_fraction.store(std::clamp(0.7 * fraction + 0.3 * balanced, 0.1, 0.9), std::memory_order_relaxed);
}

// The sum over windows of 2^(window start) times the window's sum, from the top window down.
Element from_windows(const bb_metal_msm_result& r)
{
    Element acc;
    acc.self_set_infinity();
    for (uint32_t w = r.num_windows; w-- > 0;) {
        if (w + 1 < r.num_windows) {
            const uint32_t width = r.window_bits + (w < r.wide_windows ? 1 : 0);
            for (uint32_t k = 0; k < width; ++k) {
                acc.self_dbl();
            }
        }
        Element sum;
        std::memcpy(&sum.x, &r.window_sums[w][0], 32);
        std::memcpy(&sum.y, &r.window_sums[w][4], 32);
        std::memcpy(&sum.z, &r.window_sums[w][8], 32);
        if (!sum.z.is_zero()) {
            acc += sum;
        }
    }
    return acc;
}

bool wait(void* handle, Element* sums)
{
    const Pending pending = *static_cast<Pending*>(handle);
    delete static_cast<Pending*>(handle);
    std::vector<bb_metal_msm_result> results(pending.num_jobs);
    const auto cpu_done = std::chrono::steady_clock::now();
    double gpu_ms = 0;
    if (bb_metal_msm_wait(pending.handle, results.data(), &gpu_ms) != 0) {
        return false;
    }
    using ms = std::chrono::duration<double, std::milli>;
    const double cpu_ms = ms(cpu_done - pending.submitted).count();
    const double waited_ms = ms(std::chrono::steady_clock::now() - cpu_done).count();
    rebalance(pending.fraction, cpu_ms, waited_ms, gpu_ms);
    if (log_calls) {
        std::fprintf(stderr,
                     "metal msm: %zu jobs, %zu points at %.2f, cpu %.2f ms, then waited %.2f ms, gpu %.2f ms\n",
                     pending.num_jobs,
                     pending.points,
                     pending.fraction,
                     cpu_ms,
                     waited_ms,
                     gpu_ms);
    }
    for (size_t i = 0; i < pending.num_jobs; ++i) {
        sums[i] = from_windows(results[i]);
    }
    return true;
}

const Bn254MsmOffload metal_offload{ share, submit, wait };

} // namespace

/**
 * Gives large commitment MSMs a GPU share, unless `low_memory`: the GPU copies each share's scalars.
 * The kernels compile in the background, and MSMs stay on the CPU until they are ready.
 */
void zkm_install_metal_msm(bool low_memory)
{
    if (!low_memory) {
        bb_metal_msm_prepare();
    }
    bb::scalar_multiplication::set_bn254_msm_offload(low_memory ? nullptr : &metal_offload);
}
