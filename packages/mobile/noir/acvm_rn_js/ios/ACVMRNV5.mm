#import "ACVMRNV5.h"
#import <React/RCTBridge+Private.h>
#import <React/RCTUtils.h>
#import <ReactCommon/RCTTurboModule.h>
#import <jsi/jsi.h>
#import <memory>
#import <vector>

extern "C" {
#include "acvmrn_alias_v5.h"
#include "../native/rust-v5/include/acvmrn.h"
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

@implementation ACVMRNV5

@synthesize bridge=_bridge;

RCT_EXPORT_MODULE(ACVMRNV5)

+ (BOOL)requiresMainQueueSetup {
    return YES;
}

- (void)setBridge:(RCTBridge *)bridge {
    _bridge = bridge;
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(install) {
    RCTCxxBridge* cxxBridge = (RCTCxxBridge*)_bridge;
    if (cxxBridge == nil) {
        NSLog(@"[ACVMRNV5] ❌ ERROR: cxxBridge is nil!");
        return @false;
    }
    
    if (cxxBridge.runtime == nil) {
        NSLog(@"[ACVMRNV5] ❌ ERROR: runtime is nil!");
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
    // executeProtocolCircuit JSI function
    // ========================================================================
    auto executeProtocolCircuit = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "executeProtocolCircuit"),
        2, // argc: acirBytes (ArrayBuffer), witnessPairs (Array)
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
                throw jsi::JSError(rt, "executeProtocolCircuit: expected (ArrayBuffer acir, Array witness)");
            }
            
            // Get ACIR bytes (zero-copy!)
            auto acirAB = args[0].asObject(rt).getArrayBuffer(rt);
            const uint8_t* acir_data = acirAB.data(rt);
            size_t acir_len = acirAB.size(rt);
            
            // Get witness array
            auto witnessArray = args[1].asObject(rt).getArray(rt);
            size_t witnessLen = witnessArray.size(rt);
            
            // Build witness pairs as JSON array
            std::string witnessJson = "[";
            for (size_t i = 0; i < witnessLen; i++) {
                auto pair = witnessArray.getValueAtIndex(rt, i).asObject(rt).getArray(rt);
                uint32_t index = (uint32_t)pair.getValueAtIndex(rt, 0).asNumber();
                std::string value = pair.getValueAtIndex(rt, 1).asString(rt).utf8(rt);
                
                if (i > 0) witnessJson += ",";
                witnessJson += "[" + std::to_string(index) + ",\"" + value + "\"]";
            }
            witnessJson += "]";
            
            std::vector<uint8_t> witness_msgpack(witnessJson.begin(), witnessJson.end());
            
            // Copy data for async execution
            std::vector<uint8_t> acirCopy(acir_data, acir_data + acir_len);
            std::vector<uint8_t> witnessCopy = witness_msgpack;
            
            // Create Promise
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
                    
                    // Execute on background thread
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_HIGH, 0), ^{
                        uint8_t* result_out = nullptr;
                        size_t result_out_len = 0;
                        
                        bool success = acvm_exec_protocol_jsi(
                            acirCopy.data(), acirCopy.size(),
                            witnessCopy.data(), witnessCopy.size(),
                            &result_out, &result_out_len
                        );
                        
                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(
                                    rt, jsi::String::createFromAscii(rt, "acvm_exec_protocol_jsi failed")
                                );
                            });
                            return;
                        }
                        
                        // Copy result before async callback
                        std::vector<uint8_t> resultCopy(result_out, result_out + result_out_len);
                        acvm_free_buffer(result_out, result_out_len);
                        
                        // Return as ArrayBuffer (JS decodes MessagePack)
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
    // beginExecuteUserCircuit JSI function
    // ========================================================================
    auto beginExecuteUserCircuit = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "beginExecuteUserCircuit"),
        2, // argc: acirBytes (ArrayBuffer), witnessPairs (Array)
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
                throw jsi::JSError(rt, "beginExecuteUserCircuit: expected (ArrayBuffer acir, Array witness)");
            }
            
            auto acirAB = args[0].asObject(rt).getArrayBuffer(rt);
            const uint8_t* acir_data = acirAB.data(rt);
            size_t acir_len = acirAB.size(rt);
            
            auto witnessArray = args[1].asObject(rt).getArray(rt);
            size_t witnessLen = witnessArray.size(rt);
            
            // Build JSON
            std::string witnessJson = "[";
            for (size_t i = 0; i < witnessLen; i++) {
                auto pair = witnessArray.getValueAtIndex(rt, i).asObject(rt).getArray(rt);
                uint32_t index = (uint32_t)pair.getValueAtIndex(rt, 0).asNumber();
                std::string value = pair.getValueAtIndex(rt, 1).asString(rt).utf8(rt);
                
                if (i > 0) witnessJson += ",";
                witnessJson += "[" + std::to_string(index) + ",\"" + value + "\"]";
            }
            witnessJson += "]";
            
            std::vector<uint8_t> witness_msgpack(witnessJson.begin(), witnessJson.end());
            std::vector<uint8_t> acirCopy(acir_data, acir_data + acir_len);
            std::vector<uint8_t> witnessCopy = witness_msgpack;
            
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
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_HIGH, 0), ^{
                        uint8_t* result_out = nullptr;
                        size_t result_out_len = 0;

                        bool success = acvm_begin_user_jsi(
                            acirCopy.data(), acirCopy.size(),
                            witnessCopy.data(), witnessCopy.size(),
                            &result_out, &result_out_len
                        );

                        if (!success) {
                            // Check if Rust provided structured error data
                            if (result_out != nullptr && result_out_len > 0) {
                                std::string errorJson(reinterpret_cast<const char*>(result_out), result_out_len);
                                acvm_free_buffer(result_out, result_out_len);
                                callInvoker->invokeAsync([reject, runtimePtr, errorJson = std::move(errorJson)]() {
                                    jsi::Runtime& rt = *runtimePtr;
                                    // Create a JS Error with the JSON error detail as message
                                    // The TS layer will parse this JSON to extract rawAssertionPayload
                                    auto errorObj = jsi::Object(rt);
                                    errorObj.setProperty(rt, "__circuitErrorJson", jsi::String::createFromUtf8(rt, errorJson));
                                    reject->asObject(rt).asFunction(rt).call(rt, errorObj);
                                });
                            } else {
                                callInvoker->invokeAsync([reject, runtimePtr]() {
                                    jsi::Runtime& rt = *runtimePtr;
                                    reject->asObject(rt).asFunction(rt).call(
                                        rt, jsi::String::createFromAscii(rt, "acvm_begin_user_jsi failed")
                                    );
                                });
                            }
                            return;
                        }

                        std::vector<uint8_t> resultCopy(result_out, result_out + result_out_len);
                        acvm_free_buffer(result_out, result_out_len);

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
    // resumeExecuteUserCircuit JSI function
    // ========================================================================
    auto resumeExecuteUserCircuit = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "resumeExecuteUserCircuit"),
        2, // argc: token (string), responses (Array)
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isString() || !args[1].isObject()) {
                throw jsi::JSError(rt, "resumeExecuteUserCircuit: expected (string token, Array responses)");
            }
            
            std::string token = args[0].asString(rt).utf8(rt);
            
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
            
            std::vector<uint8_t> responses_msgpack(responsesJson.begin(), responsesJson.end());
            std::string tokenCopy = token;
            std::vector<uint8_t> responsesCopy = responses_msgpack;
            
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
                    
                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_HIGH, 0), ^{
                        uint8_t* result_out = nullptr;
                        size_t result_out_len = 0;

                        bool success = acvm_resume_user_jsi(
                            tokenCopy.c_str(),
                            responsesCopy.data(), responsesCopy.size(),
                            &result_out, &result_out_len
                        );

                        if (!success) {
                            if (result_out != nullptr && result_out_len > 0) {
                                std::string errorJson(reinterpret_cast<const char*>(result_out), result_out_len);
                                acvm_free_buffer(result_out, result_out_len);
                                callInvoker->invokeAsync([reject, runtimePtr, errorJson = std::move(errorJson)]() {
                                    jsi::Runtime& rt = *runtimePtr;
                                    auto errorObj = jsi::Object(rt);
                                    errorObj.setProperty(rt, "__circuitErrorJson", jsi::String::createFromUtf8(rt, errorJson));
                                    reject->asObject(rt).asFunction(rt).call(rt, errorObj);
                                });
                            } else {
                                callInvoker->invokeAsync([reject, runtimePtr]() {
                                    jsi::Runtime& rt = *runtimePtr;
                                    reject->asObject(rt).asFunction(rt).call(
                                        rt, jsi::String::createFromAscii(rt, "acvm_resume_user_jsi failed")
                                    );
                                });
                            }
                            return;
                        }

                        std::vector<uint8_t> resultCopy(result_out, result_out + result_out_len);
                        acvm_free_buffer(result_out, result_out_len);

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
    // Install on globalThis.__acvmnativeV5
    // ========================================================================
    jsi::Object acvmnative(runtime);
    acvmnative.setProperty(runtime, "executeProtocolCircuit", std::move(executeProtocolCircuit));
    acvmnative.setProperty(runtime, "beginExecuteUserCircuit", std::move(beginExecuteUserCircuit));
    acvmnative.setProperty(runtime, "resumeExecuteUserCircuit", std::move(resumeExecuteUserCircuit));
    
    runtime.global().setProperty(runtime, "__acvmnativeV5", std::move(acvmnative));
}

@end

