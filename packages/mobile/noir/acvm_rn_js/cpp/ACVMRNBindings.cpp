#include "ACVMRNBindings.hpp"

#include <cstring>
#include <memory>
#include <string>
#include <thread>
#include <vector>

extern "C" {
#include "../native/rust/include/acvmrn.h"
}

using namespace facebook;

namespace acvmrn {

// ============================================================================
// MutableBuffer helper for creating ArrayBuffers in JSI
// ============================================================================

class SimpleMutableBuffer : public jsi::MutableBuffer {
  size_t size_;
  std::unique_ptr<uint8_t[]> data_;

public:
  SimpleMutableBuffer(size_t size) : size_(size), data_(new uint8_t[size]) {}

  size_t size() const override { return size_; }

  uint8_t* data() override { return data_.get(); }
};

// Serializes the [index, value] witness pairs array into the JSON wire format
// expected by the Rust side (identical to ios/ACVMRN.mm).
static std::string witnessPairsToJson(jsi::Runtime& rt, const jsi::Value& witnessValue) {
  auto witnessArray = witnessValue.asObject(rt).getArray(rt);
  size_t witnessLen = witnessArray.size(rt);

  std::string witnessJson = "[";
  for (size_t i = 0; i < witnessLen; i++) {
    auto pair = witnessArray.getValueAtIndex(rt, i).asObject(rt).getArray(rt);
    uint32_t index = (uint32_t)pair.getValueAtIndex(rt, 0).asNumber();
    std::string value = pair.getValueAtIndex(rt, 1).asString(rt).utf8(rt);

    if (i > 0) witnessJson += ",";
    witnessJson += "[" + std::to_string(index) + ",\"" + value + "\"]";
  }
  witnessJson += "]";
  return witnessJson;
}

static void resolveWithBuffer(std::shared_ptr<react::CallInvoker> callInvoker,
                              std::shared_ptr<jsi::Value> resolve,
                              jsi::Runtime* runtimePtr,
                              std::vector<uint8_t> resultCopy) {
  callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
    jsi::Runtime& rt = *runtimePtr;

    auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
    memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
    jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);

    resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
  });
}

static void rejectWithMessage(std::shared_ptr<react::CallInvoker> callInvoker,
                              std::shared_ptr<jsi::Value> reject,
                              jsi::Runtime* runtimePtr,
                              const char* message) {
  std::string msg(message);
  callInvoker->invokeAsync([reject, runtimePtr, msg = std::move(msg)]() {
    jsi::Runtime& rt = *runtimePtr;
    reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, msg.c_str()));
  });
}

// Rejects with an object carrying __circuitErrorJson so the TS layer can
// extract rawAssertionPayload (same contract as the iOS bridge).
static void rejectWithCircuitError(std::shared_ptr<react::CallInvoker> callInvoker,
                                   std::shared_ptr<jsi::Value> reject,
                                   jsi::Runtime* runtimePtr,
                                   std::string errorJson) {
  callInvoker->invokeAsync([reject, runtimePtr, errorJson = std::move(errorJson)]() {
    jsi::Runtime& rt = *runtimePtr;
    auto errorObj = jsi::Object(rt);
    errorObj.setProperty(rt, "__circuitErrorJson", jsi::String::createFromUtf8(rt, errorJson));
    reject->asObject(rt).asFunction(rt).call(rt, errorObj);
  });
}

