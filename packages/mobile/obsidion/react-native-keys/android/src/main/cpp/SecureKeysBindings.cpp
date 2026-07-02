#include "SecureKeysBindings.hpp"

#include <exception>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <utility>

using namespace facebook;

namespace securekeys {

namespace {

// Global refs to the Kotlin SecureKeysBridge instance and its class.
// The class ref is resolved at install time (on a JNI-attached thread with
// the app class loader); raw std::threads spawned later cannot use
// findClassStatic for app classes, but method lookup on an already-resolved
// jclass works fine from any attached thread.
jni::global_ref<jni::JObject> gBridge;
jni::global_ref<jni::JClass> gBridgeClass;

// Extracts the bare Java exception message (e.g. "No key found for alias: x")
// so rejection messages match the iOS bridge's error.localizedDescription
// contract instead of carrying a "java.lang.RuntimeException: " prefix.
std::string javaErrorMessage(const jni::JniException& e) {
  try {
    auto throwable = e.getThrowable();
    if (throwable) {
      static const auto getMessage =
          jni::findClassStatic("java/lang/Throwable")->getMethod<jni::JString()>("getMessage");
      auto msg = getMessage(throwable);
      if (msg) {
        return msg->toStdString();
      }
    }
  } catch (...) {
    // fall through to the generic description
  }
  return e.what();
}

// ============================================================================
// Kotlin call helpers — must run on a JNI-attached thread (jni::ThreadScope)
// ============================================================================

// NOTE on signatures: fbjni's JMethod<R(Args...)>::operator() takes Args
// verbatim, and detail::Convert<std::string> maps std::string <-> jstring —
// so declaring args as std::string lets us pass the C++ strings directly
// (fbjni builds the "Ljava/lang/String;" descriptor via Convert<>::jniType).

std::string callString1(const char* name, const std::string& arg) {
  auto method = gBridgeClass->getMethod<jni::JString(std::string)>(name);
  auto result = method(gBridge, arg);
  return result->toStdString();
}

bool callBool1(const char* name, const std::string& arg) {
  auto method = gBridgeClass->getMethod<jboolean(std::string)>(name);
  return method(gBridge, arg) == JNI_TRUE;
}

bool callBool0(const char* name) {
  auto method = gBridgeClass->getMethod<jboolean()>(name);
  return method(gBridge) == JNI_TRUE;
}

void callVoid1(const char* name, const std::string& arg) {
  auto method = gBridgeClass->getMethod<void(std::string)>(name);
  method(gBridge, arg);
}

std::optional<std::string> callNullableString0(const char* name) {
  auto method = gBridgeClass->getMethod<jni::JString()>(name);
  auto result = method(gBridge);
  if (!result) {
    return std::nullopt;
  }
  return result->toStdString();
}

// sign() returns Array<String> of [rHex, sHex] from Kotlin.
std::pair<std::string, std::string> callSign(const std::string& alias,
                                             const std::string& messageHex) {
  auto method =
      gBridgeClass->getMethod<jni::JArrayClass<jni::JString>(std::string, std::string)>("sign");
  auto result = method(gBridge, alias, messageHex);
  return {result->getElement(0)->toStdString(), result->getElement(1)->toStdString()};
}

// ============================================================================
// Promise plumbing (same pattern as acvm_rn_js/cpp/ACVMRNBindings.cpp)
// ============================================================================

// Builds a Promise whose executor runs `work` on a detached, JNI-attached
// thread. `work` performs the (blocking) Kotlin call and returns a builder
// that produces the resolution jsi::Value on the JS thread. Any exception
// rejects the promise with its bare message string (iOS parity).
jsi::Value makeAsyncPromise(jsi::Runtime& rt,
                            std::shared_ptr<react::CallInvoker> callInvoker,
                            std::function<std::function<jsi::Value(jsi::Runtime&)>()> work) {
  auto promiseCtor = rt.global().getPropertyAsFunction(rt, "Promise");
  return promiseCtor.callAsConstructor(
      rt,
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "executor"), 2,
          [callInvoker, work = std::move(work)](jsi::Runtime& rt, const jsi::Value&,
                                                const jsi::Value* args, size_t) -> jsi::Value {
            jsi::Runtime* runtimePtr = &rt;
            auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
            auto reject = std::make_shared<jsi::Value>(rt, args[1]);

            std::thread([callInvoker, runtimePtr, resolve, reject, work]() {
              jni::ThreadScope scope;
              std::string errorMessage;
              std::function<jsi::Value(jsi::Runtime&)> buildResult;

              try {
                buildResult = work();
              } catch (const jni::JniException& e) {
                errorMessage = javaErrorMessage(e);
              } catch (const std::exception& e) {
                errorMessage = e.what();
              } catch (...) {
                errorMessage = "Unknown error";
              }

              if (buildResult) {
                callInvoker->invokeAsync([resolve, runtimePtr, buildResult = std::move(buildResult)]() {
                  jsi::Runtime& rt = *runtimePtr;
                  resolve->asObject(rt).asFunction(rt).call(rt, buildResult(rt));
                });
              } else {
                callInvoker->invokeAsync([reject, runtimePtr, errorMessage = std::move(errorMessage)]() {
                  jsi::Runtime& rt = *runtimePtr;
                  reject->asObject(rt).asFunction(rt).call(
                      rt, jsi::String::createFromUtf8(rt, errorMessage));
                });
              }
            }).detach();

            return jsi::Value::undefined();
          }));
}

