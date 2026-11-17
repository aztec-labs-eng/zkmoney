// The entry point the app's Kotlin calls on Android, for this declaration:
//
//   package money.zk.walletengine
//   object ZkmProverV6 {
//       @JvmStatic external fun prove(inputsPath: String, outDir: String, crsDir: String, lowMemory: Boolean): String?
//   }
//
// It returns null once the proof is written, and the reason otherwise. The proof itself is the C
// entry point's, so both platforms prove through one function.
#include "zkm_prover.h"

#include <jni.h>

namespace {

/** A path argument's characters. Modified UTF-8 is UTF-8 for any path without NUL or emoji. */
struct Path {
    char chars[4096] = {};

    bool read(JNIEnv* env, jstring string)
    {
        if (string == nullptr || env->GetStringUTFLength(string) >= static_cast<jsize>(sizeof chars)) {
            return false;
        }
        env->GetStringUTFRegion(string, 0, env->GetStringLength(string), chars);
        return true;
    }
};

} // namespace

extern "C" JNIEXPORT jstring JNICALL ZKM_JNI_PROVE(
    JNIEnv* env, jclass /*prover*/, jstring inputs_path, jstring out_dir, jstring crs_dir, jboolean low_memory)
{
    Path inputs;
    Path out;
    Path crs;
    if (!inputs.read(env, inputs_path) || !out.read(env, out_dir) || !crs.read(env, crs_dir)) {
        return env->NewStringUTF("a path argument is null or longer than 4095 bytes");
    }
    char err[1024] = {};
    if (ZKM_PROVE(inputs.chars, out.chars, crs.chars, low_memory == JNI_FALSE ? 0 : 1, err, sizeof err) == 0) {
        return nullptr;
    }
    // NewStringUTF takes modified UTF-8, and CheckJNI aborts the app on anything else.
    for (char* c = err; *c != '\0'; ++c) {
        if (static_cast<unsigned char>(*c) >= 0x80) {
            *c = '?';
        }
    }
    return env->NewStringUTF(err);
}
