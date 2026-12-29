package money.zk.walletengine

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * A passkey of a remembered account, by its id as base64url. `backup` for one the web wallet added,
 * not the passkey the account signed up with. `manager` names the passkey manager it is saved in,
 * and `securityKey` marks one made on a security key, where the page knew them.
 */
internal data class RememberedPasskey(
  val credentialId: String,
  val backup: Boolean = false,
  val manager: String? = null,
  val securityKey: Boolean = false,
) {
  /** As the app reads it: `{ credentialId, backup?, manager?, securityKey? }`. */
  fun json(): JSONObject {
    val fields = JSONObject().put("credentialId", credentialId)
    if (backup) fields.put("backup", true)
    if (manager != null) fields.put("manager", manager)
    if (securityKey) fields.put("securityKey", true)
    return fields
  }

  /** This passkey, with what `known` says of where it lives when it says nothing itself. */
  fun knownFrom(known: List<RememberedPasskey>): RememberedPasskey {
    if (manager != null || securityKey) return this
    val earlier = known.firstOrNull { it.credentialId == credentialId } ?: return this
    return copy(manager = earlier.manager, securityKey = earlier.securityKey)
  }

  companion object {
    /** The passkeys `listed` names, empty for anything but a list of them. */
    fun parse(listed: Any?): List<RememberedPasskey> {
      val items = listed as? JSONArray ?: return emptyList()
      return (0 until items.length()).mapNotNull { index ->
        val fields = items.optJSONObject(index)
        val credentialId = fields?.opt("credentialId") as? String
        val manager = (fields?.opt("manager") as? String)?.takeIf { it.isNotEmpty() }
        if (credentialId.isNullOrEmpty()) null
        else RememberedPasskey(
          credentialId,
          fields.opt("backup") == true,
          manager,
          fields.opt("securityKey") == true,
        )
      }
    }
  }
}

/**
 * An account the phone remembers, so the way in can offer it before any passkey: by its @tag and
 * the id of the passkey that last logged in to it, as base64url. `passkeys` lists every passkey of
 * the account the page named, so the way in can offer the others too. `registering` while its @tag
 * waits for the first deposit that registers it: until then only this phone's data opens it, so the
 * way in offers it alone (internal-docs/mobile/README.md, "Signing in"). `phoneKeySlot` names the
 * slot of the phone key the account lists, as the page last named it, so the way in can open the
 * account with that key.
 */
