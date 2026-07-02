#include <ReactCommon/CallInvokerHolder.h>
#include <fbjni/fbjni.h>
#include <jni.h>
#include <jsi/jsi.h>

#include "SecureKeysBindings.hpp"

using namespace facebook;

extern "C" JNIEXPORT jboolean JNICALL
Java_com_obsidionkeys_SecureKeysModule_nativeInstall(JNIEnv* /*env*/,
                                                     jobject /*thiz*/,
                                                     jlong jsiPtr,
                                                     jobject callInvokerHolderObj,
                                                     jobject bridgeObj) {
  auto* runtime = reinterpret_cast<jsi::Runtime*>(jsiPtr);
  if (runtime == nullptr) {
    return JNI_FALSE;
  }

  auto holder = jni::alias_ref<react::CallInvokerHolder::javaobject>{
      reinterpret_cast<react::CallInvokerHolder::javaobject>(callInvokerHolderObj)};
  auto callInvoker = holder->cthis()->getCallInvoker();
  if (callInvoker == nullptr) {
    return JNI_FALSE;
  }

  if (bridgeObj == nullptr) {
    return JNI_FALSE;
  }
  auto bridge = jni::make_global(jni::wrap_alias(bridgeObj));

  securekeys::installJSIBindings(*runtime, callInvoker, std::move(bridge));
  return JNI_TRUE;
}

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return jni::initialize(vm, [] {});
}
