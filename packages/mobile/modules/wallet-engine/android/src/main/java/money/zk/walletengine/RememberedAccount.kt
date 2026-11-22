package money.zk.walletengine

import android.content.Context
import org.json.JSONObject

/**
 * The account the phone remembers, so the app can greet it before any passkey: the last that
 * signed in, by its @tag and its passkey's id as base64url. It outlives a sign-out, and the app's
 * `forgetRememberedAccount` deletes it (docs/mobile/README.md, "Signing in").
 */
internal data class RememberedAccount(val tag: String, val credentialId: String) {
  /** As the app reads it: `{ tag, credentialId }` in JSON. */
  fun json(): String = JSONObject().put("tag", tag).put("credentialId", credentialId).toString()

  companion object {
    private const val FILE = "money.zk.walletengine"
    private const val KEY = "remembered-account"

    /**
     * What the phone remembers once the page answered a sign-in by `credentialId` with `reply`, an
     * `EngineReply`. A sign-in the page refused leaves `remembered`. An account with no tag leaves
     * none: the phone never greets an account other than the last that signed in.
     */
    fun after(reply: String, credentialId: String, remembered: RememberedAccount?): RememberedAccount? {
      val fields = runCatching { JSONObject(reply) }.getOrNull() ?: return remembered
      if (fields.opt("ok") != true) return remembered
      val tag = fields.optJSONObject("value")?.opt("tag") as? String
      return if (tag.isNullOrEmpty()) null else RememberedAccount(tag, credentialId)
    }

    /** Null for anything but a remembered account's JSON. */
    fun parse(json: String?): RememberedAccount? {
      val fields = json?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return null
      val tag = fields.opt("tag") as? String
      val credentialId = fields.opt("credentialId") as? String
      if (tag.isNullOrEmpty() || credentialId.isNullOrEmpty()) return null
      return RememberedAccount(tag, credentialId)
    }

    fun read(context: Context): RememberedAccount? = parse(prefs(context).getString(KEY, null))

    /** Remembers `account`, or forgets the one remembered when it is null. */
    fun write(context: Context, account: RememberedAccount?) {
      val edit = prefs(context).edit()
      if (account == null) edit.remove(KEY) else edit.putString(KEY, account.json())
      edit.apply()
    }

    private fun prefs(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
  }
}
