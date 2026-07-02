#include <jni.h>
#include "BBRNOnLoad.hpp"

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return margelo::nitro::bbrn::initialize(vm);
}
