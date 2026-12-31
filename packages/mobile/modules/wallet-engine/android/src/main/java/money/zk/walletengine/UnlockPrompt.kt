package money.zk.walletengine

import androidx.biometric.BiometricPrompt
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import javax.crypto.Cipher
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * Android's sheet for a strong fingerprint or face, which opens the kept account's `cipher` once it
 * passes. `tag` names the account under the title. It waits for the app to be in front, as when
 * Android replaced the page while the app was away. Called on the main thread.
 */
internal class UnlockPrompt(private val activity: FragmentActivity) {
  companion object {
    const val TITLE = "Open zk.money"
    const val FALLBACK = "Use passkey"
  }

  suspend fun check(cipher: Cipher, tag: String?): UnlockCheck {
    if (!awaitInFront(activity)) return UnlockCheck.CANCELLED
    return suspendCancellableCoroutine { done ->
      val prompt = BiometricPrompt(
        activity,
        ContextCompat.getMainExecutor(activity),
        object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
            if (done.isActive) done.resume(UnlockCheck.PASSED)
          }

          override fun onAuthenticationError(code: Int, text: CharSequence) {
            if (done.isActive) done.resume(ended(code))
          }
        },
      )
      val info = BiometricPrompt.PromptInfo.Builder()
        .setTitle(TITLE)
        .apply { if (!tag.isNullOrEmpty()) setSubtitle("@$tag") }
        .setNegativeButtonText(FALLBACK)
        .setAllowedAuthenticators(BIOMETRIC_STRONG)
        .setConfirmationRequired(false)
        .build()
      prompt.authenticate(info, BiometricPrompt.CryptoObject(cipher))
      done.invokeOnCancellation { activity.runOnUiThread { prompt.cancelAuthentication() } }
    }
  }

  private fun ended(code: Int): UnlockCheck = when (code) {
    BiometricPrompt.ERROR_NEGATIVE_BUTTON -> UnlockCheck.FALLBACK
    BiometricPrompt.ERROR_LOCKOUT,
    BiometricPrompt.ERROR_LOCKOUT_PERMANENT,
    BiometricPrompt.ERROR_NO_BIOMETRICS,
    BiometricPrompt.ERROR_HW_NOT_PRESENT,
    BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL,
    BiometricPrompt.ERROR_SECURITY_UPDATE_REQUIRED -> UnlockCheck.UNAVAILABLE
    else -> UnlockCheck.CANCELLED
  }
}

/**
 * Whether `activity` comes to the front, where a fingerprint or face sheet comes up: at once when it
 * is, and otherwise at its next resume, as when Android replaced the page while the app was away.
 * False once Android destroyed it, which no sheet comes up in. Called on the main thread.
 */
internal suspend fun awaitInFront(activity: FragmentActivity): Boolean {
  val lifecycle = activity.lifecycle
  if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return true
  if (lifecycle.currentState == Lifecycle.State.DESTROYED) return false
  return suspendCancellableCoroutine { done ->
    val observer = object : LifecycleEventObserver {
      override fun onStateChanged(source: androidx.lifecycle.LifecycleOwner, event: Lifecycle.Event) {
        if (event != Lifecycle.Event.ON_RESUME && event != Lifecycle.Event.ON_DESTROY) return
        lifecycle.removeObserver(this)
        if (done.isActive) done.resume(event == Lifecycle.Event.ON_RESUME)
      }
    }
    lifecycle.addObserver(observer)
    done.invokeOnCancellation { activity.runOnUiThread { lifecycle.removeObserver(observer) } }
  }
}