void installJSIBindings(jsi::Runtime& runtime,
                        std::shared_ptr<react::CallInvoker> callInvoker) {
  // ==========================================================================
  // executeProtocolCircuit JSI function
  // ==========================================================================
  auto executeProtocolCircuit = jsi::Function::createFromHostFunction(
      runtime,
      jsi::PropNameID::forAscii(runtime, "executeProtocolCircuit"),
      2, // argc: acirBytes (ArrayBuffer), witnessPairs (Array)
      [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
          throw jsi::JSError(rt, "executeProtocolCircuit: expected (ArrayBuffer acir, Array witness)");
        }

        auto acirAB = args[0].asObject(rt).getArrayBuffer(rt);
        std::vector<uint8_t> acirCopy(acirAB.data(rt), acirAB.data(rt) + acirAB.size(rt));

        std::string witnessJson = witnessPairsToJson(rt, args[1]);
        std::vector<uint8_t> witnessCopy(witnessJson.begin(), witnessJson.end());

        auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
        return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
            rt,
            jsi::PropNameID::forAscii(rt, "executor"),
            2,
            [callInvoker, acirCopy = std::move(acirCopy), witnessCopy = std::move(witnessCopy)](
                jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
            ) -> jsi::Value {
              jsi::Runtime* runtimePtr = &rt;
              auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
              auto reject = std::make_shared<jsi::Value>(rt, args[1]);

              std::thread([callInvoker, runtimePtr, resolve, reject, acirCopy, witnessCopy]() {
                uint8_t* result_out = nullptr;
                size_t result_out_len = 0;

                bool success = acvm_exec_protocol_jsi(
                    acirCopy.data(), acirCopy.size(),
                    witnessCopy.data(), witnessCopy.size(),
                    &result_out, &result_out_len);

                if (!success) {
                  rejectWithMessage(callInvoker, reject, runtimePtr, "acvm_exec_protocol_jsi failed");
                  return;
                }

                std::vector<uint8_t> resultCopy(result_out, result_out + result_out_len);
                acvm_free_buffer(result_out, result_out_len);

                resolveWithBuffer(callInvoker, resolve, runtimePtr, std::move(resultCopy));
              }).detach();

              return jsi::Value::undefined();
            }));
      });

  // ==========================================================================
  // beginExecuteUserCircuit JSI function
  // ==========================================================================
  auto beginExecuteUserCircuit = jsi::Function::createFromHostFunction(
      runtime,
      jsi::PropNameID::forAscii(runtime, "beginExecuteUserCircuit"),
      2, // argc: acirBytes (ArrayBuffer), witnessPairs (Array)
      [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
          throw jsi::JSError(rt, "beginExecuteUserCircuit: expected (ArrayBuffer acir, Array witness)");
        }

        auto acirAB = args[0].asObject(rt).getArrayBuffer(rt);
        std::vector<uint8_t> acirCopy(acirAB.data(rt), acirAB.data(rt) + acirAB.size(rt));

        std::string witnessJson = witnessPairsToJson(rt, args[1]);
        std::vector<uint8_t> witnessCopy(witnessJson.begin(), witnessJson.end());

        auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
        return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
            rt,
            jsi::PropNameID::forAscii(rt, "executor"),
            2,
            [callInvoker, acirCopy = std::move(acirCopy), witnessCopy = std::move(witnessCopy)](
                jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
            ) -> jsi::Value {
              jsi::Runtime* runtimePtr = &rt;
              auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
              auto reject = std::make_shared<jsi::Value>(rt, args[1]);

              std::thread([callInvoker, runtimePtr, resolve, reject, acirCopy, witnessCopy]() {
                uint8_t* result_out = nullptr;
                size_t result_out_len = 0;

                bool success = acvm_begin_user_jsi(
                    acirCopy.data(), acirCopy.size(),
                    witnessCopy.data(), witnessCopy.size(),
                    &result_out, &result_out_len);

                if (!success) {
                  // Check if Rust provided structured error data
                  if (result_out != nullptr && result_out_len > 0) {
                    std::string errorJson(reinterpret_cast<const char*>(result_out), result_out_len);
                    acvm_free_buffer(result_out, result_out_len);
                    rejectWithCircuitError(callInvoker, reject, runtimePtr, std::move(errorJson));
                  } else {
                    rejectWithMessage(callInvoker, reject, runtimePtr, "acvm_begin_user_jsi failed");
                  }
                  return;
                }

                std::vector<uint8_t> resultCopy(result_out, result_out + result_out_len);
                acvm_free_buffer(result_out, result_out_len);

                resolveWithBuffer(callInvoker, resolve, runtimePtr, std::move(resultCopy));
              }).detach();

              return jsi::Value::undefined();
            }));
      });

  // ==========================================================================
  // resumeExecuteUserCircuit JSI function
  // ==========================================================================
  auto resumeExecuteUserCircuit = jsi::Function::createFromHostFunction(
      runtime,
      jsi::PropNameID::forAscii(runtime, "resumeExecuteUserCircuit"),
      2, // argc: token (string), responses (Array)
      [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        if (count < 2 || !args[0].isString() || !args[1].isObject()) {
          throw jsi::JSError(rt, "resumeExecuteUserCircuit: expected (string token, Array responses)");
        }

        std::string tokenCopy = args[0].asString(rt).utf8(rt);

        auto responsesArray = args[1].asObject(rt).getArray(rt);
        size_t responsesLen = responsesArray.size(rt);

        // Build JSON array of responses
        std::string responsesJson = "[";
        for (size_t i = 0; i < responsesLen; i++) {
          auto response = responsesArray.getValueAtIndex(rt, i);

          if (i > 0) responsesJson += ",";

          if (response.isString()) {
            // Single value
            responsesJson += "\"" + response.asString(rt).utf8(rt) + "\"";
          } else if (response.isObject() && response.asObject(rt).isArray(rt)) {
            // Array of values
            auto innerArray = response.asObject(rt).getArray(rt);
            size_t innerLen = innerArray.size(rt);
            responsesJson += "[";
            for (size_t j = 0; j < innerLen; j++) {
              if (j > 0) responsesJson += ",";
              responsesJson += "\"" + innerArray.getValueAtIndex(rt, j).asString(rt).utf8(rt) + "\"";
            }
            responsesJson += "]";
          }
        }
        responsesJson += "]";

        std::vector<uint8_t> responsesCopy(responsesJson.begin(), responsesJson.end());

        auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
        return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
            rt,
            jsi::PropNameID::forAscii(rt, "executor"),
            2,
            [callInvoker, tokenCopy = std::move(tokenCopy), responsesCopy = std::move(responsesCopy)](
                jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
            ) -> jsi::Value {
              jsi::Runtime* runtimePtr = &rt;
              auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
              auto reject = std::make_shared<jsi::Value>(rt, args[1]);

              std::thread([callInvoker, runtimePtr, resolve, reject, tokenCopy, responsesCopy]() {
                uint8_t* result_out = nullptr;
                size_t result_out_len = 0;

                bool success = acvm_resume_user_jsi(
                    tokenCopy.c_str(),
                    responsesCopy.data(), responsesCopy.size(),
                    &result_out, &result_out_len);

                if (!success) {
                  if (result_out != nullptr && result_out_len > 0) {
                    std::string errorJson(reinterpret_cast<const char*>(result_out), result_out_len);
                    acvm_free_buffer(result_out, result_out_len);
                    rejectWithCircuitError(callInvoker, reject, runtimePtr, std::move(errorJson));
                  } else {
                    rejectWithMessage(callInvoker, reject, runtimePtr, "acvm_resume_user_jsi failed");
                  }
                  return;
                }

                std::vector<uint8_t> resultCopy(result_out, result_out + result_out_len);
                acvm_free_buffer(result_out, result_out_len);

                resolveWithBuffer(callInvoker, resolve, runtimePtr, std::move(resultCopy));
              }).detach();

              return jsi::Value::undefined();
            }));
      });

  // ==========================================================================
  // Install on globalThis.__acvmnative
  // ==========================================================================
  jsi::Object acvmnative(runtime);
  acvmnative.setProperty(runtime, "executeProtocolCircuit", std::move(executeProtocolCircuit));
  acvmnative.setProperty(runtime, "beginExecuteUserCircuit", std::move(beginExecuteUserCircuit));
  acvmnative.setProperty(runtime, "resumeExecuteUserCircuit", std::move(resumeExecuteUserCircuit));

  runtime.global().setProperty(runtime, "__acvmnative", std::move(acvmnative));
}

} // namespace acvmrn
