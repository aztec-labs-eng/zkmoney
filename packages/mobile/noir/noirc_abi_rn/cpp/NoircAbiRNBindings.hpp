#pragma once

#include <jsi/jsi.h>
#include <ReactCommon/CallInvoker.h>
#include <memory>

namespace noircabirn {

/**
 * Installs the __noircabinative JSI bindings (serializeWitnessJSI,
 * abiEncodeJSI, abiDecodeJSI, abiDecodeErrorJSI) on the given runtime.
 *
 * Portable C++ shared by the Android JNI adapter. Mirrors the bindings
 * installed by ios/NoircAbiRN.mm, with std::thread in place of GCD for
 * background execution.
 */
void installJSIBindings(facebook::jsi::Runtime& runtime,
                        std::shared_ptr<facebook::react::CallInvoker> callInvoker);

} // namespace noircabirn
