package xyz.obsidion.nativeui.models

import androidx.compose.ui.graphics.Color
import org.json.JSONArray
import org.json.JSONObject

/**
 * Identity payload for a contact across the contact-detail flow. Includes the
 * gradient colours used by the avatar — the TS layer derives them from the
 * contact's tag so two devices showing the same contact match colours.
 * Mirrors ios/Models/PaymentContact.swift.
 */
data class PaymentContact(
    val id: String,
    val name: String,
    val tag: String,
    val address: String?,
    val addressKind: String,
    val provenance: String?,
    val avatarColors: List<Color>,
) {
    val isL1Address: Boolean
        get() = addressKind == "ethereum-l1"

    val displayHandle: String
        get() = if (isL1Address) (address ?: tag) else tag

    /**
     * True when this is an L1 wallet the user has labelled (a saved name that
     * isn't the generic "External Wallet" placeholder). Such wallets show their
     * label as the identity; unknown wallets fall back to the raw address.
     */
    val hasUserLabel: Boolean
        get() = isL1Address && isUserWalletLabel(name)

    /**
     * Bold line for the stacked header / "Request from" card. For L2 contacts
     * it's the `@handle` portion ("@cyphergirl" from "@cyphergirl.zk.money");
     * for a labelled L1 wallet it's the saved label; for an unknown L1 wallet
     * it falls back to the raw address.
     */
    val handleName: String
        get() {
            if (hasUserLabel) return name
            return splitContactHandle(displayHandle).first
        }

    /**
     * Muted subtitle for the stacked header — the domain suffix (".zk.money").
     * Empty for L1 wallets (a label or address has no dotted domain suffix).
     */
    val handleSuffix: String
        get() {
            if (isL1Address) return ""
            return splitContactHandle(displayHandle).second
        }
}

/**
 * JSON shape used to bridge contact identity from TS into Kotlin. Hex strings
 * keep the wire format simple — this side rehydrates them via [colorFromHex].
 */
data class ContactPayloadDTO(
    val id: String,
    val name: String,
    val tag: String,
    val address: String?,
    val addressKind: String?,
    val provenance: String?,
    val avatarColorHex: List<String>,
) {
    val resolved: PaymentContact
        get() = PaymentContact(
            id = id,
            name = name,
            tag = tag,
            address = address,
            addressKind = addressKind ?: "aztec-l2",
            provenance = provenance,
            avatarColors = avatarColorHex.map { colorFromHex(it) },
        )

    companion object {
        fun fromJson(obj: JSONObject): ContactPayloadDTO = ContactPayloadDTO(
            id = obj.getString("id"),
            name = obj.getString("name"),
            tag = obj.getString("tag"),
            address = obj.optStringOrNull("address"),
            addressKind = obj.optStringOrNull("addressKind"),
            provenance = obj.optStringOrNull("provenance"),
            avatarColorHex = obj.optJSONArray("avatarColorHex").toStringList(),
        )
    }
}

internal fun JSONArray?.toStringList(): List<String> {
    if (this == null) return emptyList()
    return (0 until length()).map { getString(it) }
}

/** "#RRGGBB" / "RRGGBB" / "#AARRGGBB" → Compose [Color]; the Kotlin mirror of the Swift `Color(hex:)` initializer. */
fun colorFromHex(hex: String): Color {
    val s = hex.removePrefix("#")
    val value = s.toLong(16)
    return when (s.length) {
        6 -> Color(0xFF000000L or value)
        8 -> Color(value)
        else -> Color.White
    }
}

// MARK: - Contact-identity helpers (receive/request flow)
//
// The revised Figma (7406-7619, 7446-*, 7453-6629, 7458-*) renders a contact's
// identity the same way everywhere: the bold line is the `@handle` and the
// muted line is the `.zk.money` domain suffix. The TS bridge delivers `tag` to
// native in full `@<tag>.zk.money` form (see `paymentsChat.ts` /
// `txDetailContact.ts`), so we split it the way `HomeTopBar` splits the user's
// own handle.

/**
 * Splits a full handle ("@cyphergirl.zk.money") into the bold `@handle`
 * ("@cyphergirl") and the muted domain suffix (".zk.money"). Splits at the
 * first dot, matching `HomeTopBar`'s `tagName` / `tagSuffix`.
 */
