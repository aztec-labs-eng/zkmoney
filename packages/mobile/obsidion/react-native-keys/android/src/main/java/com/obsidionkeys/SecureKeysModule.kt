package com.obsidionkeys

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.turbomodule.core.interfaces.CallInvokerHolder

/**
 * Android counterpart of ios/SecureKeys.mm: exposes a blocking install() that
 * installs the __secureKeys JSI bindings on the JS runtime.
 *
 * The JSI host functions call back into [SecureKeysBridge] (Kotlin) via fbjni,
 * mirroring how the iOS ObjC++ layer calls into SecureKeysBridge.swift.
 */
class SecureKeysModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private val bridge = SecureKeysBridge(reactContext)

  override fun getName() = NAME

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun install(): Boolean {
    val jsContext = reactApplicationContext.javaScriptContextHolder ?: return false
    if (jsContext.get() == 0L) return false
    val callInvokerHolder = reactApplicationContext.jsCallInvokerHolder ?: return false
    return nativeInstall(jsContext.get(), callInvokerHolder, bridge)
  }

  private external fun nativeInstall(
    jsiPtr: Long,
    callInvokerHolder: CallInvokerHolder,
    bridge: SecureKeysBridge,
  ): Boolean

  companion object {
    // Must match NativeModules.SecureKeys in src/SecureKeys.ts (same as the
    // iOS RCT_EXPORT_MODULE(SecureKeys) name).
    const val NAME = "SecureKeys"

    init {
      System.loadLibrary("securekeys_jsi")
    }
  }
}
