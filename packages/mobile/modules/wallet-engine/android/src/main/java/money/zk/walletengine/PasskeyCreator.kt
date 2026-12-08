package money.zk.walletengine

import android.app.Activity
import android.content.Context
import android.os.SystemClock
import org.json.JSONObject

/**
 * Has Android create a passkey for the page, once for each sign-up the user starts, and read the
 * new passkey's PRF once when its creation gave none (internal-docs/mobile/README.md, "Creating a
 * passkey"). Used on the main thread only.
 */
internal class PasskeyCreator {
  /** Until when, in `SystemClock.elapsedRealtime`, the confirmed request may ask for its one passkey. */
  private var approvedUntil: Long? = null
  private var confirmed = false
  /** The passkey the running request created: the only one its read may name. */
  private var created: ByteArray? = null
  private var readOnce = false

  companion object {
    /**
     * The page asks for the passkey as soon as the request starts, so a sheet that comes up later
     * was not asked for.
     */
    private const val APPROVAL_LASTS_MS = 120_000L

    /** The page's `PasskeyRefused`: no sheet came up, as the phone has no screen lock. */
    internal const val NO_SCREEN_LOCK = """{"refused":"noScreenLock"}"""
  }

  /**
   * Runs a request the user has just confirmed, during which the page may create one passkey and
   * read it once. Gives the page's reply and the passkey it created. One at a time.
   */
  suspend fun approving(request: suspend () -> String): Pair<String, ByteArray?> {
    if (confirmed) throw EngineException("WalletEngineRefused", "a sign-up is still running")
    confirmed = true
    approvedUntil = SystemClock.elapsedRealtime() + APPROVAL_LASTS_MS
    try {
      val reply = request()
      return reply to created
    } finally {
      confirmed = false
      approvedUntil = null
      created = null
      readOnce = false
    }
  }

  /**
   * A new passkey for the name and handle the page wrote, as the page's `PasskeyRegistration` in
   * JSON, `null` when the user closed the sheet, or `NO_SCREEN_LOCK` on a phone with no screen lock.
   */
  suspend fun create(ask: String, activity: Activity?, context: Context): String {
    val until = approvedUntil
    if (until == null || until <= SystemClock.elapsedRealtime() || !inFront(activity)) {
      throw EngineException("WalletEngineRefused", "no confirmed sign-up is waiting for a passkey")
    }
    approvedUntil = null
    val request = PasskeyRequest.bundled(context)
    if (request == null || activity == null) {
      throw EngineException("WalletEngineRefused", "this build cannot ask Android for a passkey")
    }
    val fields = runCatching { JSONObject(ask) }.getOrNull()
    val userName = fields?.opt("userName") as? String
    val userHandle = (fields?.opt("userHandle") as? String)?.hexToBytes()
    // WebAuthn's limit on a user handle.
    if (userName.isNullOrEmpty() || userHandle == null || userHandle.size !in 1..64) {
      throw EngineException("WalletEngineRefused", "the page asked for a passkey without a name and handle")
    }
    val made = try {
      PasskeyPrompt(activity).create(userName, userHandle, request)
    } catch (_: NoScreenLockException) {
      return NO_SCREEN_LOCK
    } ?: return "null"
    created = made.second
    return made.first
  }

  /**
   * The PRF of the passkey the running request created, as the page's `PasskeyAssertion` in JSON,
   * or `null` when the user closed the sheet.
   */
  suspend fun read(ask: String, activity: Activity?, context: Context): String {
    val created = created
    if (!confirmed || created == null || readOnce || !inFront(activity)) {
      throw EngineException("WalletEngineRefused", "no passkey was just created to read")
    }
    readOnce = true
    val named = runCatching { JSONObject(ask).opt("credentialId") }.getOrNull()
    if (named != created.base64url()) {
      throw EngineException("WalletEngineRefused", "the page named another passkey than the one just created")
    }
    val request = PasskeyRequest.bundled(context)
    if (request == null || activity == null) {
      throw EngineException("WalletEngineRefused", "this build cannot ask Android for a passkey")
    }
    return PasskeyPrompt(activity).read(created, request) ?: "null"
  }
}
