package money.zk.walletengine

import android.app.Activity
import android.content.Context
import android.os.SystemClock
import androidx.credentials.exceptions.domerrors.InvalidStateError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import java.util.Base64
import kotlinx.coroutines.delay
import org.json.JSONObject

/**
 * Has Android create a passkey for the page, once for each sign-up the user starts, and read the
 * new passkey's PRF once when its creation gave none (internal-docs/mobile/README.md, "Creating a
 * passkey"). A backup passkey's request runs inside the sign-up's, with leave of its own. Used on
 * the main thread only.
 */
internal class PasskeyCreator {
  /** One confirmed request's leave to create a passkey and read it once. */
  private class Approval(
    /** Until when, in `SystemClock.elapsedRealtime`, the request may ask for its one passkey. */
    var until: Long?,
  ) {
    /** The passkey the request created: the only one its read may name. */
    var created: ByteArray? = null
    /** Until when, on the same clock, the page may read the passkey it created. */
    var readUntil = 0L
    var onSecurityKey = false
    var readOnce = false
  }

  private var signUp: Approval? = null
  /** A backup passkey's request, which runs while the sign-up waits for its second key. */
  private var backup: Approval? = null

  companion object {
    /**
     * The page asks for the passkey as soon as the request starts, and for the read as soon as the
     * passkey is made, so a sheet that comes up later was not asked for.
     */
    private const val APPROVAL_LASTS_MS = 120_000L

    /** The page's `PasskeyRefused`: no sheet came up, as the phone has no screen lock. */
    internal const val NO_SCREEN_LOCK = """{"refused":"noScreenLock"}"""

    /** The page's `PasskeyRefused`: the person picked where the sign-up passkey already is. */
    internal const val EXCLUDED = """{"refused":"excluded"}"""

    /** Where this phone can make a backup passkey. */
    internal val BACKUP_PLACES = listOf("securityKey", "manager")
  }

  /**
   * Runs a request the user has just confirmed, during which the page may create one passkey and
   * read it once: a backup passkey when `backup`. Gives the page's reply and the passkey it
   * created. One of each kind at a time.
   */
  suspend fun approving(
    backup: Boolean = false,
    request: suspend () -> String,
  ): Pair<String, ByteArray?> {
    if ((if (backup) this.backup else signUp) != null) {
      throw EngineException("WalletEngineRefused", "a request that creates a passkey is still running")
    }
    val approval = Approval(SystemClock.elapsedRealtime() + APPROVAL_LASTS_MS)
    if (backup) this.backup = approval else signUp = approval
    try {
      val reply = request()
      return reply to approval.created
    } finally {
      if (backup) this.backup = null else signUp = null
    }
  }

  /**
   * A new passkey for the name and handle the page wrote, as the page's `PasskeyRegistration` in
   * JSON, `null` when the user closed the sheet, or a `PasskeyRefused`.
   */
  suspend fun create(ask: String, activity: Activity?, context: Context): String {
    val approval = backup ?: signUp
    val until = approval?.until ?: 0L
    if (approval == null || until <= SystemClock.elapsedRealtime() || !inFront(activity)) {
      throw EngineException("WalletEngineRefused", "no confirmed sign-up is waiting for a passkey")
    }
    approval.until = null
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
    val asked = backupIn(fields)
    if ((asked != null) != (approval === backup)) {
      throw EngineException("WalletEngineRefused", "the page asked for another kind of passkey than this request creates")
    }
    val made = try {
      PasskeyPrompt(activity).create(userName, userHandle, request, asked)
    } catch (_: NoScreenLockException) {
      return NO_SCREEN_LOCK
    } catch (e: CreatePublicKeyCredentialDomException) {
      // Credential Manager's word for a manager or key that holds an excluded passkey.
      if (asked == null || e.domError !is InvalidStateError) throw e
      return EXCLUDED
    } ?: return "null"
    approval.created = made.credential
    approval.readUntil = SystemClock.elapsedRealtime() + APPROVAL_LASTS_MS
    approval.onSecurityKey = made.onSecurityKey
    if (made.onSecurityKey) SecurityKeyPasskeys.remember(context, made.credential)
    return made.answer
  }

  /**
   * The PRF of the passkey the running request created, as the page's `PasskeyAssertion` in JSON,
   * or `null` when the user closed the sheet. The page asks as the creation's sheet goes, which
   * can be before Android resumes the app's activity, so the read waits for the activity in front,
   * within two minutes of the creation, and reads `activity` once it is back.
   */
  suspend fun read(ask: String, activity: () -> Activity?, context: Context): String {
    val approval = backup ?: signUp
    val created = approval?.created
    if (approval == null || created == null || approval.readOnce ||
      approval.readUntil <= SystemClock.elapsedRealtime()
    ) {
      throw noRead()
    }
    approval.readOnce = true
    val named = runCatching { JSONObject(ask).opt("credentialId") }.getOrNull()
    if (named != created.base64url()) {
      throw EngineException("WalletEngineRefused", "the page named another passkey than the one just created")
    }
    // The request may end while the read waits.
    val open = { (backup ?: signUp) === approval && approval.readUntil > SystemClock.elapsedRealtime() }
    while (!inFront(activity())) {
      if (!open()) throw noRead()
      delay(250)
    }
    if (!open()) throw noRead()
    val request = PasskeyRequest.bundled(context)
    val front = activity()
    if (request == null || front == null) {
      throw EngineException("WalletEngineRefused", "this build cannot ask Android for a passkey")
    }
    return PasskeyPrompt(front).read(created, request, approval.onSecurityKey) ?: "null"
  }

  private fun noRead() = EngineException("WalletEngineRefused", "no passkey was just created to read")

  /**
   * The backup passkey the page asked for: where it goes, and the sign-up passkey's id in
   * base64url. Null when the page asked for none.
   */
  private fun backupIn(fields: JSONObject?): PasskeyBackup? {
    if (fields == null || fields.isNull("backup")) return null
    val asked = fields.optJSONObject("backup")
    val place = asked?.opt("where") as? String
    val exclude = (asked?.opt("exclude") as? String)
      ?.let { runCatching { Base64.getUrlDecoder().decode(it) }.getOrNull() }
    // WebAuthn's limits on a credential id.
    if (place !in BACKUP_PLACES || exclude == null || exclude.size !in 16..1023) {
      throw EngineException("WalletEngineRefused", "the page asked for a backup passkey this phone can't make")
    }
    return PasskeyBackup(exclude, place == "securityKey")
  }
}
