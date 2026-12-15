// Checks the Metal MSM against barretenberg's CPU MSM on this Mac and times both, alone and with the
// GPU taking a share of each MSM while the CPU runs the rest. Built and run by metal_msm_bench.sh.
//
// Usage: metal_msm_bench <crs folder> [log2 sizes...]   (default sizes: 12 14 15 16 17 18)
// Env:   BENCH_REPS (default 7), BENCH_SPLITS (GPU shares in percent, default "25 40 50")
#include "barretenberg/ecc/curves/bn254/bn254.hpp"
#include "barretenberg/ecc/scalar_multiplication/scalar_multiplication.hpp"
#include "barretenberg/polynomials/polynomial.hpp"
#include "barretenberg/srs/global_crs.hpp"

#include "../src/metal/metal_msm.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <sstream>
#include <string>
#include <vector>

using Curve = bb::curve::BN254;
using Fr = Curve::ScalarField;
using Element = Curve::Element;
using Affine = Curve::AffineElement;

namespace {

// Sum over windows of 2^(start of w) S_w, high window first.
Element from_windows(const bb_metal_msm_result& r)
{
    Element acc;
    acc.self_set_infinity();
    for (int w = static_cast<int>(r.num_windows) - 1; w >= 0; --w) {
        const uint32_t width = r.window_bits + (static_cast<uint32_t>(w) < r.wide_windows ? 1 : 0);
        for (uint32_t k = 0; w + 1 < static_cast<int>(r.num_windows) && k < width; ++k) {
            acc.self_dbl();
        }
        Element s;
        std::memcpy(&s.x, &r.window_sums[w][0], 32);
        std::memcpy(&s.y, &r.window_sums[w][4], 32);
        std::memcpy(&s.z, &r.window_sums[w][8], 32);
        if (s.z.is_zero()) {
            continue;
        }
        acc += s;
    }
    return acc;
}

double ms_since(std::chrono::steady_clock::time_point t0)
{
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
}

double median_ms(size_t reps, const std::function<void()>& body)
{
    body(); // warm-up: first GPU use compiles pipelines and uploads the points
    std::vector<double> t;
    for (size_t i = 0; i < reps; ++i) {
        const auto t0 = std::chrono::steady_clock::now();
        body();
        t.push_back(ms_since(t0));
    }
    std::sort(t.begin(), t.end());
    return t[t.size() / 2];
}

std::vector<Fr> make_scalars(const std::string& shape, size_t n)
{
    std::vector<Fr> s(n);
    std::vector<Fr> pool(1024);
    for (auto& p : pool) {
        p = Fr::random_element();
    }
    for (size_t i = 0; i < n; ++i) {
        const uint64_t r = bb::numeric::get_debug_randomness().get_random_uint64();
        if (shape == "random") {
            s[i] = Fr::random_element();
        } else if (shape == "small") {
            s[i] = (r % 10 == 0) ? Fr(0) : Fr(r & 0xfffff);
        } else if (shape == "bits") { // one bucket holds half the points
            s[i] = Fr(r & 1);
        } else { // "wire": many zeros, many repeats
            s[i] = (r % 10 < 3) ? Fr(0) : pool[r % pool.size()];
        }
    }
    return s;
}

} // namespace

int main(int argc, char** argv)
{
    if (argc < 2) {
        std::fprintf(stderr, "usage: metal_msm_bench <crs folder> [log2 sizes...]\n");
        return 2;
    }
    std::vector<size_t> logs;
    for (int i = 2; i < argc; ++i) {
        logs.push_back(std::strtoul(argv[i], nullptr, 10));
    }
    if (logs.empty()) {
        logs = { 12, 14, 15, 16, 17, 18 };
    }
    const size_t reps = std::getenv("BENCH_REPS") ? std::strtoul(std::getenv("BENCH_REPS"), nullptr, 10) : 7;
    std::vector<size_t> splits = { 25, 40, 50 };
    if (const char* e = std::getenv("BENCH_SPLITS")) {
        splits.clear();
        std::istringstream in(e);
        for (size_t v; in >> v;) {
            splits.push_back(v);
        }
    }
    if (bb_metal_msm_available() == 0) {
        std::fprintf(stderr, "no Metal GPU\n");
        return 1;
    }

    const size_t max_n = size_t{ 1 } << *std::max_element(logs.begin(), logs.end());
    bb::srs::init_file_crs_factory(argv[1]);
    auto crs = bb::srs::get_crs_factory<Curve>()->get_crs(max_n);
    std::span<Affine> points = crs->get_monomial_points();

    std::printf("%-7s %-7s %9s %9s %7s", "shape", "n", "cpu ms", "gpu ms", "gpu/cpu");
    for (size_t s : splits) {
        std::printf("  split%-3zu", s);
    }
    std::printf("  check\n");

    int failures = 0;
    for (const std::string shape : { "random", "small", "wire", "bits" }) {
        for (size_t lg : logs) {
            const size_t n = size_t{ 1 } << lg;
            std::vector<Fr> scalars = make_scalars(shape, n);
            bb::PolynomialSpan<const Fr> all(0, scalars);

            Element cpu_result;
            const double cpu_ms =
                median_ms(reps, [&] { cpu_result = bb::scalar_multiplication::pippenger_unsafe<Curve>(all, points); });

            Element gpu_result;
            const double gpu_ms = median_ms(reps, [&] {
                bb_metal_msm_job job{ scalars.data(), 0, n };
                bb_metal_msm_result result;
                void* h = bb_metal_msm_submit(points.data(), points.size(), &job, 1);
                if (h == nullptr || bb_metal_msm_wait(h, &result, nullptr) != 0) {
                    std::abort();
                }
                gpu_result = from_windows(result);
            });
            bool ok = gpu_result == cpu_result;

            std::printf("%-7s 2^%-5zu %9.2f %9.2f %7.2f", shape.c_str(), lg, cpu_ms, gpu_ms, gpu_ms / cpu_ms);
            for (size_t pct : splits) {
                const size_t k = (n * pct / 100) & ~size_t{ 255 };
                Element split_result;
                double t_submit = 0, t_cpu = 0, t_wait = 0;
                const double split_ms = median_ms(reps, [&] {
                    const auto t0 = std::chrono::steady_clock::now();
                    bb_metal_msm_job job{ scalars.data(), 0, k };
                    void* h = bb_metal_msm_submit(points.data(), points.size(), &job, 1);
                    t_submit = ms_since(t0);
                    bb::PolynomialSpan<const Fr> rest(k, std::span<const Fr>(scalars).subspan(k));
                    Element cpu_part = bb::scalar_multiplication::pippenger_unsafe<Curve>(rest, points);
                    t_cpu = ms_since(t0);
                    bb_metal_msm_result result;
                    if (h == nullptr || bb_metal_msm_wait(h, &result, nullptr) != 0) {
                        std::abort();
                    }
                    t_wait = ms_since(t0);
                    split_result = cpu_part + from_windows(result);
                });
                if (std::getenv("BENCH_TRACE") != nullptr) {
                    std::fprintf(stderr,
                                 "    split%zu: submit %.2f, cpu done %.2f, gpu done %.2f ms\n",
                                 pct,
                                 t_submit,
                                 t_cpu,
                                 t_wait);
                }
                ok = ok && split_result == cpu_result;
                std::printf("  %8.2f", split_ms);
            }
            std::printf("  %s\n", ok ? "ok" : "MISMATCH");
            std::fflush(stdout);
            failures += ok ? 0 : 1;
        }
    }
    return failures == 0 ? 0 : 1;
}
