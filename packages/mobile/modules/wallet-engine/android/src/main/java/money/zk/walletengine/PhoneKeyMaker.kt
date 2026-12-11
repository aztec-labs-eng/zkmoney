package money.zk.walletengine

import android.app.Activity
import android.content.Context
import android.os.SystemClock
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * Has the phone make a phone key for the page, once for each choice the user confirms, and reads
 * the page the phone key's state (`PhoneKey.kt`). Used on the main thread only.
 */
internal class PhoneKeyMaker {
  /** Until when, in `SystemClock.elapsedRealtime`, the confirmed request may ask for its one key. */
  private var approvedUntil: Long? = null
  private var confirmed = false
  /** The confirmed requests so far, which tell a make whether its own still runs. */
  private var runs = 0
  /** The request whose make made the phone key, which may delete it while it still runs. */
  private var madeIn: Int? = null

  companion object {
    /** The sheet's title while the phone makes its key. */
    const val TITLE = "Add a phone key"
    const val CANCEL = "Cancel"

    /**
     * The page asks for the key as soon as the request starts, so a sheet that comes up later was
     * not asked for.
     */
    private const val APPROVAL_LASTS_MS = 120_000L

    /** The phone key's state as the page's `PhoneKeyState` in JSON, read with no sheet. */
    fun state(context: Context): String {
      val key = PhoneKey(context)
      val state = key.state()
      val read = JSONObject().put("state", state.name.lowercase())
      if (state != PhoneKey.State.NONE) {
        key.credential()?.let { (credentialId, pubkey) ->
          read.put("credentialId", credentialId).put("pubkey", pubkey)
        }
      }
      return read.toString()
    }
  }

  /**
   * Runs a request the user has just confirmed, during which the page may have the phone make one
   * phone key. One at a time. A key made for a request whose page went away is deleted.
   */
  suspend fun approving(context: Context, request: suspend () -> String): String {
    if (confirmed) throw EngineException("WalletEngineRefused", "a phone key's choice is still running")
    confirmed = true
    runs += 1
    approvedUntil = SystemClock.elapsedRealtime() + APPROVAL_LASTS_MS
    try {
      return request()
    } catch (e: EngineException) {
      // The page went away, and no account will list a key it made: delete it here.
      if (e.code == "WalletEnginePageLost") runCatching { forget(context) }
      throw e
    } finally {
      confirmed = false
      approvedUntil = null
    }
  }

  /** A new phone key as the page's `MadePhoneKey` in JSON, or `null` when the user closed the sheet. */
  suspend fun make(activity: Activity, context: Context): String {
    val until = approvedUntil
    if (until == null || until <= SystemClock.elapsedRealtime() || !inFront(activity)) {
      throw EngineException("WalletEngineRefused", "no confirmed choice is waiting for a phone key")
    }
    approvedUntil = null
    val window = activity as? FragmentActivity ?: throw EngineException(
      "WalletEngineNoWindow", "The app has no window to show the fingerprint sheet in.")
    val run = runs
    val key = PhoneKey(context)
    val made = key.make(window, TITLE, null, CANCEL) ?: return "null"
    // Its request ended during the sheet, so no account will list the key.
    if (!confirmed || run != runs) {
      withContext(NonCancellable + Dispatchers.IO) { runCatching { key.forget() } }
      throw EngineException("WalletEngineRefused", "the choice ended while the phone key was being made")
    }
    madeIn = run
    return JSONObject()
      .put("credentialId", made.credentialId)
      .put("pubkey", made.pubkey)
      .put("secret", made.secret)
      .toString()
  }

  /** Deletes the key this request's make made, whose seal failed: no account lists it. */
  suspend fun forget(context: Context): String {
    if (!confirmed || madeIn != runs) {
      throw EngineException("WalletEngineRefused", "no phone key of this choice to delete")
    }
    madeIn = null
    withContext(NonCancellable + Dispatchers.IO) { PhoneKey(context).forget() }
    return "null"
  }
}
