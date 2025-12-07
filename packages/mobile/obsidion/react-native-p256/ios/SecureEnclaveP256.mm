#import "SecureEnclaveP256.h"
#import <React/RCTBridge+Private.h>
#import <React/RCTUtils.h>
#import <ReactCommon/RCTTurboModule.h>
#import <jsi/jsi.h>
#import <memory>

// Import Swift-generated header for the bridge class
// The header name is generated based on the module/product name
#if __has_include("react_native_p256-Swift.h")
#import "react_native_p256-Swift.h"
#elif __has_include(<react_native_p256/react_native_p256-Swift.h>)
#import <react_native_p256/react_native_p256-Swift.h>
#else
@import react_native_p256;
#endif

using namespace facebook;

@interface SecureEnclaveP256 () {
    SecureEnclaveP256Bridge *_swiftBridge;
    RCTBridge *_reactBridge;
}
@end

@implementation SecureEnclaveP256

RCT_EXPORT_MODULE(SecureEnclaveP256)

+ (BOOL)requiresMainQueueSetup {
    return YES;
}

- (instancetype)init {
    if (self = [super init]) {
        _swiftBridge = [[SecureEnclaveP256Bridge alloc] init];
    }
    return self;
}

- (void)setBridge:(RCTBridge *)bridge {
    _reactBridge = bridge;
}