fun splitContactHandle(full: String): Pair<String, String> {
    val dot = full.indexOf('.')
    if (dot < 0) return full to ""
    return full.substring(0, dot) to full.substring(dot)
}

/**
 * Placeholder name written for an L1 wallet with no user label / known wallet
 * name. The native mirror of front-core's `L1_PLACEHOLDER_NAME` / the TS
 * `isRealWalletLabel` placeholder — keep these in sync across the three layers.
 */
const val L1_PLACEHOLDER_NAME = "External Wallet"

/**
 * Whether an L1 wallet name is a real user label (non-empty after trimming, and
 * not the "External Wallet" placeholder). The single label-vs-address rule for
 * the native surfaces — used by `PaymentContact.hasUserLabel` (chat title +
 * tx-detail hero) and `ContactRowView.hasL1Label` (contacts list) so they can't
 * drift. Mirrors front-core `isUserLabel` / mobile-TS `isRealWalletLabel`.
 */
fun isUserWalletLabel(name: String): Boolean {
    val trimmed = name.trim()
    return trimmed.isNotEmpty() && trimmed != L1_PLACEHOLDER_NAME
}

/** "@cyphergirl.zk.money" / "@cyphergirl" / "cyphergirl" → display "@cyphergirl". */
val String.asAtHandle: String
    get() {
        var s = this
        if (s.startsWith("@")) s = s.drop(1)
        val dot = s.indexOf('.')
        if (dot >= 0) s = s.substring(0, dot)
        return "@$s"
    }

/**
 * "@cyphergirl.zk.money" / "@cyphergirl" / "cyphergirl" → bare lowercased
 * key "cyphergirl". Matches the key fed to `avatarColorsForTag` on the TS
 * side so avatars are colour-stable across surfaces.
 */
val String.contactColorKey: String
    get() {
        var s = this
        if (s.startsWith("@")) s = s.drop(1)
        val dot = s.indexOf('.')
        if (dot >= 0) s = s.substring(0, dot)
        return s.lowercase()
    }

/**
 * Deterministic two-colour avatar gradient derived from a contact tag — a
 * native mirror of `src/utils/avatarColors.ts`. Same tag → same gradient on any
 * device and on any surface (contacts list, recents, chat header), so a
 * contact has one stable visual identity. Used to colour `ContactOption` rows
 * (which, unlike `PaymentContact`, carry no bridge-supplied colours).
 */
object AvatarPalette {
    val pairs: List<List<Color>> = listOf(
        listOf(colorFromHex("#A000FF"), colorFromHex("#FE708B")), // purple → coral
        listOf(colorFromHex("#A000FF"), colorFromHex("#0099FF")), // purple → cyan
        listOf(colorFromHex("#0099FF"), colorFromHex("#56E79D")), // cyan → mint
        listOf(colorFromHex("#FF7A00"), colorFromHex("#FE708B")), // orange → coral
        listOf(colorFromHex("#EED04E"), colorFromHex("#FF7A00")), // gold → orange
        listOf(colorFromHex("#56E79D"), colorFromHex("#0099FF")), // mint → cyan
        listOf(colorFromHex("#FE708B"), colorFromHex("#A000FF")), // coral → purple
        listOf(colorFromHex("#9907FF"), colorFromHex("#2E6DFE")), // deep purple → deep blue
    )

    /**
     * Mirrors `hashString` + index modulo from `avatarColors.ts`. The 32-bit
     * wrapping Int arithmetic reproduces JS's `h |= 0` so the chosen index
     * matches the TS hash exactly.
     */
    fun colors(forKey: String): List<Color> {
        var h = 0
        for (unit in forKey.lowercase()) {
            // Kotlin Char is a UTF-16 code unit, matching Swift's `.utf16`.
            h = (h shl 5) - h + unit.code
        }
        // abs on a Long so Int.MIN_VALUE can't wrap (Swift does abs(Int(h)) on a 64-bit Int).
        val idx = (Math.abs(h.toLong()) % pairs.size).toInt()
        return pairs[idx]
    }
}