// Result builders shared by several functions.
std::function<jsi::Value(jsi::Runtime&)> boolResult(bool value) {
  return [value](jsi::Runtime&) { return jsi::Value(value); };
}

std::function<jsi::Value(jsi::Runtime&)> undefinedResult() {
  return [](jsi::Runtime&) { return jsi::Value::undefined(); };
}

std::function<jsi::Value(jsi::Runtime&)> publicKeyResult(std::string publicKey) {
  return [publicKey = std::move(publicKey)](jsi::Runtime& rt) {
    auto result = jsi::Object(rt);
    result.setProperty(rt, "publicKey", jsi::String::createFromUtf8(rt, publicKey));
    return jsi::Value(rt, result);
  };
}

std::function<jsi::Value(jsi::Runtime&)> nullableStringResult(std::optional<std::string> value) {
  return [value = std::move(value)](jsi::Runtime& rt) {
    if (!value.has_value()) {
      return jsi::Value::null();
    }
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, *value));
  };
}

// Extracts a required string argument, throwing the same JSError message as
// the iOS bridge on mismatch.
std::string requireStringArg(jsi::Runtime& rt, const jsi::Value* args, size_t count, size_t index,
                             const char* errorMessage) {
  if (count <= index || !args[index].isString()) {
    throw jsi::JSError(rt, errorMessage);
  }
  return args[index].asString(rt).utf8(rt);
}

// ============================================================================
// Function factories for the four repeated shapes
// ============================================================================

// (value: string) -> Promise<void>   e.g. storeMasterSecret
jsi::Function makeStoreStringFn(jsi::Runtime& runtime,
                                std::shared_ptr<react::CallInvoker> callInvoker,
                                const char* jsName, const char* argError) {
  std::string kotlinName = jsName;
  return jsi::Function::createFromHostFunction(
      runtime, jsi::PropNameID::forAscii(runtime, jsName), 1,
      [callInvoker, kotlinName, argError = std::string(argError)](
          jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        std::string value = requireStringArg(rt, args, count, 0, argError.c_str());
        return makeAsyncPromise(rt, callInvoker, [kotlinName, value = std::move(value)]() {
          callVoid1(kotlinName.c_str(), value);
          return undefinedResult();
        });
      });
}

// () -> Promise<string | null>   e.g. loadMasterSecret
jsi::Function makeLoadStringFn(jsi::Runtime& runtime,
                               std::shared_ptr<react::CallInvoker> callInvoker,
                               const char* jsName) {
  std::string kotlinName = jsName;
  return jsi::Function::createFromHostFunction(
      runtime, jsi::PropNameID::forAscii(runtime, jsName), 0,
      [callInvoker, kotlinName](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*,
                                size_t) -> jsi::Value {
        return makeAsyncPromise(rt, callInvoker, [kotlinName]() {
          return nullableStringResult(callNullableString0(kotlinName.c_str()));
        });
      });
}

// () -> Promise<boolean>   e.g. deleteMasterSecret, grumpkinKeyExists
jsi::Function makeBoolFn(jsi::Runtime& runtime, std::shared_ptr<react::CallInvoker> callInvoker,
                         const char* jsName) {
  std::string kotlinName = jsName;
  return jsi::Function::createFromHostFunction(
      runtime, jsi::PropNameID::forAscii(runtime, jsName), 0,
      [callInvoker, kotlinName](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*,
                                size_t) -> jsi::Value {
        return makeAsyncPromise(
            rt, callInvoker, [kotlinName]() { return boolResult(callBool0(kotlinName.c_str())); });
      });
}

// (alias: string) -> Promise<boolean>   e.g. deleteKeyPair, hasKey
jsi::Function makeBoolFromAliasFn(jsi::Runtime& runtime,
                                  std::shared_ptr<react::CallInvoker> callInvoker,
                                  const char* jsName, const char* argError) {
  std::string kotlinName = jsName;
  return jsi::Function::createFromHostFunction(
      runtime, jsi::PropNameID::forAscii(runtime, jsName), 1,
      [callInvoker, kotlinName, argError = std::string(argError)](
          jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        std::string alias = requireStringArg(rt, args, count, 0, argError.c_str());
        return makeAsyncPromise(rt, callInvoker, [kotlinName, alias = std::move(alias)]() {
          return boolResult(callBool1(kotlinName.c_str(), alias));
        });
      });
}

