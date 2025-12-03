#import "BBNativeJSI.h"
#import <React/RCTBridge+Private.h>
#import <React/RCTUtils.h>
#import <ReactCommon/RCTTurboModule.h>
#import <jsi/jsi.h>
#import <memory>
#import <vector>

extern "C" {
#import "bbrn.h"
}

using namespace facebook;

// Helper class for creating mutable ArrayBuffers in JSI
class SimpleMutableBuffer : public jsi::MutableBuffer {
public:
    SimpleMutableBuffer(size_t size) : size_(size) {
        data_ = new uint8_t[size];
    }
    
    ~SimpleMutableBuffer() {
        delete[] data_;
    }
    
    size_t size() const override {
        return size_;
    }
    
    uint8_t* data() override {
        return data_;
    }
    
private:
    uint8_t* data_;
    size_t size_;
};

@interface BBNativeJSI ()
@end

@implementation BBNativeJSI

@synthesize bridge=_bridge;

RCT_EXPORT_MODULE(BBNativeJSI)

+ (BOOL)requiresMainQueueSetup {
//   NSLog(@"[BBNativeJSI] 📋 requiresMainQueueSetup called, returning YES");
  return YES;
}

- (instancetype)init {
//   NSLog(@"[BBNativeJSI] 🎯 init called - module instance being created");
  if (self = [super init]) {
    // NSLog(@"[BBNativeJSI] ✅ Module instance created successfully");
  }
  return self;
}

