package money.zk.walletengine

import android.content.Context
import org.json.JSONArray

/**
 * The passkeys this phone has seen on a security key, by id in base64url: one this phone created
 * there, or one that answered a sign-in from there. A payment, and a sign-in that names the passkey, ask a
 * security key for it (internal-docs/mobile/android.md, "Signing in").
 */
internal object SecurityKeyPasskeys {
  private const val KEY = "security-key-passkeys"

  fun holds(context: Context, credential: ByteArray): Boolean = credential.base64url() in all(context)

  fun remember(context: Context, credential: ByteArray) {
    val known = all(context)
    val id = credential.base64url()
    if (id in known) return
    walletPreferences(context).edit().putString(KEY, JSONArray(known + id).toString()).apply()
  }

  /** Every passkey the phone has seen on a key, so the log-in sheet can mark them. */
  fun all(context: Context): List<String> {
    val items = walletPreferences(context).getString(KEY, null)
      ?.let { runCatching { JSONArray(it) }.getOrNull() } ?: return emptyList()
    return (0 until items.length()).mapNotNull { items.optString(it).ifEmpty { null } }
  }
}
