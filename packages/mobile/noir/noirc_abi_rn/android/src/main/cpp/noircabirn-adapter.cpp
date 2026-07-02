#include <fbjni/fbjni.h>
#include <jni.h>
#include <jsi/jsi.h>
#include <ReactCommon/CallInvokerHolder.h>

#include "NoircAbiRNBindings.hpp"

using namespace facebook;

extern "C" JNIEXPORT jboolean JNICALL
Java_com_noircabirn_NoircAbiRNModule_nativeInstall(JNIEnv* /*env*/,
                                                   jobject /*thiz*/,
                                                   jlong jsiPtr,
                                                   jobject callInvokerHolderObj) {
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

  noircabirn::installJSIBindings(*runtime, callInvoker);
  return JNI_TRUE;
}

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return jni::initialize(vm, [] {});
}