- (RCTBridge *)bridge {
    return _reactBridge;
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(install) {
    RCTCxxBridge* cxxBridge = (RCTCxxBridge*)_reactBridge;
    if (cxxBridge == nil) {
        NSLog(@"[SecureEnclaveP256] ❌ Bridge is nil - cannot install JSI");
        return @false;
    }

    auto jsiRuntime = (jsi::Runtime*)cxxBridge.runtime;
    if (jsiRuntime == nil) {
        NSLog(@"[SecureEnclaveP256] ❌ Runtime is nil - JSI not ready");
        return @false;
    }

    auto& runtime = *jsiRuntime;
    auto callInvoker = _reactBridge.jsCallInvoker;

    [self installJSIBindings:runtime withCallInvoker:callInvoker];

    NSLog(@"[SecureEnclaveP256] ✅ JSI bindings installed on globalThis.__secureEnclave");
    return @true;
}

- (void)installJSIBindings:(jsi::Runtime&)runtime
           withCallInvoker:(std::shared_ptr<facebook::react::CallInvoker>)callInvoker {
    
    // Capture swift bridge directly (it's retained by self)
    SecureEnclaveP256Bridge *swiftBridge = _swiftBridge;
    
    // Create the __secureEnclave object
    auto secureEnclave = jsi::Object(runtime);
    
    // createKeyPair(alias: string) -> Promise<{ publicKey: string }>
    auto createKeyPair = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "createKeyPair"),
        1,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isString()) {
                throw jsi::JSError(rt, "createKeyPair: expected alias string");
            }
            
            std::string alias = args[0].asString(rt).utf8(rt);
            NSString *nsAlias = [NSString stringWithUTF8String:alias.c_str()];
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker, nsAlias](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    [swiftBridge createKeyPairWithAccountName:nsAlias completion:^(NSString * _Nullable publicKey, NSError * _Nullable error) {
                        if (error) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr, publicKey]() {
                                jsi::Runtime& rt = *runtimePtr;
                                auto result = jsi::Object(rt);
                                result.setProperty(rt, "publicKey", jsi::String::createFromUtf8(rt, publicKey.UTF8String));
                                resolve->asObject(rt).asFunction(rt).call(rt, result);
                            });
                        }
                    }];
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // fetchPublicKey(alias: string) -> Promise<{ publicKey: string }>
    auto fetchPublicKey = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "fetchPublicKey"),
        1,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isString()) {
                throw jsi::JSError(rt, "fetchPublicKey: expected alias string");
            }
            
            std::string alias = args[0].asString(rt).utf8(rt);
            NSString *nsAlias = [NSString stringWithUTF8String:alias.c_str()];
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker, nsAlias](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    [swiftBridge fetchPublicKeyWithAccountName:nsAlias completion:^(NSString * _Nullable publicKey, NSError * _Nullable error) {
                        if (error) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr, publicKey]() {
                                jsi::Runtime& rt = *runtimePtr;
                                auto result = jsi::Object(rt);
                                result.setProperty(rt, "publicKey", jsi::String::createFromUtf8(rt, publicKey.UTF8String));
                                resolve->asObject(rt).asFunction(rt).call(rt, result);
                            });
                        }
                    }];
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // deleteKeyPair(alias: string) -> Promise<bool>
    auto deleteKeyPair = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "deleteKeyPair"),
        1,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isString()) {
                throw jsi::JSError(rt, "deleteKeyPair: expected alias string");
            }
            
            std::string alias = args[0].asString(rt).utf8(rt);
            NSString *nsAlias = [NSString stringWithUTF8String:alias.c_str()];
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker, nsAlias](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    [swiftBridge deleteKeyPairWithAccountName:nsAlias completion:^(BOOL success, NSError * _Nullable error) {
                        if (error) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr, success]() {
                                jsi::Runtime& rt = *runtimePtr;
                                resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value(success));
                            });
                        }
                    }];
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // sign(alias: string, messageHex: string) -> Promise<{ r: string, s: string }>
    auto sign = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "sign"),
        2,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isString() || !args[1].isString()) {
                throw jsi::JSError(rt, "sign: expected alias and messageHex strings");
            }
            
            std::string alias = args[0].asString(rt).utf8(rt);
            std::string messageHex = args[1].asString(rt).utf8(rt);
            NSString *nsAlias = [NSString stringWithUTF8String:alias.c_str()];
            NSString *nsMessageHex = [NSString stringWithUTF8String:messageHex.c_str()];
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker, nsAlias, nsMessageHex](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    [swiftBridge signWithAccountName:nsAlias hexMessage:nsMessageHex completion:^(NSString * _Nullable r, NSString * _Nullable s, NSError * _Nullable error) {
                        if (error) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr, r, s]() {
                                jsi::Runtime& rt = *runtimePtr;
                                auto result = jsi::Object(rt);
                                result.setProperty(rt, "r", jsi::String::createFromUtf8(rt, r.UTF8String));
                                result.setProperty(rt, "s", jsi::String::createFromUtf8(rt, s.UTF8String));
                                resolve->asObject(rt).asFunction(rt).call(rt, result);
                            });
                        }
                    }];
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // hasKey(alias: string) -> Promise<bool>
    auto hasKey = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "hasKey"),
        1,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isString()) {
                throw jsi::JSError(rt, "hasKey: expected alias string");
            }
            
            std::string alias = args[0].asString(rt).utf8(rt);
            NSString *nsAlias = [NSString stringWithUTF8String:alias.c_str()];
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker, nsAlias](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    [swiftBridge hasKeyWithAccountName:nsAlias completion:^(BOOL exists, NSError * _Nullable error) {
                        if (error) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr, exists]() {
                                jsi::Runtime& rt = *runtimePtr;
                                resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value(exists));
                            });
                        }
                    }];
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // Set all functions on the secureEnclave object
    secureEnclave.setProperty(runtime, "createKeyPair", std::move(createKeyPair));
    secureEnclave.setProperty(runtime, "fetchPublicKey", std::move(fetchPublicKey));
    secureEnclave.setProperty(runtime, "deleteKeyPair", std::move(deleteKeyPair));
    secureEnclave.setProperty(runtime, "sign", std::move(sign));
    secureEnclave.setProperty(runtime, "hasKey", std::move(hasKey));
    
    // Install on globalThis
    runtime.global().setProperty(runtime, "__secureEnclave", std::move(secureEnclave));
}

@end
