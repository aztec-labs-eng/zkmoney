package money.zk.walletengine

import org.json.JSONException
import org.json.JSONObject

/**
 * Which of the engine's requests may ask for a passkey's signature, which the engine gives when it
 * starts (`signedRequests` in its protocol, docs/mobile/README.md, "Signing a payment").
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
    /** The engine's, which `configure` sets when it starts. No request signs before. */
    @Volatile var bundled: SigningPolicy? = null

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
  }
}
