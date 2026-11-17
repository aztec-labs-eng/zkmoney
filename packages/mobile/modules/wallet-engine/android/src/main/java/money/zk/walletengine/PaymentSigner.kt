package money.zk.walletengine

import android.app.Activity
import android.content.Context
import android.os.SystemClock
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner

/**
 * Has the passkey that signed in sign a transaction's hash for the page, once for each payment
 * the user confirms (docs/mobile/README.md, "Signing a payment"). Used on the main thread only.
 */
internal class PaymentSigner {
  /** The passkey that signed in. The page never names one. */
  var credential: ByteArray? = null
  /** Until when, in `SystemClock.elapsedRealtime`, the confirmed payment may have its one signature. */
  private var approvedUntil: Long? = null
  private var confirmed = false

  companion object {
    /** A payment is built in seconds, so a sheet that comes up later was not asked for. */
    private const val APPROVAL_LASTS_MS = 120_000L
  }

  /**
   * Runs a request the user has just confirmed, during which the page may ask for one signature.
   * One at a time: a second would take the first one's approval.
   */
  suspend fun <T> approving(request: suspend () -> T): T {
    if (confirmed) throw EngineException("WalletEngineRefused", "a confirmed payment is still running")
    confirmed = true
    approvedUntil = SystemClock.elapsedRealtime() + APPROVAL_LASTS_MS
    try {
      return request()
    } finally {
      confirmed = false
      approvedUntil = null
    }
  }

  /**
   * The signature over `hash` as the page's `PasskeySignature` in JSON, or `null` when the user
   * closed the sheet.
   */
  suspend fun sign(hash: String, activity: Activity?, context: Context): String {
    val until = approvedUntil
    if (until == null || until <= SystemClock.elapsedRealtime() || !inFront(activity)) {
      throw EngineException("WalletEngineRefused", "no confirmed payment is waiting for a signature")
    }
    approvedUntil = null
    val credential = credential
    val request = PasskeyRequest.bundled(context)
    val bytes = hash.hexToBytes()
    if (credential == null || request == null || activity == null || bytes?.size != 32) {
      throw EngineException("WalletEngineRefused", "this build has no passkey to sign with")
    }
    return PasskeyPrompt(activity).sign(bytes, credential, request) ?: "null"
  }
}

/** Whether `activity` is in front, which is where a passkey sheet the user asked for comes up. */
internal fun inFront(activity: Activity?): Boolean =
  (activity as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true
