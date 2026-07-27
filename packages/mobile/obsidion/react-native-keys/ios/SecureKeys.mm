#import "SecureKeys.h"
#import <React/RCTBridge+Private.h>
#import <React/RCTUtils.h>
#import <ReactCommon/RCTTurboModule.h>
#import <jsi/jsi.h>
#import <memory>

// Import Swift-generated header for the bridge class
// The header name is generated based on the module/product name
#if __has_include("react_native_keys-Swift.h")
#import "react_native_keys-Swift.h"
#elif __has_include(<react_native_keys/react_native_keys-Swift.h>)
#import <react_native_keys/react_native_keys-Swift.h>
#else
@import react_native_keys;
#endif

using namespace facebook;

@interface SecureKeys () {
    SecureKeysBridge *_swiftBridge;
    RCTBridge *_reactBridge;
}
@end

@implementation SecureKeys

RCT_EXPORT_MODULE(SecureKeys)

+ (BOOL)requiresMainQueueSetup {
    return YES;
}

- (instancetype)init {
    if (self = [super init]) {
        _swiftBridge = [[SecureKeysBridge alloc] init];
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
        NSLog(@"[SecureKeys] ❌ Bridge is nil - cannot install JSI");
        return @false;
    }

    auto jsiRuntime = (jsi::Runtime*)cxxBridge.runtime;
    if (jsiRuntime == nil) {
        NSLog(@"[SecureKeys] ❌ Runtime is nil - JSI not ready");
        return @false;
    }

    auto& runtime = *jsiRuntime;
    auto callInvoker = _reactBridge.jsCallInvoker;

    [self installJSIBindings:runtime withCallInvoker:callInvoker];

    NSLog(@"[SecureKeys] ✅ JSI bindings installed on globalThis.__secureKeys");
    return @true;
}

