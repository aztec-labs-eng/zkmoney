#include "zkm_prover.h"

#include "barretenberg/api/api_chonk.hpp"
#include "barretenberg/polynomials/backing_memory.hpp"
#include "barretenberg/srs/global_crs.hpp"

#include <cstdio>
#include <exception>
#include <filesystem>
#include <mutex>

namespace {

void prove(const std::filesystem::path& inputs,
           const std::filesystem::path& out,
           const std::filesystem::path& crs,
           bool low_memory)
{
    // This copy of barretenberg keeps one memory mode and one CRS, so its proofs take turns.
    static std::mutex turn;
    const std::lock_guard<std::mutex> lock(turn);

    std::filesystem::create_directories(out);
    set_slow_low_memory(low_memory);
    bb::srs::init_net_crs_factory(crs);
    bb::API::Flags flags;
    flags.scheme = "chonk";
    bb::ChonkAPI api;
    api.prove(flags, inputs, out);
    // proof_stats writes the compressed proof beside its statistics, as `<statistics>.bin`.
    api.proof_stats(out / "proof", out / "proof.stats");
    std::filesystem::rename(out / "proof.stats.bin", out / "proof.compressed");
    std::filesystem::remove(out / "proof.stats");
}

} // namespace

extern "C" __attribute__((visibility("default"))) int ZKM_PROVE(const char* inputs_path,
                                                                const char* out_dir,
                                                                const char* crs_dir,
                                                                int low_memory,
                                                                char* err,
                                                                int err_len)
{
    const auto fail = [&](const char* reason) {
        if (err != nullptr && err_len > 0) {
            std::snprintf(err, static_cast<size_t>(err_len), "%s", reason);
        }
        return 1;
    };
    if (inputs_path == nullptr || out_dir == nullptr || crs_dir == nullptr) {
        return fail("a path argument is null");
    }
    try {
        prove(inputs_path, out_dir, crs_dir, low_memory != 0);
        return 0;
    } catch (const std::exception& e) {
        return fail(e.what());
    } catch (...) {
        return fail("unknown error");
    }
}
