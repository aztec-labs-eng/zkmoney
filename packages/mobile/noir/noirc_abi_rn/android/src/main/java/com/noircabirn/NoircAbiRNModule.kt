package com.noircabirn

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.turbomodule.core.interfaces.CallInvokerHolder

/**
 * Android counterpart of ios/NoircAbiRN.mm: exposes a blocking install() that
 * installs the __noircabinative JSI bindings on the JS runtime.
 */
class NoircAbiRNModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName() = NAME

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun install(): Boolean {
    val jsContext = reactApplicationContext.javaScriptContextHolder ?: return false
    if (jsContext.get() == 0L) return false
    val callInvokerHolder = reactApplicationContext.jsCallInvokerHolder ?: return false
    return nativeInstall(jsContext.get(), callInvokerHolder)
  }

  private external fun nativeInstall(jsiPtr: Long, callInvokerHolder: CallInvokerHolder): Boolean

  companion object {
    const val NAME = "NoircAbiRN"

    init {
      System.loadLibrary("noircabirn_jsi")
    }
  }
}
