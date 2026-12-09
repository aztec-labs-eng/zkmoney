package money.zk.walletengine

import android.content.Context
import android.util.Log
import org.json.JSONException
import org.json.JSONObject

/**
 * Which of the page's requests may ask for a passkey's signature, read from the `signing.json`
 * that the page's build writes beside the page (`signedRequests` in its protocol,
 * internal-docs/mobile/README.md, "Signing a payment").
 */
internal class SigningPolicy private constructor(private val requests: Map<String, Entry>) {
  /** A request whose every call signs, or a flow's action request whose one action signs. */
  private sealed interface Entry {
    data object Every : Entry
    data class Action(val action: String) : Entry
  }

  /**
   * Whether `method` may ask for a signature with `params`, the request's params as JSON. An
   * action request may only for the action its entry names, so its other actions open no window.
   */
  fun signs(method: String, params: String): Boolean = when (val entry = requests[method]) {
    Entry.Every -> true
    is Entry.Action -> runCatching { JSONObject(params).opt("action") }.getOrNull() == entry.action
    null -> false
  }

  companion object {
    private var read = false
    private var cached: SigningPolicy? = null

    /** The policy `text`, a `signing.json`, holds. Throws when an entry is not `true` or a string. */
    fun parse(text: String): SigningPolicy {
      val fields = JSONObject(text)
      return SigningPolicy(fields.keys().asSequence().associateWith { method ->
        when (val value = fields.get(method)) {
          true -> Entry.Every
          is String -> Entry.Action(value)
          else -> throw JSONException("$method is $value, and an entry is true or the action that signs")
        }
      })
    }

    /**
     * Null when the app was built without the page, or with a page whose file is not this shape.
     * No request may sign then.
     */
    @Synchronized
    fun bundled(context: Context): SigningPolicy? {
      if (read) return cached
      read = true
      cached = try {
        parse(context.assets.open("${EnginePage.FOLDER}/signing.json").bufferedReader().use { it.readText() })
      } catch (e: Exception) {
        if (WalletEngineModule.debuggable(context)) Log.w(TAG, "signing.json: $e")
        null
      }
      return cached
    }
  }
}