internal data class RememberedAccount(
  val tag: String,
  val credentialId: String,
  val registering: Boolean = false,
  val passkeys: List<RememberedPasskey> = emptyList(),
  val phoneKeySlot: String? = null,
) {
  /** As the app reads it: `{ tag, credentialId, registering?, passkeys?, phoneKeySlot? }`. */
  fun json(): JSONObject {
    val fields = JSONObject().put("tag", tag).put("credentialId", credentialId)
    if (registering) fields.put("registering", true)
    if (passkeys.isNotEmpty()) {
      fields.put("passkeys", JSONArray().apply { passkeys.forEach { put(it.json()) } })
    }
    if (phoneKeySlot != null) fields.put("phoneKeySlot", phoneKeySlot)
    return fields
  }

  companion object {
    private const val KEY = "remembered-accounts"
    /** Where a build before the list kept its one account, which the list starts from. */
    private const val LEGACY_KEY = "remembered-account"

    /**
     * The accounts the phone remembers once the page answered a sign-in or a sign-up by
     * `credentialId` with `reply`, an `EngineReply`: the account it opened first, as the last
     * used, with the passkeys the reply names, else the ones the phone knew. A passkey the reply
     * names without saying where it lives keeps what the phone knew of it. A sign-up's account
     * registers its @tag later, and its phone key's slot is the one the reply names. A sign-in the
     * page refused leaves `remembered`. An account with no tag leaves none: the phone never offers
     * an account first that isn't the last that signed in.
     */
    fun after(
      reply: String,
      credentialId: String,
      remembered: List<RememberedAccount>,
      signingUp: Boolean = false,
    ): List<RememberedAccount> {
      val fields = runCatching { JSONObject(reply) }.getOrNull() ?: return remembered
      if (fields.opt("ok") != true) return remembered
      val value = fields.optJSONObject("value")
      val tag = value?.opt("tag") as? String
      if (tag.isNullOrEmpty()) return emptyList()
      val before = remembered.firstOrNull { it.tag == tag }
      val known = before?.passkeys.orEmpty()
      val named = RememberedPasskey.parse(value?.opt("passkeys")).map { it.knownFrom(known) }
      val opened = RememberedAccount(
        tag,
        credentialId,
        signingUp || before?.registering == true,
        named.ifEmpty { known },
        phoneKeySlot = value?.opt("phoneKeySlot") as? String,
      )
      return listOf(opened) + remembered.filter { it.tag != tag && it.credentialId != credentialId }
    }

    /** `remembered` without the account whose last used passkey is `credentialId`. */
    fun removing(credentialId: String, remembered: List<RememberedAccount>) =
      remembered.filter { it.credentialId != credentialId }

    /** `remembered` once `tag` has registered, so the way in lists it. */
    fun registered(tag: String, remembered: List<RememberedAccount>) =
      remembered.map { if (it.tag == tag) it.copy(registering = false) else it }

    /**
     * The passkey ids of the accounts in `remembered` that their phone key opens now, as `ready`
     * reads each slot's key, in the order they are remembered. An account whose @tag still
     * registers is left out, as is one with no phone key.
     */
    fun phoneKeySignIns(remembered: List<RememberedAccount>, ready: (PhoneKeySlot) -> Boolean) =
      remembered.filter { account ->
        val slot = account.phoneKeySlot?.let(PhoneKeySlot::of)
        !account.registering && slot != null && ready(slot)
      }.map { it.credentialId }

    /**
     * The account whose passkey is `credentialId`, with the slot of its phone key, or null when the
     * phone remembers none that lists a phone key.
     */
    fun withPhoneKey(
      credentialId: String,
      remembered: List<RememberedAccount>,
    ): Pair<RememberedAccount, PhoneKeySlot>? {
      val account = remembered.firstOrNull { it.credentialId == credentialId } ?: return null
      val slot = account.phoneKeySlot?.let(PhoneKeySlot::of) ?: return null
      return account to slot
    }

    /** The app's JSON for `accounts`, the last used first. */
    fun json(accounts: List<RememberedAccount>): String =
      JSONArray().apply { accounts.forEach { put(it.json()) } }.toString()

    /** Null for anything but a remembered account's JSON. */
    fun parse(fields: JSONObject?): RememberedAccount? {
      val tag = fields?.opt("tag") as? String
      val credentialId = fields?.opt("credentialId") as? String
      if (tag.isNullOrEmpty() || credentialId.isNullOrEmpty()) return null
      return RememberedAccount(
        tag,
        credentialId,
        fields.opt("registering") == true,
        RememberedPasskey.parse(fields.opt("passkeys")),
        phoneKeySlot = fields.opt("phoneKeySlot") as? String,
      )
    }

    /**
     * The accounts in `list`, the JSON the phone keeps, else the one account in `legacy`, which a
     * build before the list kept. That may be a new account whose @tag still registers, so the way
     * in offers it alone until it opens.
     */
    fun parse(list: String?, legacy: String?): List<RememberedAccount> {
      if (list != null) {
        val items = runCatching { JSONArray(list) }.getOrNull() ?: return emptyList()
        return (0 until items.length()).mapNotNull { parse(items.optJSONObject(it)) }
      }
      val one = legacy?.let { runCatching { JSONObject(it) }.getOrNull() }
      return listOfNotNull(parse(one)?.copy(registering = true))
    }

    /** Newest first. */
    fun read(context: Context): List<RememberedAccount> =
      walletPreferences(context).let { parse(it.getString(KEY, null), it.getString(LEGACY_KEY, null)) }

    /** Remembers `accounts` in place of the list, and of the one account a build before it kept. */
    fun write(context: Context, accounts: List<RememberedAccount>) {
      val edit = walletPreferences(context).edit().remove(LEGACY_KEY)
      if (accounts.isEmpty()) edit.remove(KEY) else edit.putString(KEY, json(accounts))
      edit.apply()
    }
  }
}
