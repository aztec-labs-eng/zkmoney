#include "zkm_prover.h"

#include "barretenberg/api/api_chonk.hpp"
#include "barretenberg/api/file_io.hpp"
#include "barretenberg/bbapi/bbapi_chonk.hpp"
#include "barretenberg/chonk/chonk_step_processor.hpp"
#include "barretenberg/chonk/private_execution_steps.hpp"
#include "barretenberg/polynomials/backing_memory.hpp"
#include "barretenberg/srs/global_crs.hpp"

#include <cstdio>
#include <exception>
#include <filesystem>
#include <initializer_list>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>

#ifdef ZKM_METAL
void zkm_install_metal_msm(bool low_memory); // src/metal/metal_offload.cpp
#endif

namespace {

// A streamed proof writes Chonk's private list of circuit kinds. An explicit template
// instantiation skips access checks, so it may name private members. A barretenberg pin bump must
// check that `ChonkStepProcessor::ivc` and `Chonk::circuit_kinds` still exist, and that Chonk still
// reads a kind only when it accumulates that circuit or the one before it.
template <typename Tag, typename Tag::Type Member> struct PrivateMember {
    friend typename Tag::Type get(Tag) { return Member; }
};
struct ChonkStepProcessorIvc {
    using Type = std::shared_ptr<bb::Chonk> bb::ChonkStepProcessor::*;
    friend Type get(ChonkStepProcessorIvc);
};
struct ChonkCircuitKinds {
    using Type = std::vector<bb::CircuitKind> bb::Chonk::*;
    friend Type get(ChonkCircuitKinds);
};
template struct PrivateMember<ChonkStepProcessorIvc, &bb::ChonkStepProcessor::ivc>;
template struct PrivateMember<ChonkCircuitKinds, &bb::Chonk::circuit_kinds>;

// This copy of barretenberg keeps one memory mode and one CRS, so its proofs take turns.
std::mutex turn;

/** Writes the compressed form of the proof in `out`, beside it. */
void write_compressed(const std::filesystem::path& out)
{
    // proof_stats writes the compressed proof beside its statistics, as `<statistics>.bin`.
    bb::ChonkAPI api;
    api.proof_stats(out / "proof", out / "proof.stats");
    std::filesystem::rename(out / "proof.stats.bin", out / "proof.compressed");
    std::filesystem::remove(out / "proof.stats");
}

void prove(const std::filesystem::path& inputs,
           const std::filesystem::path& out,
           const std::filesystem::path& crs,
           bool low_memory)
{
    const std::lock_guard<std::mutex> lock(turn);

    std::filesystem::create_directories(out);
    slow_low_memory = low_memory;
    bb::srs::init_net_crs_factory(crs);
#ifdef ZKM_METAL
    zkm_install_metal_msm(low_memory);
#endif
    bb::API::Flags flags;
    flags.scheme = "chonk";
    bb::ChonkAPI api;
    api.prove(flags, inputs, out);
    write_compressed(out);
}

/**
 * The length of a streamed proof's list of kinds. A stream holds one circuit fewer, and a
 * transaction far fewer.
 */
constexpr size_t MAX_STREAMED_CIRCUITS = 64;

/**
 * A proof whose steps arrive one at a time. Chonk needs the next circuit's kind to accumulate a
 * circuit, so each step waits in `held` until the next one arrives.
 */
struct Stream {
    bb::bbapi::BBApiRequest request;
    /** Empty only before the first step: a step that fails ends the stream. */
    std::optional<bb::PrivateExecutionStepRaw> held;
    size_t accumulated = 0;
};
std::unique_ptr<Stream> stream;

/**
 * Accumulates the held step. Chonk takes every circuit's kind when it starts, but the PXE learns
 * how many resets a transaction needs only as it goes. So the stream starts with placeholder kinds
 * and writes the next circuit's kind just before Chonk reads it.
 */
void accumulate_held(Stream& s, bb::CircuitKind next)
{
    auto& processor = *s.request.ivc_in_progress;
    auto& kinds = *(processor.*get(ChonkStepProcessorIvc{})).*get(ChonkCircuitKinds{});
    if (s.accumulated + 1 >= kinds.size()) {
        throw std::runtime_error("the streamed proof has too many circuits");
    }
    auto step = std::move(*s.held);
    s.held.reset();
    kinds[s.accumulated + 1] = next;
    step.self_decompress();
    bb::bbapi::ChonkLoad{ .circuit = { .name = step.function_name,
                                       .bytecode = std::move(step.bytecode),
                                       .verification_key = std::move(step.vk) },
                          .kind = step.kind }
        .execute(s.request);
    bb::bbapi::ChonkAccumulate{ .witness = std::move(step.witness) }.execute(s.request);
    s.accumulated++;
}

void start_stream(const std::filesystem::path& crs)
{
    stream = std::make_unique<Stream>();
    slow_low_memory = false;
    bb::srs::init_net_crs_factory(crs);
#ifdef ZKM_METAL
    zkm_install_metal_msm(false);
#endif
    // Chonk refuses a list that does not start with an app and end with the hiding kernel.
    std::vector<bb::CircuitKind> kinds(MAX_STREAMED_CIRCUITS, bb::CircuitKind::Kernel);
    kinds.front() = bb::CircuitKind::App;
    kinds.back() = bb::CircuitKind::HidingKernel;
    bb::bbapi::ChonkStart{ .kinds = std::move(kinds) }.execute(stream->request);
}

void stream_step(const std::filesystem::path& step, const std::filesystem::path& crs, bool first)
{
    const std::lock_guard<std::mutex> lock(turn);
    try {
        if (first) {
            start_stream(crs);
        }
        if (!stream) {
            throw std::runtime_error("no streamed proof is open");
        }
        auto steps = bb::PrivateExecutionStepRaw::load(step);
        if (steps.size() != 1) {
            throw std::runtime_error("a streamed step file must hold one step");
        }
        if (stream->held) {
            accumulate_held(*stream, steps.front().kind);
        }
        stream->held = std::move(steps.front());
    } catch (...) {
        stream.reset();
        throw;
    }
}

void stream_finish(const std::filesystem::path& out)
{
    const std::lock_guard<std::mutex> lock(turn);
    if (!stream) {
        throw std::runtime_error("no streamed proof is open");
    }
    const auto open = std::move(stream);
    accumulate_held(*open, bb::CircuitKind::None);
    const auto proof = bb::bbapi::ChonkProve{}.execute(open->request).proof;
    std::filesystem::create_directories(out);
    bb::write_file(out / "proof", to_buffer(proof.to_field_elements()));
    write_compressed(out);
}

/** Runs `body` and returns 0, or writes why it threw into `err` and returns 1. */
template <typename Body> int guarded(char* err, int err_len, Body body)
{
    const auto fail = [&](const char* reason) {
        if (err != nullptr && err_len > 0) {
            std::snprintf(err, static_cast<size_t>(err_len), "%s", reason);
        }
        return 1;
    };
    try {
        body();
        return 0;
    } catch (const std::exception& e) {
        return fail(e.what());
    } catch (...) {
        return fail("unknown error");
    }
}

void require_paths(std::initializer_list<const char*> paths)
{
    for (const auto* path : paths) {
        if (path == nullptr) {
            throw std::runtime_error("a path argument is null");
        }
    }
}

} // namespace

extern "C" __attribute__((visibility("default"))) int ZKM_PROVE(const char* inputs_path,
                                                                const char* out_dir,
                                                                const char* crs_dir,
                                                                int low_memory,
                                                                char* err,
                                                                int err_len)
{
    return guarded(err, err_len, [&] {
        require_paths({ inputs_path, out_dir, crs_dir });
        prove(inputs_path, out_dir, crs_dir, low_memory != 0);
    });
}

extern "C" __attribute__((visibility("default"))) int ZKM_STREAM_STEP(
    const char* step_path, const char* crs_dir, int first, char* err, int err_len)
{
    return guarded(err, err_len, [&] {
        require_paths({ step_path, crs_dir });
        stream_step(step_path, crs_dir, first != 0);
    });
}

extern "C" __attribute__((visibility("default"))) int ZKM_STREAM_FINISH(const char* out_dir,
                                                                        char* err,
                                                                        int err_len)
{
    return guarded(err, err_len, [&] {
        require_paths({ out_dir });
        stream_finish(out_dir);
    });
}
