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
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>

// Chonk takes every circuit's kind when it starts, but the PXE learns how many resets a
// transaction needs only as it goes. Chonk reads a circuit's kind only when it accumulates that
// circuit or the one before it, so a streamed proof starts with a placeholder list and writes each
// kind in just before Chonk reads it. An explicit instantiation may name private members, which is
// how this file reaches the list.
namespace {

template <typename Tag, typename Tag::Type Member> struct Reach {
    friend typename Tag::Type reach(Tag) { return Member; }
};
struct ProcessorIvc {
    using Type = std::shared_ptr<bb::Chonk> bb::ChonkStepProcessor::*;
    friend Type reach(ProcessorIvc);
};
struct ChonkKinds {
    using Type = std::vector<bb::CircuitKind> bb::Chonk::*;
    friend Type reach(ChonkKinds);
};
template struct Reach<ProcessorIvc, &bb::ChonkStepProcessor::ivc>;
template struct Reach<ChonkKinds, &bb::Chonk::circuit_kinds>;

// This copy of barretenberg keeps one memory mode and one CRS, so its proofs take turns.
std::mutex turn;

void prove(const std::filesystem::path& inputs,
           const std::filesystem::path& out,
           const std::filesystem::path& crs,
           bool low_memory)
{
    const std::lock_guard<std::mutex> lock(turn);

    std::filesystem::create_directories(out);
    slow_low_memory = low_memory;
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

/** The longest stack a streamed proof takes. A transaction has far fewer circuits. */
constexpr size_t MAX_STREAMED_CIRCUITS = 64;

/** A proof whose steps arrive one at a time. The last step waits until the next one names its kind. */
struct Stream {
    bb::bbapi::BBApiRequest request;
    std::optional<bb::PrivateExecutionStepRaw> held;
    size_t accumulated = 0;
};
std::unique_ptr<Stream> stream;

void accumulate_held(Stream& s, bb::CircuitKind next)
{
    auto& processor = *s.request.ivc_in_progress;
    auto& kinds = *(processor.*reach(ProcessorIvc{})).*reach(ChonkKinds{});
    if (s.accumulated + 1 >= kinds.size()) {
        throw std::runtime_error("the streamed proof has too many circuits");
    }
    auto step = std::move(*s.held);
    s.held.reset();
    kinds[s.accumulated] = step.kind;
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

void stream_step(const std::filesystem::path& step, const std::filesystem::path& crs, bool first)
{
    const std::lock_guard<std::mutex> lock(turn);
    if (first) {
        stream = std::make_unique<Stream>();
        slow_low_memory = false;
        bb::srs::init_net_crs_factory(crs);
        std::vector<bb::CircuitKind> kinds(MAX_STREAMED_CIRCUITS, bb::CircuitKind::Kernel);
        kinds.front() = bb::CircuitKind::App;
        kinds.back() = bb::CircuitKind::HidingKernel;
        bb::bbapi::ChonkStart{ .kinds = std::move(kinds) }.execute(stream->request);
    }
    if (!stream) {
        throw std::runtime_error("no streamed proof is open");
    }
    try {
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
    if (!stream || !stream->held) {
        throw std::runtime_error("no streamed proof is open");
    }
    const auto open = std::move(stream);
    accumulate_held(*open, bb::CircuitKind::None);
    const auto proof = bb::bbapi::ChonkProve{}.execute(open->request).proof;
    std::filesystem::create_directories(out);
    bb::write_file(out / "proof", to_buffer(proof.to_field_elements()));
    bb::ChonkAPI api;
    api.proof_stats(out / "proof", out / "proof.stats");
    std::filesystem::rename(out / "proof.stats.bin", out / "proof.compressed");
    std::filesystem::remove(out / "proof.stats");
}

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

} // namespace

extern "C" __attribute__((visibility("default"))) int ZKM_STREAM_STEP(
    const char* step_path, const char* crs_dir, int first, char* err, int err_len)
{
    if (step_path == nullptr || crs_dir == nullptr) {
        return guarded(err, err_len, [] { throw std::runtime_error("a path argument is null"); });
    }
    return guarded(err, err_len, [&] { stream_step(step_path, crs_dir, first != 0); });
}

extern "C" __attribute__((visibility("default"))) int ZKM_STREAM_FINISH(const char* out_dir, char* err, int err_len)
{
    if (out_dir == nullptr) {
        return guarded(err, err_len, [] { throw std::runtime_error("a path argument is null"); });
    }
    return guarded(err, err_len, [&] { stream_finish(out_dir); });
}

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