- (void)setBridge:(RCTBridge *)bridge {
//   NSLog(@"[BBNativeJSI] 🌉 setBridge: called");
//   NSLog(@"[BBNativeJSI]    Bridge pointer: %p", bridge);
//   NSLog(@"[BBNativeJSI]    Bridge class: %@", [bridge class]);
//   NSLog(@"[BBNativeJSI]    Is RCTCxxBridge: %@", [bridge isKindOfClass:[RCTCxxBridge class]] ? @"YES" : @"NO");
  
  _bridge = bridge;
  
  if ([bridge isKindOfClass:[RCTCxxBridge class]]) {
    RCTCxxBridge *cxxBridge = (RCTCxxBridge *)bridge;
    // NSLog(@"[BBNativeJSI]    Runtime pointer: %p", cxxBridge.runtime);
    // NSLog(@"[BBNativeJSI]    Runtime available: %@", cxxBridge.runtime ? @"YES" : @"NO");
  }
  
//   NSLog(@"[BBNativeJSI] ✅ Bridge stored in _bridge");
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(install) {
//   NSLog(@"[BBNativeJSI] 🚀 install() called from JavaScript (BLOCKING SYNCHRONOUS)");
//   NSLog(@"[BBNativeJSI]    Thread: %@", [NSThread currentThread]);
//   NSLog(@"[BBNativeJSI]    Is main thread: %@", [NSThread isMainThread] ? @"YES" : @"NO");
//   NSLog(@"[BBNativeJSI]    _bridge pointer: %p", _bridge);
//   NSLog(@"[BBNativeJSI]    _bridge is nil: %@", _bridge == nil ? @"YES" : @"NO");
  
  if (_bridge) {
    // NSLog(@"[BBNativeJSI]    _bridge class: %@", [_bridge class]);
  }
  
  RCTCxxBridge* cxxBridge = (RCTCxxBridge*)_bridge;
  if (cxxBridge == nil) {
    // NSLog(@"[BBNativeJSI] ❌ Bridge is nil - cannot install JSI");
    // NSLog(@"[BBNativeJSI]    This usually means:");
    // NSLog(@"[BBNativeJSI]    1. setBridge: was never called (Bridgeless mode?)");
    // NSLog(@"[BBNativeJSI]    2. Module was created but not properly initialized");
    return @false;
  }

//   NSLog(@"[BBNativeJSI] ✅ Bridge is available, checking runtime...");
//   NSLog(@"[BBNativeJSI]    cxxBridge pointer: %p", cxxBridge);
//   NSLog(@"[BBNativeJSI]    cxxBridge.runtime pointer: %p", cxxBridge.runtime);

  using namespace facebook;

  auto jsiRuntime = (jsi::Runtime*)cxxBridge.runtime;
  if (jsiRuntime == nil) {
    // NSLog(@"[BBNativeJSI] ❌ Runtime is nil - JSI not ready yet");
    // NSLog(@"[BBNativeJSI]    This usually means:");
    // NSLog(@"[BBNativeJSI]    1. JavaScript engine hasn't initialized yet");
    // NSLog(@"[BBNativeJSI]    2. install() was called too early");
    return @false;
  }
  
//   NSLog(@"[BBNativeJSI] ✅ Runtime is available!");
//   NSLog(@"[BBNativeJSI]    jsiRuntime pointer: %p", jsiRuntime);
  
  auto& runtime = *jsiRuntime;
  auto callInvoker = _bridge.jsCallInvoker;
  
//   NSLog(@"[BBNativeJSI]    callInvoker available: %@", callInvoker ? @"YES" : @"NO");
//   NSLog(@"[BBNativeJSI] 📦 Calling installJSIBindings...");

  [self installJSIBindings:runtime withCallInvoker:callInvoker];

//   NSLog(@"[BBNativeJSI] ✅ Successfully installed JSI bindings on globalThis.__bbnative!");
//   NSLog(@"[BBNativeJSI] 🎉 JSI is ready for zero-copy ArrayBuffer operations");
  return @true;
}

- (void)installJSIBindings:(jsi::Runtime&)runtime withCallInvoker:(std::shared_ptr<facebook::react::CallInvoker>)callInvoker {
    // NSLog(@"[BBNativeJSI] 📦 Installing JSI bindings on globalThis.__bbnative");
    
    // Install acirProveAztecClient JSI function (returns Promise)
    auto acirProve = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "acirProveAztecClient"),
        1, // argc
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "acirProveAztecClient: expected ArrayBuffer");
            }
            
            // NSLog(@"[BBNativeJSI] 🔵 acirProveAztecClient called from JS");
            
            // Get ArrayBuffer from JS (zero-copy read!)
            auto arrayBuffer = args[0].asObject(rt).getArrayBuffer(rt);
            const uint8_t* data = arrayBuffer.data(rt);
            size_t len = arrayBuffer.size(rt);
            
            // NSLog(@"[BBNativeJSI] 🔵 Input: %zu bytes", len);
            
            // Copy input data (needed because we're going async)
            std::vector<uint8_t> inputCopy(data, data + len);
            // NSLog(@"[BBNativeJSI] 🔵 Copied input to background thread");
            
            // Create a Promise
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy)](
                    jsi::Runtime& rt,
                    const jsi::Value&,
                    const jsi::Value* args,
                    size_t count
                ) -> jsi::Value {
                    // Capture runtime pointer for async callbacks
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    // Run proving on background thread (don't block UI!)
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_HIGH, 0), ^{
                        NSLog(@"[BBNativeJSI] 🔵 Starting proof on background thread...");
                        
                        uint8_t* proof_ptr = nullptr;
                        size_t proof_len = 0;
                        uint8_t* vk_ptr = nullptr;
                        size_t vk_len = 0;
                        
                        CFAbsoluteTime t0 = CFAbsoluteTimeGetCurrent();
                        bool success = bb_acir_prove_aztec_client(
                            inputCopy.data(), inputCopy.size(),
                            &proof_ptr, &proof_len,
                            &vk_ptr, &vk_len
                        );
                        CFAbsoluteTime t1 = CFAbsoluteTimeGetCurrent();
                        
                        if (!success) {
                            NSLog(@"[BBNativeJSI] ❌ bb_acir_prove_aztec_client failed");
                            
                            // Invoke reject on JS thread
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(
                                    rt,
                                    jsi::String::createFromAscii(rt, "bb_acir_prove_aztec_client failed")
                                );
                            });
                            return;
                        }
                        
                        NSLog(@"[BBNativeJSI] ✅ Native proving complete in %.2f seconds", t1 - t0);
                        // NSLog(@"[BBNativeJSI] 🔵 Proof: %zu bytes, VK: %zu bytes", proof_len, vk_len);
                        
                        // Copy results before invoking JS (avoid lifetime issues)
                        std::vector<uint8_t> proofCopy(proof_ptr, proof_ptr + proof_len);
                        std::vector<uint8_t> vkCopy(vk_ptr, vk_ptr + vk_len);
                        
                        // Free Rust-allocated buffers
                        bb_free_buffer(proof_ptr, proof_len);
                        bb_free_buffer(vk_ptr, vk_len);
                        
                        // NSLog(@"[BBNativeJSI] 🔵 Copied results, invoking JS callback...");
                        
                        // Invoke resolve on JS thread
                        callInvoker->invokeAsync([resolve, runtimePtr, proofCopy = std::move(proofCopy), vkCopy = std::move(vkCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            
                            // Create ArrayBuffers for results
                            auto proofBuffer = std::make_shared<SimpleMutableBuffer>(proofCopy.size());
                            memcpy(proofBuffer->data(), proofCopy.data(), proofCopy.size());
                            jsi::Object proofAB = jsi::ArrayBuffer(rt, proofBuffer);
                            
                            auto vkBuffer = std::make_shared<SimpleMutableBuffer>(vkCopy.size());
                            memcpy(vkBuffer->data(), vkCopy.data(), vkCopy.size());
                            jsi::Object vkAB = jsi::ArrayBuffer(rt, vkBuffer);
                            
                            // NSLog(@"[BBNativeJSI] ✅ Returning results to JS");
                            
                            // Return [proofAB, vkAB]
                            jsi::Array result(rt, 2);
                            result.setValueAtIndex(rt, 0, std::move(proofAB));
                            result.setValueAtIndex(rt, 1, std::move(vkAB));
                            
                            resolve->asObject(rt).asFunction(rt).call(rt, result);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // Install acirProveAztecClient JSI function (OPTIMIZED - Native witness processing!)
    auto acirProveV2 = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "acirProveAztecClient"),
        1, // argc
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "acirProveAztecClient: expected ArrayBuffer");
            }
            
            // NSLog(@"[BBNativeJSI] 🚀 acirProveAztecClient called from JS (OPTIMIZED PATH!)");
            
            // Get ArrayBuffer from JS (zero-copy read!)
            auto arrayBuffer = args[0].asObject(rt).getArrayBuffer(rt);
            const uint8_t* data = arrayBuffer.data(rt);
            size_t len = arrayBuffer.size(rt);
            
            // NSLog(@"[BBNativeJSI] 🚀 Input: %zu bytes (raw steps)", len);
            
            // Copy input data (needed because we're going async)
            std::vector<uint8_t> inputCopy(data, data + len);
            // NSLog(@"[BBNativeJSI] 🚀 Copied input to background thread");
            
            // Create a Promise
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy)](
                    jsi::Runtime& rt,
                    const jsi::Value&,
                    const jsi::Value* args,
                    size_t count
                ) -> jsi::Value {
                    // Capture runtime pointer for async callbacks
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    // Run proving on background thread (don't block UI!)
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_HIGH, 0), ^{
                        // NSLog(@"[BBNativeJSI] 🚀 Starting OPTIMIZED proof on background thread...");
                        // NSLog(@"[BBNativeJSI] 🚀 This version does ungzip + witness serialization natively!");
                        
                        uint8_t* proof_ptr = nullptr;
                        size_t proof_len = 0;
                        uint8_t* vk_ptr = nullptr;
                        size_t vk_len = 0;
                        
                        CFAbsoluteTime t0 = CFAbsoluteTimeGetCurrent();
                        bool success = bb_acir_prove_aztec_client(
                            inputCopy.data(), inputCopy.size(),
                            &proof_ptr, &proof_len,
                            &vk_ptr, &vk_len
                        );
                        CFAbsoluteTime t1 = CFAbsoluteTimeGetCurrent();
                        
                        if (!success) {
                            NSLog(@"[BBNativeJSI] ❌ bb_acir_prove_aztec_client failed");
                            
                            // Invoke reject on JS thread
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(
                                    rt,
                                    jsi::String::createFromAscii(rt, "bb_acir_prove_aztec_client failed")
                                );
                            });
                            return;
                        }
                        
                        // NSLog(@"[BBNativeJSI] ✅ Native OPTIMIZED proving complete in %.2f seconds (saved ~4s!)", t1 - t0);
                        // NSLog(@"[BBNativeJSI] 🚀 Proof: %zu bytes, VK: %zu bytes", proof_len, vk_len);
                        
                        // Copy results before invoking JS (avoid lifetime issues)
                        std::vector<uint8_t> proofCopy(proof_ptr, proof_ptr + proof_len);
                        std::vector<uint8_t> vkCopy(vk_ptr, vk_ptr + vk_len);
                        
                        // Free Rust-allocated buffers
                        bb_free_buffer(proof_ptr, proof_len);
                        bb_free_buffer(vk_ptr, vk_len);
                        
                        // NSLog(@"[BBNativeJSI] 🚀 Copied results, invoking JS callback...");
                        
                        // Invoke resolve on JS thread
                        callInvoker->invokeAsync([resolve, runtimePtr, proofCopy = std::move(proofCopy), vkCopy = std::move(vkCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            
                            // Create ArrayBuffers for results
                            auto proofBuffer = std::make_shared<SimpleMutableBuffer>(proofCopy.size());
                            memcpy(proofBuffer->data(), proofCopy.data(), proofCopy.size());
                            jsi::Object proofAB = jsi::ArrayBuffer(rt, proofBuffer);
                            
                            auto vkBuffer = std::make_shared<SimpleMutableBuffer>(vkCopy.size());
                            memcpy(vkBuffer->data(), vkCopy.data(), vkCopy.size());
                            jsi::Object vkAB = jsi::ArrayBuffer(rt, vkBuffer);
                            
                            // NSLog(@"[BBNativeJSI] ✅ Returning OPTIMIZED results to JS");
                            
                            // Return [proofAB, vkAB]
                            jsi::Array result(rt, 2);
                            result.setValueAtIndex(rt, 0, std::move(proofAB));
                            result.setValueAtIndex(rt, 1, std::move(vkAB));
                            
                            resolve->asObject(rt).asFunction(rt).call(rt, result);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // ========================================================================
    // SRS Initialization (synchronous - fast enough, ~100-500ms)
    // ========================================================================
    
    auto srsInitSrs = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "srsInitSrs"),
        3, // argc: points, numPoints, g2Point
        [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 3 || !args[0].isObject() || !args[2].isObject()) {
                throw jsi::JSError(rt, "srsInitSrs: expected (ArrayBuffer, number, ArrayBuffer)");
            }
            
            auto pointsAB = args[0].asObject(rt).getArrayBuffer(rt);
            uint32_t numPoints = (uint32_t)args[1].asNumber();
            auto g2PointAB = args[2].asObject(rt).getArrayBuffer(rt);
            
            bool success = bb_srs_init_srs(
                pointsAB.data(rt), pointsAB.size(rt),
                numPoints,
                g2PointAB.data(rt), g2PointAB.size(rt)
            );
            
            if (!success) {
                throw jsi::JSError(rt, "bb_srs_init_srs failed");
            }
            
            return jsi::Value::undefined();
        }
    );
    
    auto srsInitGrumpkinSrs = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "srsInitGrumpkinSrs"),
        2, // argc: points, numPoints
        [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject()) {
                throw jsi::JSError(rt, "srsInitGrumpkinSrs: expected (ArrayBuffer, number)");
            }
            
            auto pointsAB = args[0].asObject(rt).getArrayBuffer(rt);
            uint32_t numPoints = (uint32_t)args[1].asNumber();
            
            bool success = bb_srs_init_grumpkin_srs(
                pointsAB.data(rt), pointsAB.size(rt),
                numPoints
            );
            
            if (!success) {
                throw jsi::JSError(rt, "bb_srs_init_grumpkin_srs failed");
            }
            
            return jsi::Value::undefined();
        }
    );
    
    // Bundle loading functions (load from .local files - FAST!)
    auto srsInitSrsFromBundle = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "srsInitSrsFromBundle"),
        2, // argc: path (string), numPoints (number)
        [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isString()) {
                throw jsi::JSError(rt, "srsInitSrsFromBundle: expected (string path, number)");
            }
            
            std::string path = args[0].asString(rt).utf8(rt);
            uint32_t numPoints = (uint32_t)args[1].asNumber();
            
            bool success = bb_srs_init_srs_from_bundle(path.c_str(), numPoints);
            
            if (!success) {
                throw jsi::JSError(rt, "bb_srs_init_srs_from_bundle failed");
            }
            
            return jsi::Value::undefined();
        }
    );
    
    auto srsInitGrumpkinSrsFromBundle = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "srsInitGrumpkinSrsFromBundle"),
        2, // argc: path (string), numPoints (number)
        [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isString()) {
                throw jsi::JSError(rt, "srsInitGrumpkinSrsFromBundle: expected (string path, number)");
            }
            
            std::string path = args[0].asString(rt).utf8(rt);
            uint32_t numPoints = (uint32_t)args[1].asNumber();
            
            bool success = bb_srs_init_grumpkin_srs_from_bundle(path.c_str(), numPoints);
            
            if (!success) {
                throw jsi::JSError(rt, "bb_srs_init_grumpkin_srs_from_bundle failed");
            }
            
            return jsi::Value::undefined();
        }
    );
    
    // ========================================================================
    // Gate Counting (async - can take a few seconds)
    // ========================================================================
    
    auto acirGatesAztecClient = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "acirGatesAztecClient"),
        1, // argc
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "acirGatesAztecClient: expected ArrayBuffer");
            }
            
            auto arrayBuffer = args[0].asObject(rt).getArrayBuffer(rt);
            const uint8_t* data = arrayBuffer.data(rt);
            size_t len = arrayBuffer.size(rt);
            
            std::vector<uint8_t> inputCopy(data, data + len);
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy)](
                    jsi::Runtime& rt,
                    const jsi::Value&,
                    const jsi::Value* args,
                    size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_HIGH, 0), ^{
                        uint8_t* gates_ptr = nullptr;
                        size_t gates_len = 0;
                        
                        bool success = bb_acir_gates_aztec_client(
                            inputCopy.data(), inputCopy.size(),
                            &gates_ptr, &gates_len
                        );
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(
                                    rt,
                                    jsi::String::createFromAscii(rt, "bb_acir_gates_aztec_client failed")
                                );
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> gatesCopy(gates_ptr, gates_ptr + gates_len);
                        bb_free_buffer(gates_ptr, gates_len);
                        
                        callInvoker->invokeAsync([resolve, runtimePtr, gatesCopy = std::move(gatesCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            
                            auto gatesBuffer = std::make_shared<SimpleMutableBuffer>(gatesCopy.size());
                            memcpy(gatesBuffer->data(), gatesCopy.data(), gatesCopy.size());
                            jsi::Object gatesAB = jsi::ArrayBuffer(rt, gatesBuffer);
                            
                            resolve->asObject(rt).asFunction(rt).call(rt, gatesAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // ========================================================================
    // Cryptographic Primitives (async, <10ms each)
    // ========================================================================
    
    // ========== Pedersen ==========
    
    auto pedersenCommit = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "pedersenCommit"),
        2, // argc: inputs, hashIndex
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject()) {
                throw jsi::JSError(rt, "pedersenCommit: expected (ArrayBuffer, number)");
            }
            
            auto inputsAB = args[0].asObject(rt).getArrayBuffer(rt);
            uint32_t hashIndex = (uint32_t)args[1].asNumber();
            std::vector<uint8_t> inputCopy(inputsAB.data(rt), inputsAB.data(rt) + inputsAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy), hashIndex](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[64];
                        bool success = bb_pedersen_commit(inputCopy.data(), inputCopy.size(), hashIndex, out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_pedersen_commit failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 64);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto pedersenHash = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "pedersenHash"),
        2,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject()) {
                throw jsi::JSError(rt, "pedersenHash: expected (ArrayBuffer, number)");
            }
            
            auto inputsAB = args[0].asObject(rt).getArrayBuffer(rt);
            uint32_t hashIndex = (uint32_t)args[1].asNumber();
            std::vector<uint8_t> inputCopy(inputsAB.data(rt), inputsAB.data(rt) + inputsAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy), hashIndex](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[32];
                        bool success = bb_pedersen_hash(inputCopy.data(), inputCopy.size(), hashIndex, out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_pedersen_hash failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 32);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto pedersenHashes = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "pedersenHashes"),
        2,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject()) {
                throw jsi::JSError(rt, "pedersenHashes: expected (ArrayBuffer, number)");
            }
            
            auto inputsAB = args[0].asObject(rt).getArrayBuffer(rt);
            uint32_t hashIndex = (uint32_t)args[1].asNumber();
            std::vector<uint8_t> inputCopy(inputsAB.data(rt), inputsAB.data(rt) + inputsAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy), hashIndex](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t* out_ptr = nullptr;
                        size_t out_len = 0;
                        bool success = bb_pedersen_hashes(inputCopy.data(), inputCopy.size(), hashIndex, &out_ptr, &out_len);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_pedersen_hashes failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out_ptr, out_ptr + out_len);
                        bb_free_buffer(out_ptr, out_len);
                        
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto pedersenHashBuffer = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "pedersenHashBuffer"),
        2,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject()) {
                throw jsi::JSError(rt, "pedersenHashBuffer: expected (ArrayBuffer, number)");
            }
            
            auto inputAB = args[0].asObject(rt).getArrayBuffer(rt);
            uint32_t hashIndex = (uint32_t)args[1].asNumber();
            std::vector<uint8_t> inputCopy(inputAB.data(rt), inputAB.data(rt) + inputAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy), hashIndex](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[32];
                        bool success = bb_pedersen_hash_buffer(inputCopy.data(), inputCopy.size(), hashIndex, out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_pedersen_hash_buffer failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 32);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // ========== Poseidon2 ==========
    
    auto poseidon2Hash = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "poseidon2Hash"),
        1,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "poseidon2Hash: expected ArrayBuffer");
            }
            
            auto inputAB = args[0].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> inputCopy(inputAB.data(rt), inputAB.data(rt) + inputAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[32];
                        bool success = bb_poseidon2_hash(inputCopy.data(), inputCopy.size(), out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_poseidon2_hash failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 32);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto poseidon2Hashes = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "poseidon2Hashes"),
        1,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "poseidon2Hashes: expected ArrayBuffer");
            }
            
            auto inputAB = args[0].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> inputCopy(inputAB.data(rt), inputAB.data(rt) + inputAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t* out_ptr = nullptr;
                        size_t out_len = 0;
                        bool success = bb_poseidon2_hashes(inputCopy.data(), inputCopy.size(), &out_ptr, &out_len);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_poseidon2_hashes failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out_ptr, out_ptr + out_len);
                        bb_free_buffer(out_ptr, out_len);
                        
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto poseidon2Permutation = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "poseidon2Permutation"),
        1,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "poseidon2Permutation: expected ArrayBuffer");
            }
            
            auto inputAB = args[0].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> inputCopy(inputAB.data(rt), inputAB.data(rt) + inputAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t* out_ptr = nullptr;
                        size_t out_len = 0;
                        bool success = bb_poseidon2_permutation(inputCopy.data(), inputCopy.size(), &out_ptr, &out_len);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_poseidon2_permutation failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out_ptr, out_ptr + out_len);
                        bb_free_buffer(out_ptr, out_len);
                        
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // ========== Blake2s ==========
    
    auto blake2s = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "blake2s"),
        1,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "blake2s: expected ArrayBuffer");
            }
            
            auto inputAB = args[0].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> inputCopy(inputAB.data(rt), inputAB.data(rt) + inputAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[32];
                        bool success = bb_blake2s(inputCopy.data(), inputCopy.size(), out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_blake2s failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 32);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto blake2sToField = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "blake2sToField"),
        1,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "blake2sToField: expected ArrayBuffer");
            }
            
            auto inputAB = args[0].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> inputCopy(inputAB.data(rt), inputAB.data(rt) + inputAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[32];
                        bool success = bb_blake2s_to_field(inputCopy.data(), inputCopy.size(), out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_blake2s_to_field failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 32);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // ========== AES ==========
    
    auto aesEncryptBufferCbc = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "aesEncryptBufferCbc"),
        3,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 3 || !args[0].isObject() || !args[1].isObject() || !args[2].isObject()) {
                throw jsi::JSError(rt, "aesEncryptBufferCbc: expected (ArrayBuffer, ArrayBuffer, ArrayBuffer)");
            }
            
            auto ivAB = args[0].asObject(rt).getArrayBuffer(rt);
            auto keyAB = args[1].asObject(rt).getArrayBuffer(rt);
            auto plaintextAB = args[2].asObject(rt).getArrayBuffer(rt);
            
            std::vector<uint8_t> ivCopy(ivAB.data(rt), ivAB.data(rt) + ivAB.size(rt));
            std::vector<uint8_t> keyCopy(keyAB.data(rt), keyAB.data(rt) + keyAB.size(rt));
            std::vector<uint8_t> plaintextCopy(plaintextAB.data(rt), plaintextAB.data(rt) + plaintextAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, ivCopy = std::move(ivCopy), keyCopy = std::move(keyCopy), plaintextCopy = std::move(plaintextCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t* out_ptr = nullptr;
                        size_t out_len = 0;
                        bool success = bb_aes_encrypt_buffer_cbc(
                            ivCopy.data(), ivCopy.size(),
                            keyCopy.data(), keyCopy.size(),
                            plaintextCopy.data(), plaintextCopy.size(),
                            &out_ptr, &out_len
                        );
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_aes_encrypt_buffer_cbc failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out_ptr, out_ptr + out_len);
                        bb_free_buffer(out_ptr, out_len);
                        
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto aesDecryptBufferCbc = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "aesDecryptBufferCbc"),
        3,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 3 || !args[0].isObject() || !args[1].isObject() || !args[2].isObject()) {
                throw jsi::JSError(rt, "aesDecryptBufferCbc: expected (ArrayBuffer, ArrayBuffer, ArrayBuffer)");
            }
            
            auto ivAB = args[0].asObject(rt).getArrayBuffer(rt);
            auto keyAB = args[1].asObject(rt).getArrayBuffer(rt);
            auto ciphertextAB = args[2].asObject(rt).getArrayBuffer(rt);
            
            std::vector<uint8_t> ivCopy(ivAB.data(rt), ivAB.data(rt) + ivAB.size(rt));
            std::vector<uint8_t> keyCopy(keyAB.data(rt), keyAB.data(rt) + keyAB.size(rt));
            std::vector<uint8_t> ciphertextCopy(ciphertextAB.data(rt), ciphertextAB.data(rt) + ciphertextAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, ivCopy = std::move(ivCopy), keyCopy = std::move(keyCopy), ciphertextCopy = std::move(ciphertextCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t* out_ptr = nullptr;
                        size_t out_len = 0;
                        bool success = bb_aes_decrypt_buffer_cbc(
                            ivCopy.data(), ivCopy.size(),
                            keyCopy.data(), keyCopy.size(),
                            ciphertextCopy.data(), ciphertextCopy.size(),
                            &out_ptr, &out_len
                        );
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_aes_decrypt_buffer_cbc failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out_ptr, out_ptr + out_len);
                        bb_free_buffer(out_ptr, out_len);
                        
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // ========== BN254 ==========
    
    auto bn254FrSqrt = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "bn254FrSqrt"),
        1,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "bn254FrSqrt: expected ArrayBuffer");
            }
            
            auto inputAB = args[0].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> inputCopy(inputAB.data(rt), inputAB.data(rt) + inputAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[33]; // 1 byte is_sqrt + 32 bytes
                        bool success = bb_bn254_fr_sqrt(inputCopy.data(), inputCopy.size(), out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_bn254_fr_sqrt failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 33);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // ========== Grumpkin ECC ==========
    
    auto eccGrumpkinMul = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "eccGrumpkinMul"),
        2,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
                throw jsi::JSError(rt, "eccGrumpkinMul: expected (ArrayBuffer, ArrayBuffer)");
            }
            
            auto pointAB = args[0].asObject(rt).getArrayBuffer(rt);
            auto scalarAB = args[1].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> pointCopy(pointAB.data(rt), pointAB.data(rt) + pointAB.size(rt));
            std::vector<uint8_t> scalarCopy(scalarAB.data(rt), scalarAB.data(rt) + scalarAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, pointCopy = std::move(pointCopy), scalarCopy = std::move(scalarCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[64];
                        bool success = bb_ecc_grumpkin_mul(pointCopy.data(), pointCopy.size(), scalarCopy.data(), scalarCopy.size(), out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_ecc_grumpkin_mul failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 64);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto eccGrumpkinAdd = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "eccGrumpkinAdd"),
        2,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
                throw jsi::JSError(rt, "eccGrumpkinAdd: expected (ArrayBuffer, ArrayBuffer)");
            }
            
            auto point1AB = args[0].asObject(rt).getArrayBuffer(rt);
            auto point2AB = args[1].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> point1Copy(point1AB.data(rt), point1AB.data(rt) + point1AB.size(rt));
            std::vector<uint8_t> point2Copy(point2AB.data(rt), point2AB.data(rt) + point2AB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, point1Copy = std::move(point1Copy), point2Copy = std::move(point2Copy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[64];
                        bool success = bb_ecc_grumpkin_add(point1Copy.data(), point1Copy.size(), point2Copy.data(), point2Copy.size(), out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_ecc_grumpkin_add failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 64);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto eccGrumpkinBatchMul = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "eccGrumpkinBatchMul"),
        2,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
                throw jsi::JSError(rt, "eccGrumpkinBatchMul: expected (ArrayBuffer, ArrayBuffer)");
            }
            
            auto pointsAB = args[0].asObject(rt).getArrayBuffer(rt);
            auto scalarsAB = args[1].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> pointsCopy(pointsAB.data(rt), pointsAB.data(rt) + pointsAB.size(rt));
            std::vector<uint8_t> scalarsCopy(scalarsAB.data(rt), scalarsAB.data(rt) + scalarsAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, pointsCopy = std::move(pointsCopy), scalarsCopy = std::move(scalarsCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t* out_ptr = nullptr;
                        size_t out_len = 0;
                        bool success = bb_ecc_grumpkin_batch_mul(pointsCopy.data(), pointsCopy.size(), scalarsCopy.data(), scalarsCopy.size(), &out_ptr, &out_len);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_ecc_grumpkin_batch_mul failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out_ptr, out_ptr + out_len);
                        bb_free_buffer(out_ptr, out_len);
                        
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto eccGrumpkinGetRandomScalarModCircuitModulus = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "eccGrumpkinGetRandomScalarModCircuitModulus"),
        0,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[32];
                        bool success = bb_ecc_grumpkin_get_random_scalar_mod_circuit_modulus(out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_ecc_grumpkin_get_random_scalar_mod_circuit_modulus failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 32);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto eccGrumpkinReduce512BufferModCircuitModulus = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "eccGrumpkinReduce512BufferModCircuitModulus"),
        1,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "eccGrumpkinReduce512BufferModCircuitModulus: expected ArrayBuffer");
            }
            
            auto inputAB = args[0].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> inputCopy(inputAB.data(rt), inputAB.data(rt) + inputAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[32];
                        bool success = bb_ecc_grumpkin_reduce512_buffer_mod_circuit_modulus(inputCopy.data(), inputCopy.size(), out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_ecc_grumpkin_reduce512_buffer_mod_circuit_modulus failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 32);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // ========== ECDSA ==========
    
    auto ecdsaComputePublicKey = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "ecdsaComputePublicKey"),
        1,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "ecdsaComputePublicKey: expected ArrayBuffer");
            }
            
            auto privateKeyAB = args[0].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> privateKeyCopy(privateKeyAB.data(rt), privateKeyAB.data(rt) + privateKeyAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, privateKeyCopy = std::move(privateKeyCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[64];
                        bool success = bb_ecdsa_compute_public_key(privateKeyCopy.data(), privateKeyCopy.size(), out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_ecdsa_compute_public_key failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 64);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto ecdsaConstructSignature = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "ecdsaConstructSignature"),
        2,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
                throw jsi::JSError(rt, "ecdsaConstructSignature: expected (ArrayBuffer, ArrayBuffer)");
            }
            
            auto messageAB = args[0].asObject(rt).getArrayBuffer(rt);
            auto privateKeyAB = args[1].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> messageCopy(messageAB.data(rt), messageAB.data(rt) + messageAB.size(rt));
            std::vector<uint8_t> privateKeyCopy(privateKeyAB.data(rt), privateKeyAB.data(rt) + privateKeyAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, messageCopy = std::move(messageCopy), privateKeyCopy = std::move(privateKeyCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[65];
                        bool success = bb_ecdsa_construct_signature(messageCopy.data(), messageCopy.size(), privateKeyCopy.data(), privateKeyCopy.size(), out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_ecdsa_construct_signature failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 65);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto ecdsaRecoverPublicKeyFromSignature = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "ecdsaRecoverPublicKeyFromSignature"),
        2,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
                throw jsi::JSError(rt, "ecdsaRecoverPublicKeyFromSignature: expected (ArrayBuffer, ArrayBuffer)");
            }
            
            auto messageAB = args[0].asObject(rt).getArrayBuffer(rt);
            auto signatureAB = args[1].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> messageCopy(messageAB.data(rt), messageAB.data(rt) + messageAB.size(rt));
            std::vector<uint8_t> signatureCopy(signatureAB.data(rt), signatureAB.data(rt) + signatureAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, messageCopy = std::move(messageCopy), signatureCopy = std::move(signatureCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[64];
                        bool success = bb_ecdsa_recover_public_key_from_signature(messageCopy.data(), messageCopy.size(), signatureCopy.data(), signatureCopy.size(), out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_ecdsa_recover_public_key_from_signature failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 64);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto ecdsaVerifySignature = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "ecdsaVerifySignature"),
        3,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 3 || !args[0].isObject() || !args[1].isObject() || !args[2].isObject()) {
                throw jsi::JSError(rt, "ecdsaVerifySignature: expected (ArrayBuffer, ArrayBuffer, ArrayBuffer)");
            }
            
            auto messageAB = args[0].asObject(rt).getArrayBuffer(rt);
            auto publicKeyAB = args[1].asObject(rt).getArrayBuffer(rt);
            auto signatureAB = args[2].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> messageCopy(messageAB.data(rt), messageAB.data(rt) + messageAB.size(rt));
            std::vector<uint8_t> publicKeyCopy(publicKeyAB.data(rt), publicKeyAB.data(rt) + publicKeyAB.size(rt));
            std::vector<uint8_t> signatureCopy(signatureAB.data(rt), signatureAB.data(rt) + signatureAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, messageCopy = std::move(messageCopy), publicKeyCopy = std::move(publicKeyCopy), signatureCopy = std::move(signatureCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        bool result = bb_ecdsa_verify_signature(messageCopy.data(), messageCopy.size(), publicKeyCopy.data(), publicKeyCopy.size(), signatureCopy.data(), signatureCopy.size());
                        
                        callInvoker->invokeAsync([resolve, runtimePtr, result]() {
                            jsi::Runtime& rt = *runtimePtr;
                            resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value(result));
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // ========== Schnorr ==========
    
    auto schnorrComputePublicKey = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "schnorrComputePublicKey"),
        1,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "schnorrComputePublicKey: expected ArrayBuffer");
            }
            
            auto privateKeyAB = args[0].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> privateKeyCopy(privateKeyAB.data(rt), privateKeyAB.data(rt) + privateKeyAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, privateKeyCopy = std::move(privateKeyCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[64];
                        bool success = bb_schnorr_compute_public_key(privateKeyCopy.data(), privateKeyCopy.size(), out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_schnorr_compute_public_key failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 64);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto schnorrConstructSignature = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "schnorrConstructSignature"),
        2,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
                throw jsi::JSError(rt, "schnorrConstructSignature: expected (ArrayBuffer, ArrayBuffer)");
            }
            
            auto messageAB = args[0].asObject(rt).getArrayBuffer(rt);
            auto privateKeyAB = args[1].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> messageCopy(messageAB.data(rt), messageAB.data(rt) + messageAB.size(rt));
            std::vector<uint8_t> privateKeyCopy(privateKeyAB.data(rt), privateKeyAB.data(rt) + privateKeyAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, messageCopy = std::move(messageCopy), privateKeyCopy = std::move(privateKeyCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t* out_ptr = nullptr;
                        size_t out_len = 0;
                        bool success = bb_schnorr_construct_signature(messageCopy.data(), messageCopy.size(), privateKeyCopy.data(), privateKeyCopy.size(), &out_ptr, &out_len);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_schnorr_construct_signature failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out_ptr, out_ptr + out_len);
                        bb_free_buffer(out_ptr, out_len);
                        
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto schnorrVerifySignature = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "schnorrVerifySignature"),
        3,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 3 || !args[0].isObject() || !args[1].isObject() || !args[2].isObject()) {
                throw jsi::JSError(rt, "schnorrVerifySignature: expected (ArrayBuffer, ArrayBuffer, ArrayBuffer)");
            }
            
            auto messageAB = args[0].asObject(rt).getArrayBuffer(rt);
            auto publicKeyAB = args[1].asObject(rt).getArrayBuffer(rt);
            auto signatureAB = args[2].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> messageCopy(messageAB.data(rt), messageAB.data(rt) + messageAB.size(rt));
            std::vector<uint8_t> publicKeyCopy(publicKeyAB.data(rt), publicKeyAB.data(rt) + publicKeyAB.size(rt));
            std::vector<uint8_t> signatureCopy(signatureAB.data(rt), signatureAB.data(rt) + signatureAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, messageCopy = std::move(messageCopy), publicKeyCopy = std::move(publicKeyCopy), signatureCopy = std::move(signatureCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        bool result = bb_schnorr_verify_signature(messageCopy.data(), messageCopy.size(), publicKeyCopy.data(), publicKeyCopy.size(), signatureCopy.data(), signatureCopy.size());
                        
                        callInvoker->invokeAsync([resolve, runtimePtr, result]() {
                            jsi::Runtime& rt = *runtimePtr;
                            resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value(result));
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // ========== Secp256k1 ECC ==========
    
    auto eccSecp256k1Mul = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "eccSecp256k1Mul"),
        2,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
                throw jsi::JSError(rt, "eccSecp256k1Mul: expected (ArrayBuffer, ArrayBuffer)");
            }
            
            auto pointAB = args[0].asObject(rt).getArrayBuffer(rt);
            auto scalarAB = args[1].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> pointCopy(pointAB.data(rt), pointAB.data(rt) + pointAB.size(rt));
            std::vector<uint8_t> scalarCopy(scalarAB.data(rt), scalarAB.data(rt) + scalarAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, pointCopy = std::move(pointCopy), scalarCopy = std::move(scalarCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[64];
                        bool success = bb_ecc_secp256k1_mul(pointCopy.data(), pointCopy.size(), scalarCopy.data(), scalarCopy.size(), out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_ecc_secp256k1_mul failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 64);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto eccSecp256k1GetRandomScalarModCircuitModulus = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "eccSecp256k1GetRandomScalarModCircuitModulus"),
        0,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[32];
                        bool success = bb_ecc_secp256k1_get_random_scalar_mod_circuit_modulus(out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_ecc_secp256k1_get_random_scalar_mod_circuit_modulus failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 32);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    auto eccSecp256k1Reduce512BufferModCircuitModulus = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "eccSecp256k1Reduce512BufferModCircuitModulus"),
        1,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "eccSecp256k1Reduce512BufferModCircuitModulus: expected ArrayBuffer");
            }
            
            auto inputAB = args[0].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> inputCopy(inputAB.data(rt), inputAB.data(rt) + inputAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[32];
                        bool success = bb_ecc_secp256k1_reduce512_buffer_mod_circuit_modulus(inputCopy.data(), inputCopy.size(), out);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_ecc_secp256k1_reduce512_buffer_mod_circuit_modulus failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out, out + 32);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // ========== VK Serialization ==========
    
    auto acirVkAsFieldsMegaHonk = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "acirVkAsFieldsMegaHonk"),
        1,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "acirVkAsFieldsMegaHonk: expected ArrayBuffer");
            }
            
            auto vkAB = args[0].asObject(rt).getArrayBuffer(rt);
            std::vector<uint8_t> vkCopy(vkAB.data(rt), vkAB.data(rt) + vkAB.size(rt));
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, vkCopy = std::move(vkCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t* out_ptr = nullptr;
                        size_t out_len = 0;
                        bool success = bb_acir_vk_as_fields_mega_honk(vkCopy.data(), vkCopy.size(), &out_ptr, &out_len);
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_acir_vk_as_fields_mega_honk failed"));
                            });
                            return;
                        }
                        
                        std::vector<uint8_t> resultCopy(out_ptr, out_ptr + out_len);
                        bb_free_buffer(out_ptr, out_len);
                        
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // Install on globalThis.__bbnative
    jsi::Object bbnative(runtime);
    
    // Proving & SRS (7)
    bbnative.setProperty(runtime, "acirProveAztecClient", std::move(acirProve));
    bbnative.setProperty(runtime, "acirProveAztecClient", std::move(acirProveV2));
    bbnative.setProperty(runtime, "srsInitSrs", std::move(srsInitSrs));
    bbnative.setProperty(runtime, "srsInitGrumpkinSrs", std::move(srsInitGrumpkinSrs));
    bbnative.setProperty(runtime, "srsInitSrsFromBundle", std::move(srsInitSrsFromBundle));
    bbnative.setProperty(runtime, "srsInitGrumpkinSrsFromBundle", std::move(srsInitGrumpkinSrsFromBundle));
    bbnative.setProperty(runtime, "acirGatesAztecClient", std::move(acirGatesAztecClient));
    
    // VK Serialization (1)
    bbnative.setProperty(runtime, "acirVkAsFieldsMegaHonk", std::move(acirVkAsFieldsMegaHonk));
    
    // Pedersen (4)
    bbnative.setProperty(runtime, "pedersenCommit", std::move(pedersenCommit));
    bbnative.setProperty(runtime, "pedersenHash", std::move(pedersenHash));
    bbnative.setProperty(runtime, "pedersenHashes", std::move(pedersenHashes));
    bbnative.setProperty(runtime, "pedersenHashBuffer", std::move(pedersenHashBuffer));
    
    // Poseidon2 (3)
    bbnative.setProperty(runtime, "poseidon2Hash", std::move(poseidon2Hash));
    bbnative.setProperty(runtime, "poseidon2Hashes", std::move(poseidon2Hashes));
    bbnative.setProperty(runtime, "poseidon2Permutation", std::move(poseidon2Permutation));
    
    // Blake2s (2)
    bbnative.setProperty(runtime, "blake2s", std::move(blake2s));
    bbnative.setProperty(runtime, "blake2sToField", std::move(blake2sToField));
    
    // AES (2)
    bbnative.setProperty(runtime, "aesEncryptBufferCbc", std::move(aesEncryptBufferCbc));
    bbnative.setProperty(runtime, "aesDecryptBufferCbc", std::move(aesDecryptBufferCbc));
    
    // BN254 (1)
    bbnative.setProperty(runtime, "bn254FrSqrt", std::move(bn254FrSqrt));
    
    // Grumpkin ECC (5)
    bbnative.setProperty(runtime, "eccGrumpkinMul", std::move(eccGrumpkinMul));
    bbnative.setProperty(runtime, "eccGrumpkinAdd", std::move(eccGrumpkinAdd));
    bbnative.setProperty(runtime, "eccGrumpkinBatchMul", std::move(eccGrumpkinBatchMul));
    bbnative.setProperty(runtime, "eccGrumpkinGetRandomScalarModCircuitModulus", std::move(eccGrumpkinGetRandomScalarModCircuitModulus));
    bbnative.setProperty(runtime, "eccGrumpkinReduce512BufferModCircuitModulus", std::move(eccGrumpkinReduce512BufferModCircuitModulus));
    
    // ECDSA (4)
    bbnative.setProperty(runtime, "ecdsaComputePublicKey", std::move(ecdsaComputePublicKey));
    bbnative.setProperty(runtime, "ecdsaConstructSignature", std::move(ecdsaConstructSignature));
    bbnative.setProperty(runtime, "ecdsaRecoverPublicKeyFromSignature", std::move(ecdsaRecoverPublicKeyFromSignature));
    bbnative.setProperty(runtime, "ecdsaVerifySignature", std::move(ecdsaVerifySignature));
    
    // Schnorr (3)
    bbnative.setProperty(runtime, "schnorrComputePublicKey", std::move(schnorrComputePublicKey));
    bbnative.setProperty(runtime, "schnorrConstructSignature", std::move(schnorrConstructSignature));
    bbnative.setProperty(runtime, "schnorrVerifySignature", std::move(schnorrVerifySignature));
    
    // Secp256k1 ECC (3)
    bbnative.setProperty(runtime, "eccSecp256k1Mul", std::move(eccSecp256k1Mul));
    bbnative.setProperty(runtime, "eccSecp256k1GetRandomScalarModCircuitModulus", std::move(eccSecp256k1GetRandomScalarModCircuitModulus));
    bbnative.setProperty(runtime, "eccSecp256k1Reduce512BufferModCircuitModulus", std::move(eccSecp256k1Reduce512BufferModCircuitModulus));
    
    runtime.global().setProperty(runtime, "__bbnative", std::move(bbnative));
    
    // NSLog(@"[BBNativeJSI] ✅ JSI bindings installed on globalThis.__bbnative (all async with Promise)");
    // NSLog(@"[BBNativeJSI] ✅ Installed 36 methods:");
    // NSLog(@"[BBNativeJSI]    - Proving & SRS (7) - includes OPTIMIZED V2 + BUNDLE loading!");
    // NSLog(@"[BBNativeJSI]    - Pedersen (4), Poseidon2 (3), Blake2s (2)");
    // NSLog(@"[BBNativeJSI]    - AES (2), BN254 (1)");
    // NSLog(@"[BBNativeJSI]    - Grumpkin ECC (5), ECDSA (4)");
    // NSLog(@"[BBNativeJSI]    - Schnorr (3), Secp256k1 ECC (3)");
    // NSLog(@"[BBNativeJSI]    - VK Serialization (1)");
}

@end

