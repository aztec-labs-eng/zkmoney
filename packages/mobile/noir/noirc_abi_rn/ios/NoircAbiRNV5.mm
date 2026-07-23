#import "NoircAbiRNV5.h"
#import <React/RCTBridge+Private.h>
#import <React/RCTUtils.h>
#import <ReactCommon/RCTTurboModule.h>
#import <jsi/jsi.h>
#import <memory>
#import <vector>

extern "C" {
#include "noircabirn_alias_v5.h"
#include "../native/rust-v5/include/noircabirn.h"
}

using namespace facebook;

// ============================================================================
// MutableBuffer helper for creating ArrayBuffers in JSI
// ============================================================================

class SimpleMutableBuffer : public jsi::MutableBuffer {
    size_t size_;
    std::unique_ptr<uint8_t[]> data_;
    
public:
    SimpleMutableBuffer(size_t size) : size_(size), data_(new uint8_t[size]) {}
    
    size_t size() const override {
        return size_;
    }
    
    uint8_t* data() override {
        return data_.get();
    }
};

@implementation NoircAbiRNV5

@synthesize bridge=_bridge;

RCT_EXPORT_MODULE(NoircAbiRNV5)

+ (BOOL)requiresMainQueueSetup {
    return YES;
}

- (void)setBridge:(RCTBridge *)bridge {
    _bridge = bridge;
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(install) {
    RCTCxxBridge* cxxBridge = (RCTCxxBridge*)_bridge;
    if (cxxBridge == nil) {
        NSLog(@"[NoircAbiRNV5] ❌ ERROR: cxxBridge is nil!");
        return @false;
    }
    
    if (cxxBridge.runtime == nil) {
        NSLog(@"[NoircAbiRNV5] ❌ ERROR: runtime is nil!");
        return @false;
    }
    
    auto jsiRuntime = (jsi::Runtime*)cxxBridge.runtime;
    auto& runtime = *jsiRuntime;
    auto callInvoker = _bridge.jsCallInvoker;
    
    [self installJSIBindings:runtime withCallInvoker:callInvoker];
    
    return @true;
}

- (void)installJSIBindings:(jsi::Runtime&)runtime 
           withCallInvoker:(std::shared_ptr<facebook::react::CallInvoker>)callInvoker {
    
    // ========================================================================
    // serializeWitnessJSI function
    // ========================================================================
    auto serializeWitnessJSI = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "serializeWitnessJSI"),
        1, // argc: witnessMsgpack (ArrayBuffer)
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) {
                throw jsi::JSError(rt, "serializeWitnessJSI: expected ArrayBuffer");
            }
            
            // Get MessagePack witness (zero-copy!)
            auto witnessMsgpackAB = args[0].asObject(rt).getArrayBuffer(rt);
            const uint8_t* witness_data = witnessMsgpackAB.data(rt);
            size_t witness_len = witnessMsgpackAB.size(rt);
            
            // Copy data for async execution
            std::vector<uint8_t> witnessCopy(witness_data, witness_data + witness_len);
            
            // Create Promise
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, witnessCopy = std::move(witnessCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    // Execute on background thread
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_HIGH, 0), ^{
                        uint8_t* result_out = nullptr;
                        size_t result_out_len = 0;
                        
                        // Call Rust via C FFI (zero-copy on Rust side!)
                        bool success = noirc_abi_serialize_witness_jsi(
                            witnessCopy.data(), witnessCopy.size(),
                            &result_out, &result_out_len
                        );
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(
                                    rt, jsi::String::createFromAscii(rt, "noirc_abi_serialize_witness_jsi failed")
                                );
                            });
                            return;
                        }
                        
                        // Copy result before async callback
                        std::vector<uint8_t> resultCopy(result_out, result_out + result_out_len);
                        noirc_abi_free_buffer(result_out, result_out_len);
                        
                        // Return ArrayBuffer result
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
    
    // ========================================================================
    // abiEncodeJSI function
    // ========================================================================
    auto abiEncodeJSI = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "abiEncodeJSI"),
        2, // argc: abiMsgpack (ArrayBuffer), inputsMsgpack (ArrayBuffer)
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
                throw jsi::JSError(rt, "abiEncodeJSI: expected (ArrayBuffer abi, ArrayBuffer inputs)");
            }
            
            // Get ABI and inputs MessagePack (zero-copy!)
            auto abiMsgpackAB = args[0].asObject(rt).getArrayBuffer(rt);
            const uint8_t* abi_data = abiMsgpackAB.data(rt);
            size_t abi_len = abiMsgpackAB.size(rt);
            
            auto inputsMsgpackAB = args[1].asObject(rt).getArrayBuffer(rt);
            const uint8_t* inputs_data = inputsMsgpackAB.data(rt);
            size_t inputs_len = inputsMsgpackAB.size(rt);
            
            // Copy data for async execution
            std::vector<uint8_t> abiCopy(abi_data, abi_data + abi_len);
            std::vector<uint8_t> inputsCopy(inputs_data, inputs_data + inputs_len);
            
            // Create Promise
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, abiCopy = std::move(abiCopy), inputsCopy = std::move(inputsCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    // Execute on background thread
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_HIGH, 0), ^{
                        uint8_t* result_out = nullptr;
                        size_t result_out_len = 0;
                        
                        // Call Rust via C FFI
                        bool success = noirc_abi_encode_jsi(
                            abiCopy.data(), abiCopy.size(),
                            inputsCopy.data(), inputsCopy.size(),
                            &result_out, &result_out_len
                        );
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(
                                    rt, jsi::String::createFromAscii(rt, "noirc_abi_encode_jsi failed")
                                );
                            });
                            return;
                        }
                        
                        // Copy result before async callback
                        std::vector<uint8_t> resultCopy(result_out, result_out + result_out_len);
                        noirc_abi_free_buffer(result_out, result_out_len);
                        
                        // Return MessagePack ArrayBuffer result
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
    
    // ========================================================================
    // abiDecodeJSI function
    // ========================================================================
    auto abiDecodeJSI = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "abiDecodeJSI"),
        2, // argc: abiMsgpack (ArrayBuffer), witnessMsgpack (ArrayBuffer)
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
                throw jsi::JSError(rt, "abiDecodeJSI: expected (ArrayBuffer abi, ArrayBuffer witness)");
            }
            
            // Get ABI and witness MessagePack (zero-copy!)
            auto abiMsgpackAB = args[0].asObject(rt).getArrayBuffer(rt);
            const uint8_t* abi_data = abiMsgpackAB.data(rt);
            size_t abi_len = abiMsgpackAB.size(rt);
            
            auto witnessMsgpackAB = args[1].asObject(rt).getArrayBuffer(rt);
            const uint8_t* witness_data = witnessMsgpackAB.data(rt);
            size_t witness_len = witnessMsgpackAB.size(rt);
            
            // Copy data for async execution
            std::vector<uint8_t> abiCopy(abi_data, abi_data + abi_len);
            std::vector<uint8_t> witnessCopy(witness_data, witness_data + witness_len);
            
            // Create Promise
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, abiCopy = std::move(abiCopy), witnessCopy = std::move(witnessCopy)](
                    jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    // Execute on background thread
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_HIGH, 0), ^{
                        uint8_t* result_out = nullptr;
                        size_t result_out_len = 0;
                        
                        // Call Rust via C FFI
                        bool success = noirc_abi_decode_jsi(
                            abiCopy.data(), abiCopy.size(),
                            witnessCopy.data(), witnessCopy.size(),
                            &result_out, &result_out_len
                        );
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(
                                    rt, jsi::String::createFromAscii(rt, "noirc_abi_decode_jsi failed")
                                );
                            });
                            return;
                        }
                        
                        // Copy result before async callback
                        std::vector<uint8_t> resultCopy(result_out, result_out + result_out_len);
                        noirc_abi_free_buffer(result_out, result_out_len);
                        
                        // Return MessagePack ArrayBuffer result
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
    
    // ========================================================================
    // abiDecodeErrorJSI function (SYNCHRONOUS — runs on JS thread)
    // ========================================================================
    auto abiDecodeErrorJSI = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "abiDecodeErrorJSI"),
        1, // argc: JSON string
        [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isString()) {
                throw jsi::JSError(rt, "abiDecodeErrorJSI: expected JSON string argument");
            }

            // Get JSON string from JS
            std::string inputJson = args[0].asString(rt).utf8(rt);

            uint8_t* result_out = nullptr;
            size_t result_out_len = 0;

            // Call Rust synchronously (pure CPU, microseconds)
            bool success = noirc_abi_decode_error_jsi(
                reinterpret_cast<const uint8_t*>(inputJson.data()),
                inputJson.size(),
                &result_out,
                &result_out_len
            );

            if (!success || result_out == nullptr) {
                throw jsi::JSError(rt, "noirc_abi_decode_error_jsi failed");
            }

            // Convert result to JS string
            std::string resultJson(reinterpret_cast<const char*>(result_out), result_out_len);
            noirc_abi_free_buffer(result_out, result_out_len);

            return jsi::String::createFromUtf8(rt, resultJson);
        }
    );

    // ========================================================================
    // Install on globalThis.__noircabinativeV5
    // ========================================================================
    jsi::Object noircabinative(runtime);
    noircabinative.setProperty(runtime, "serializeWitnessJSI", std::move(serializeWitnessJSI));
    noircabinative.setProperty(runtime, "abiEncodeJSI", std::move(abiEncodeJSI));
    noircabinative.setProperty(runtime, "abiDecodeJSI", std::move(abiDecodeJSI));
    noircabinative.setProperty(runtime, "abiDecodeErrorJSI", std::move(abiDecodeErrorJSI));

    runtime.global().setProperty(runtime, "__noircabinativeV5", std::move(noircabinative));
}

@end