// (alias: string) -> Promise<{ publicKey: string }>   createKeyPair, fetchPublicKey
jsi::Function makePublicKeyFn(jsi::Runtime& runtime,
                              std::shared_ptr<react::CallInvoker> callInvoker,
                              const char* jsName, const char* argError) {
  std::string kotlinName = jsName;
  return jsi::Function::createFromHostFunction(
      runtime, jsi::PropNameID::forAscii(runtime, jsName), 1,
      [callInvoker, kotlinName, argError = std::string(argError)](
          jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        std::string alias = requireStringArg(rt, args, count, 0, argError.c_str());
        return makeAsyncPromise(rt, callInvoker, [kotlinName, alias = std::move(alias)]() {
          return publicKeyResult(callString1(kotlinName.c_str(), alias));
        });
      });
}

} // namespace

void installJSIBindings(jsi::Runtime& runtime,
                        std::shared_ptr<react::CallInvoker> callInvoker,
                        jni::global_ref<jni::JObject> bridge) {
  gBridge = std::move(bridge);
  gBridgeClass = jni::make_global(gBridge->getClass());

  auto secureKeys = jsi::Object(runtime);

  // --- Secure signing key (AndroidKeyStore EC P-256; SE parity) ---

  secureKeys.setProperty(
      runtime, "createKeyPair",
      makePublicKeyFn(runtime, callInvoker, "createKeyPair", "createKeyPair: expected alias string"));

  secureKeys.setProperty(runtime, "fetchPublicKey",
                         makePublicKeyFn(runtime, callInvoker, "fetchPublicKey",
                                         "fetchPublicKey: expected alias string"));

  secureKeys.setProperty(runtime, "deleteKeyPair",
                         makeBoolFromAliasFn(runtime, callInvoker, "deleteKeyPair",
                                             "deleteKeyPair: expected alias string"));

  // sign(alias, messageHex) -> Promise<{ r: string, s: string }>
  auto sign = jsi::Function::createFromHostFunction(
      runtime, jsi::PropNameID::forAscii(runtime, "sign"), 2,
      [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args,
                    size_t count) -> jsi::Value {
        if (count < 2 || !args[0].isString() || !args[1].isString()) {
          throw jsi::JSError(rt, "sign: expected alias and messageHex strings");
        }
        std::string alias = args[0].asString(rt).utf8(rt);
        std::string messageHex = args[1].asString(rt).utf8(rt);

        return makeAsyncPromise(
            rt, callInvoker,
            [alias = std::move(alias), messageHex = std::move(messageHex)]() {
              auto rs = callSign(alias, messageHex);
              return std::function<jsi::Value(jsi::Runtime&)>(
                  [rs = std::move(rs)](jsi::Runtime& rt) {
                    auto result = jsi::Object(rt);
                    result.setProperty(rt, "r", jsi::String::createFromUtf8(rt, rs.first));
                    result.setProperty(rt, "s", jsi::String::createFromUtf8(rt, rs.second));
                    return jsi::Value(rt, result);
                  });
            });
      });
  secureKeys.setProperty(runtime, "sign", std::move(sign));

  secureKeys.setProperty(
      runtime, "hasKey",
      makeBoolFromAliasFn(runtime, callInvoker, "hasKey", "hasKey: expected alias string"));

  // --- Master Secret Key (biometric-gated reads; iOS Keychain parity) ---

  secureKeys.setProperty(runtime, "storeMasterSecret",
                         makeStoreStringFn(runtime, callInvoker, "storeMasterSecret",
                                           "storeMasterSecret: expected value string"));
  secureKeys.setProperty(runtime, "loadMasterSecret",
                         makeLoadStringFn(runtime, callInvoker, "loadMasterSecret"));
  secureKeys.setProperty(runtime, "deleteMasterSecret",
                         makeBoolFn(runtime, callInvoker, "deleteMasterSecret"));

  // --- Grumpkin key (no biometric gate) ---

  secureKeys.setProperty(runtime, "storeGrumpkinKey",
                         makeStoreStringFn(runtime, callInvoker, "storeGrumpkinKey",
                                           "storeGrumpkinKey: expected value string"));
  secureKeys.setProperty(runtime, "loadGrumpkinKey",
                         makeLoadStringFn(runtime, callInvoker, "loadGrumpkinKey"));
  secureKeys.setProperty(runtime, "grumpkinKeyExists",
                         makeBoolFn(runtime, callInvoker, "grumpkinKeyExists"));
  secureKeys.setProperty(runtime, "deleteGrumpkinKey",
                         makeBoolFn(runtime, callInvoker, "deleteGrumpkinKey"));

  // --- Passkey identity map (local-only on Android; see SecureKeysBridge.kt) ---

  secureKeys.setProperty(runtime, "storePasskeyIdentityMap",
                         makeStoreStringFn(runtime, callInvoker, "storePasskeyIdentityMap",
                                           "storePasskeyIdentityMap: expected value string"));
  secureKeys.setProperty(runtime, "loadPasskeyIdentityMap",
                         makeLoadStringFn(runtime, callInvoker, "loadPasskeyIdentityMap"));
  secureKeys.setProperty(runtime, "deletePasskeyIdentityMap",
                         makeBoolFn(runtime, callInvoker, "deletePasskeyIdentityMap"));

  runtime.global().setProperty(runtime, "__secureKeys", std::move(secureKeys));
}

} // namespace securekeys
