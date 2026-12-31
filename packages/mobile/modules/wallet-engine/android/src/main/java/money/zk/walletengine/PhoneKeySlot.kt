package money.zk.walletengine

/**
 * Where one account's phone key sits: each account on the phone has a slot of its own, so a key
 * made for one account never touches another's. The page names an account's slot by a hash of its
 * master key, which stays the same when a key's add moves the account to a new address. The empty
 * slot is the one key a phone made before accounts had slots, whose file carries no slot: the page
 * signs with it for the account that lists it, and makes no key there.
 */
internal class PhoneKeySlot private constructor(val name: String) {
  /** The file in `no_backup/` that keeps the slot's key. */
  val file = if (name.isEmpty()) FILE else "$FILE.$name"

  companion object {
    private const val FILE = "phone-key"
    private val NAMED = Regex("[0-9a-f]{32}")

    /** The slot `name` names: 32 lowercase hex characters, or empty. Null for any other name. */
    fun of(name: String): PhoneKeySlot? =
      if (name.isEmpty() || NAMED.matches(name)) PhoneKeySlot(name) else null

    /** The slots whose files are among `files`, the names in `no_backup/`. */
    fun kept(files: Iterable<String>): List<PhoneKeySlot> = files.mapNotNull { file ->
      when {
        file == FILE -> PhoneKeySlot("")
        file.startsWith("$FILE.") ->
          of(file.removePrefix("$FILE."))?.takeIf { it.name.isNotEmpty() }
        else -> null
      }
    }
  }
}