- (void)installJSIBindings:(jsi::Runtime&)runtime
           withCallInvoker:(std::shared_ptr<facebook::react::CallInvoker>)callInvoker {
    
    // Capture swift bridge directly (it's retained by self)
    SecureKeysBridge *swiftBridge = _swiftBridge;
    
    // Create the __secureKeys object
    auto secureKeys = jsi::Object(runtime);
    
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
    
    // storeMasterSecret(value: string) -> Promise<void>
    auto storeMasterSecret = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "storeMasterSecret"),
        1,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isString()) {
                throw jsi::JSError(rt, "storeMasterSecret: expected value string");
            }
            
            std::string value = args[0].asString(rt).utf8(rt);
            NSString *nsValue = [NSString stringWithUTF8String:value.c_str()];
            
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker, nsValue](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    [swiftBridge storeMasterSecretWithValue:nsValue completion:^(BOOL success, NSError * _Nullable error) {
                        if (error || !success) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value::undefined());
                            });
                        }
                    }];
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // loadMasterSecret() -> Promise<string | null>
    auto loadMasterSecret = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "loadMasterSecret"),
        0,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    [swiftBridge loadMasterSecretWithCompletion:^(NSString * _Nullable value, NSError * _Nullable error) {
                        if (error) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr, value]() {
                                jsi::Runtime& rt = *runtimePtr;
                                if (value == nil) {
                                    resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value::null());
                                } else {
                                    resolve->asObject(rt).asFunction(rt).call(
                                        rt,
                                        jsi::String::createFromUtf8(rt, value.UTF8String)
                                    );
                                }
                            });
                        }
                    }];
                    
                    return jsi::Value::undefined();
                }
            ));
        }
    );
    
    // deleteMasterSecret() -> Promise<bool>
    auto deleteMasterSecret = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "deleteMasterSecret"),
        0,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);
                    
                    [swiftBridge deleteMasterSecretWithCompletion:^(BOOL success, NSError * _Nullable error) {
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
    
    // storeGrumpkinKey(value: string) -> Promise<void>
    auto storeGrumpkinKey = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "storeGrumpkinKey"),
        1,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isString()) {
                throw jsi::JSError(rt, "storeGrumpkinKey: expected value string");
            }

            std::string value = args[0].asString(rt).utf8(rt);
            NSString *nsValue = [NSString stringWithUTF8String:value.c_str()];

            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");

            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker, nsValue](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);

                    [swiftBridge storeGrumpkinKeyWithValue:nsValue completion:^(BOOL success, NSError * _Nullable error) {
                        if (error || !success) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value::undefined());
                            });
                        }
                    }];

                    return jsi::Value::undefined();
                }
            ));
        }
    );

    // loadGrumpkinKey() -> Promise<string | null>
    auto loadGrumpkinKey = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "loadGrumpkinKey"),
        0,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");

            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);

                    [swiftBridge loadGrumpkinKeyWithCompletion:^(NSString * _Nullable value, NSError * _Nullable error) {
                        if (error) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr, value]() {
                                jsi::Runtime& rt = *runtimePtr;
                                if (value == nil) {
                                    resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value::null());
                                } else {
                                    resolve->asObject(rt).asFunction(rt).call(
                                        rt,
                                        jsi::String::createFromUtf8(rt, value.UTF8String)
                                    );
                                }
                            });
                        }
                    }];

                    return jsi::Value::undefined();
                }
            ));
        }
    );

    // grumpkinKeyExists() -> Promise<bool>
    auto grumpkinKeyExists = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "grumpkinKeyExists"),
        0,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");

            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);

                    [swiftBridge grumpkinKeyExistsWithCompletion:^(BOOL exists, NSError * _Nullable error) {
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

    // deleteGrumpkinKey() -> Promise<bool>
    auto deleteGrumpkinKey = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "deleteGrumpkinKey"),
        0,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");

            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);

                    [swiftBridge deleteGrumpkinKeyWithCompletion:^(BOOL success, NSError * _Nullable error) {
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

    // storeMetricsDeviceId(value: string) -> Promise<void>
    auto storeMetricsDeviceId = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "storeMetricsDeviceId"),
        1,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isString()) {
                throw jsi::JSError(rt, "storeMetricsDeviceId: expected value string");
            }

            std::string value = args[0].asString(rt).utf8(rt);
            NSString *nsValue = [NSString stringWithUTF8String:value.c_str()];

            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");

            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker, nsValue](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);

                    [swiftBridge storeMetricsDeviceIdWithValue:nsValue completion:^(BOOL success, NSError * _Nullable error) {
                        if (error || !success) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value::undefined());
                            });
                        }
                    }];

                    return jsi::Value::undefined();
                }
            ));
        }
    );

    // loadMetricsDeviceId() -> Promise<string | null>
    auto loadMetricsDeviceId = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "loadMetricsDeviceId"),
        0,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");

            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);

                    [swiftBridge loadMetricsDeviceIdWithCompletion:^(NSString * _Nullable value, NSError * _Nullable error) {
                        if (error) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr, value]() {
                                jsi::Runtime& rt = *runtimePtr;
                                if (value == nil) {
                                    resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value::null());
                                } else {
                                    resolve->asObject(rt).asFunction(rt).call(
                                        rt,
                                        jsi::String::createFromUtf8(rt, value.UTF8String)
                                    );
                                }
                            });
                        }
                    }];

                    return jsi::Value::undefined();
                }
            ));
        }
    );

    // deleteMetricsDeviceId() -> Promise<bool>
    auto deleteMetricsDeviceId = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "deleteMetricsDeviceId"),
        0,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");

            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);

                    [swiftBridge deleteMetricsDeviceIdWithCompletion:^(BOOL success, NSError * _Nullable error) {
                        if (error) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr, success]() {
                                jsi::Runtime& rt = *runtimePtr;
                                resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value((bool)success));
                            });
                        }
                    }];

                    return jsi::Value::undefined();
                }
            ));
        }
    );

    // storePasskeyIdentityMap(value: string) -> Promise<void>
    auto storePasskeyIdentityMap = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "storePasskeyIdentityMap"),
        1,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isString()) {
                throw jsi::JSError(rt, "storePasskeyIdentityMap: expected value string");
            }

            std::string value = args[0].asString(rt).utf8(rt);
            NSString *nsValue = [NSString stringWithUTF8String:value.c_str()];

            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");

            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker, nsValue](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);

                    [swiftBridge storePasskeyIdentityMapWithValue:nsValue completion:^(BOOL success, NSError * _Nullable error) {
                        if (error || !success) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value::undefined());
                            });
                        }
                    }];

                    return jsi::Value::undefined();
                }
            ));
        }
    );

    // loadPasskeyIdentityMap() -> Promise<string | null>
    auto loadPasskeyIdentityMap = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "loadPasskeyIdentityMap"),
        0,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");

            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);

                    [swiftBridge loadPasskeyIdentityMapWithCompletion:^(NSString * _Nullable value, NSError * _Nullable error) {
                        if (error) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr, value]() {
                                jsi::Runtime& rt = *runtimePtr;
                                if (value == nil) {
                                    resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value::null());
                                } else {
                                    resolve->asObject(rt).asFunction(rt).call(
                                        rt,
                                        jsi::String::createFromUtf8(rt, value.UTF8String)
                                    );
                                }
                            });
                        }
                    }];

                    return jsi::Value::undefined();
                }
            ));
        }
    );

    // deletePasskeyIdentityMap() -> Promise<bool>
    auto deletePasskeyIdentityMap = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "deletePasskeyIdentityMap"),
        0,
        [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");

            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [swiftBridge, callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);

                    [swiftBridge deletePasskeyIdentityMapWithCompletion:^(BOOL success, NSError * _Nullable error) {
                        if (error) {
                            callInvoker->invokeAsync([reject, runtimePtr, error]() {
                                jsi::Runtime& rt = *runtimePtr;
                                NSString *msg = error.localizedDescription ?: @"Unknown error";
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg.UTF8String));
                            });
                        } else {
                            callInvoker->invokeAsync([resolve, runtimePtr, success]() {
                                jsi::Runtime& rt = *runtimePtr;
                                resolve->asObject(rt).asFunction(rt).call(rt, jsi::Value((bool)success));
                            });
                        }
                    }];

                    return jsi::Value::undefined();
                }
            ));
        }
    );

    // Set all functions on the secureKeys object
    secureKeys.setProperty(runtime, "createKeyPair", std::move(createKeyPair));
    secureKeys.setProperty(runtime, "fetchPublicKey", std::move(fetchPublicKey));
    secureKeys.setProperty(runtime, "deleteKeyPair", std::move(deleteKeyPair));
    secureKeys.setProperty(runtime, "sign", std::move(sign));
    secureKeys.setProperty(runtime, "hasKey", std::move(hasKey));
    secureKeys.setProperty(runtime, "storeMasterSecret", std::move(storeMasterSecret));
    secureKeys.setProperty(runtime, "loadMasterSecret", std::move(loadMasterSecret));
    secureKeys.setProperty(runtime, "deleteMasterSecret", std::move(deleteMasterSecret));
    secureKeys.setProperty(runtime, "storeGrumpkinKey", std::move(storeGrumpkinKey));
    secureKeys.setProperty(runtime, "loadGrumpkinKey", std::move(loadGrumpkinKey));
    secureKeys.setProperty(runtime, "grumpkinKeyExists", std::move(grumpkinKeyExists));
    secureKeys.setProperty(runtime, "deleteGrumpkinKey", std::move(deleteGrumpkinKey));
    secureKeys.setProperty(runtime, "storeMetricsDeviceId", std::move(storeMetricsDeviceId));
    secureKeys.setProperty(runtime, "loadMetricsDeviceId", std::move(loadMetricsDeviceId));
    secureKeys.setProperty(runtime, "deleteMetricsDeviceId", std::move(deleteMetricsDeviceId));
    secureKeys.setProperty(runtime, "storePasskeyIdentityMap", std::move(storePasskeyIdentityMap));
    secureKeys.setProperty(runtime, "loadPasskeyIdentityMap", std::move(loadPasskeyIdentityMap));
    secureKeys.setProperty(runtime, "deletePasskeyIdentityMap", std::move(deletePasskeyIdentityMap));

    // Install on globalThis
    runtime.global().setProperty(runtime, "__secureKeys", std::move(secureKeys));
}

@end

