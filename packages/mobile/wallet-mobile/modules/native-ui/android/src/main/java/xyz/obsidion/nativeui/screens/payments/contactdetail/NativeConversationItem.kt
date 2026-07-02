package xyz.obsidion.nativeui.screens.payments.contactdetail

import org.json.JSONObject

/**
 * Kotlin port of ios/Screens/ContactPaymentHistory/NativeConversationItem.swift.
 *
 * Tagged-union data model for the Contact Payment History screen.
 * One item can be one of:
 *   - `"tx"` — an Aztec transaction from the user's PXE history
 *   - `"text"` — a plain-text XMTP message exchanged with this contact
 *   - `"payment-metadata"` — a verified `AztecFundTransferContent` XMTP DM
 *
 * Optional fields are populated only for the kind that uses them, so the
 * same flat shape covers all three without a discriminated-union codec.
 */
data class NativeConversationItem(
    val id: String,
    /** "tx" | "text" | "payment-metadata" */
    val kind: String,
    /** "sent" | "received" (from user's perspective) */
    val direction: String,
    /** Milliseconds since epoch. */
    val timestamp: Double,

    // "tx" fields (amount in token units, price for fiat formatting)
    val amount: Double? = null,
    val symbol: String? = null,
    val price: Double? = null,
    val status: String? = null,

    // "text" field
    val body: String? = null,

    // "payment-metadata" fields
    /** Atomic decimal string. */
    val metadataAmount: String? = null,
    val metadataDecimals: Int? = null,
    val metadataTokenSymbol: String? = null,
    val metadataMemo: String? = null,
) {
    companion object {
        /** Decodes the same wire shape the Swift `Codable` conformance reads. */
        fun fromJson(obj: JSONObject): NativeConversationItem = NativeConversationItem(
            id = obj.getString("id"),
            kind = obj.getString("kind"),
            direction = obj.getString("direction"),
            timestamp = obj.getDouble("timestamp"),
            amount = if (obj.has("amount") && !obj.isNull("amount")) obj.getDouble("amount") else null,
            symbol = optString(obj, "symbol"),
            price = if (obj.has("price") && !obj.isNull("price")) obj.getDouble("price") else null,
            status = optString(obj, "status"),
            body = optString(obj, "body"),
            metadataAmount = optString(obj, "metadataAmount"),
            metadataDecimals = if (obj.has("metadataDecimals") && !obj.isNull("metadataDecimals")) {
                obj.getInt("metadataDecimals")
            } else null,
            metadataTokenSymbol = optString(obj, "metadataTokenSymbol"),
            metadataMemo = optString(obj, "metadataMemo"),
        )

        private fun optString(obj: JSONObject, key: String): String? =
            if (obj.has(key) && !obj.isNull(key)) obj.getString(key) else null
    }
}
