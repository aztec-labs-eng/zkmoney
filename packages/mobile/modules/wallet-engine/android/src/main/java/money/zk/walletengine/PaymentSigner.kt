package money.zk.walletengine

import android.app.Activity
import android.content.Context
import android.os.SystemClock
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import kotlin.coroutines.resume
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/**
 * Has the passkey that signed in sign a transaction's hash for the page, once for each payment
 * the user confirms (internal-docs/mobile/README.md, "Signing a payment"). Used on the main thread only.
 */
internal class PaymentSigner {
  companion object {
    /** The sheet's title while the phone key signs. */
    const val PHONE_KEY_TITLE = "Approve payment"
  }

  /** The passkey that signed in. The page never names one. */
  var credential: ByteArray? = null
  private val window = SigningWindow(SystemClock::elapsedRealtime)

  /**
   * Runs a request the user has just confirmed, during which the page may ask for one signature.
   * One at a time: a second would take the first one's approval.
   */
  suspend fun <T> approving(request: suspend () -> T): T = window.approving(request)

  /**
   * The signature over `hash` as the page's `PasskeySignature` in JSON, or `null` when the user
   * closed the sheet. It waits while the app is out of front, and reads `activity` once it is back.
   */
  suspend fun sign(hash: String, activity: () -> Activity?, context: Context): String =
    window.sign({ inFront(activity()) }, { deadline -> awaitFront(activity, deadline) }) {
      val credential = credential
      val request = PasskeyRequest.bundled(context)
      val bytes = hash.hexToBytes()
      val front = activity()
      if (credential == null || request == null || front == null || bytes?.size != 32) {
        throw EngineException("WalletEngineRefused", "this build has no passkey to sign with")
      }
      val onSecurityKey = SecurityKeyPasskeys.holds(context, credential)
      PasskeyPrompt(front).sign(bytes, credential, request, onSecurityKey) ?: "null"
    }

  /**
   * The signature over a hash of the phone key in a slot, which `asked` names in JSON as `slot`
   * and `hash`, as `sign` gives the passkey's, from the same window: each payment has one
   * signature, from either key. `null` when the user closed the sheet. While the fingerprint or
   * face check can't approve the key, such as after too many tries, it answers
   * `PhoneKey.UNAVAILABLE_ANSWER` and leaves the signature to the passkey.
   */
  suspend fun signPhoneKey(asked: String, activity: () -> Activity?, context: Context): String {
    val ask = runCatching { JSONObject(asked) }.getOrNull()
    val slot = (ask?.opt("slot") as? String)?.let(PhoneKeySlot::of)
    val hash = ask?.opt("hash") as? String
    if (slot == null || hash == null) {
      throw EngineException("WalletEngineRefused", "a phone key's signature names its slot and hash")
    }
    return window.sign(
      { inFront(activity()) },
      { deadline -> awaitFront(activity, deadline) },
      { it != PhoneKey.UNAVAILABLE_ANSWER },
    ) {
      val request = PasskeyRequest.bundled(context)
      val bytes = hash.hexToBytes()
      val front = activity() as? FragmentActivity
      if (request == null || front == null || bytes == null) {
        throw EngineException("WalletEngineRefused", "this build has no passkey domain to sign for")
      }
      PhoneKey(context, slot)
        .sign(front, bytes, request.rpId, PHONE_KEY_TITLE, null, PhoneKeyMaker.CANCEL) ?: "null"
    }
  }

  /**
   * Whether the app's current activity comes in front before `deadline`, on
   * `SystemClock.elapsedRealtime`. When Android destroys that activity, as when it makes it again,
   * the wait follows the one that replaces it.
   */
  private suspend fun awaitFront(activity: () -> Activity?, deadline: Long): Boolean =
    withTimeoutOrNull(deadline - SystemClock.elapsedRealtime()) {
      // Only while the app has no live activity, until Android makes the next one.
      while (!resumes(activity())) delay(250)
      true
    } ?: false

  /** Whether `activity` comes to `RESUMED`: false at once with no live activity, and once it is destroyed. */
  private suspend fun resumes(activity: Activity?): Boolean {
    val lifecycle = (activity as? LifecycleOwner)?.lifecycle ?: return false
    if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return true
    if (lifecycle.currentState == Lifecycle.State.DESTROYED) return false
    return suspendCancellableCoroutine { continuation ->
      val observer = object : LifecycleEventObserver {
        override fun onStateChanged(source: LifecycleOwner, event: Lifecycle.Event) {
          if (event != Lifecycle.Event.ON_RESUME && event != Lifecycle.Event.ON_DESTROY) return
          lifecycle.removeObserver(this)
          continuation.resume(event == Lifecycle.Event.ON_RESUME)
        }
      }
      lifecycle.addObserver(observer)
      continuation.invokeOnCancellation { lifecycle.removeObserver(observer) }
    }
  }
}

/**
 * The window in which the page may have one signature for the payment the user confirmed, from the
 * confirm for two minutes (internal-docs/mobile/android.md, "Signing a payment"). It has no Android types,
 * so JVM tests drive it on virtual time. Used on the main thread only.
 */
internal class SigningWindow(
  /** Now, in milliseconds, on the clock the window's end is set on. */
  private val now: () -> Long,
) {
  companion object {
    /** A payment is built in seconds, so a sheet that comes up later was not asked for. */
    const val LASTS_MS = 120_000L
  }

  /** One confirmed request's approval. Each is its own, so a wait from one never passes on another. */
  private class Approval(val until: Long) {
    var taken = false
  }

  private var open: Approval? = null

  suspend fun <T> approving(request: suspend () -> T): T {
    if (open != null) throw EngineException("WalletEngineRefused", "a confirmed payment is still running")
    val approval = Approval(now() + LASTS_MS)
    open = approval
    try {
      return request()
    } finally {
      open = null
    }
  }

  /**
   * Takes the open approval's one signature, and runs `sheet` while the app is in front. Out of
   * front, it waits until the app is back or the window ends: `awaitFront` is true once the app
   * is in front before the deadline it is given, on `now`'s clock, and false once that passes.
   * When `made` says an answer holds no signature, such as the phone key's while Android has locked
   * the fingerprint check, the payment keeps its one signature.
   */
  suspend fun <T> sign(
    inFront: () -> Boolean,
    awaitFront: suspend (deadline: Long) -> Boolean,
    made: (T) -> Boolean = { true },
    sheet: suspend () -> T,
  ): T {
    val approval = open
    if (approval == null || approval.taken || approval.until <= now()) throw refused()
    approval.taken = true
    if (!inFront() && !awaitFront(approval.until)) throw refused()
    // The confirmed request may have ended while the signature waited, and another begun.
    if (open !== approval || approval.until <= now()) throw refused()
    val answer = sheet()
    if (!made(answer) && open === approval) approval.taken = false
    return answer
  }

  private fun refused() = EngineException("WalletEngineRefused", "no confirmed payment is waiting for a signature")
}

/** Whether `activity` is in front, which is where a passkey sheet the user asked for comes up. */
internal fun inFront(activity: Activity?): Boolean =
  (activity as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true
