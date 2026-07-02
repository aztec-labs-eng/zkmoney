package com.acvmrn

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.turbomodule.core.interfaces.CallInvokerHolder

/**
 * Android counterpart of ios/ACVMRN.mm: exposes a blocking install() that
 * installs the __acvmnative JSI bindings on the JS runtime.
 */
class ACVMRNModule(reactContext: ReactApplicationContext) :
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
    const val NAME = "ACVMRN"

    init {
      System.loadLibrary("acvmrn_jsi")
    }
  }
}
