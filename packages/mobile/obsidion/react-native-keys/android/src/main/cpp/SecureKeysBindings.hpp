#pragma once

#include <ReactCommon/CallInvoker.h>
#include <fbjni/fbjni.h>
#include <jsi/jsi.h>
#include <memory>

namespace securekeys {

/**
 * Installs the __secureKeys JSI bindings on the given runtime with the SAME
 * function names, signatures, and promise semantics as ios/SecureKeys.mm:
 *
 *   createKeyPair(alias)            -> Promise<{ publicKey: string }>
 *   fetchPublicKey(alias)           -> Promise<{ publicKey: string }>
 *   deleteKeyPair(alias)            -> Promise<boolean>
 *   sign(alias, messageHex)         -> Promise<{ r: string, s: string }>
 *   hasKey(alias)                   -> Promise<boolean>
 *   storeMasterSecret(value)        -> Promise<void>
 *   loadMasterSecret()              -> Promise<string | null>
 *   deleteMasterSecret()            -> Promise<boolean>
 *   storeGrumpkinKey(value)         -> Promise<void>
 *   loadGrumpkinKey()               -> Promise<string | null>
 *   grumpkinKeyExists()             -> Promise<boolean>
 *   deleteGrumpkinKey()             -> Promise<boolean>
 *   storePasskeyIdentityMap(value)  -> Promise<void>
 *   loadPasskeyIdentityMap()        -> Promise<string | null>
 *   deletePasskeyIdentityMap()      -> Promise<boolean>
 *
 * Each function does its work on a detached std::thread (mirroring the GCD
 * background queues of the Swift bridge), calling back into the Kotlin
 * com.obsidionkeys.SecureKeysBridge object via fbjni, and resolves/rejects
 * on the JS thread via CallInvoker::invokeAsync. Rejections carry a plain
 * string message, exactly like the iOS bridge.
 *
 * `bridge` is a global ref to the Kotlin SecureKeysBridge instance owned by
 * SecureKeysModule.
 */
void installJSIBindings(facebook::jsi::Runtime& runtime,
                        std::shared_ptr<facebook::react::CallInvoker> callInvoker,
                        facebook::jni::global_ref<facebook::jni::JObject> bridge);

} // namespace securekeys
