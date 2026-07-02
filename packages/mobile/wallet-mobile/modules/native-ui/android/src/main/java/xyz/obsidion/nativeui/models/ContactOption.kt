package xyz.obsidion.nativeui.models

import org.json.JSONObject

/**
 * Saved contact representation shared by the New Payment screen, the Contacts
 * screen, and any other surface that lists or selects a single saved contact.
 * Mirrors ios/Models/ContactOption.swift; decoded from JSON strings sent by React.
 */
data class ContactOption(
    val id: String,
    val name: String,
    val tag: String,
    val address: String? = null,
    val addressKind: String? = null,
) {
    companion object {
        /** Decodes the same wire shape the Swift `Decodable` conformance reads. */
        fun fromJson(obj: JSONObject): ContactOption = ContactOption(
            id = obj.getString("id"),
            name = obj.getString("name"),
            tag = obj.getString("tag"),
            address = obj.optStringOrNull("address"),
            addressKind = obj.optStringOrNull("addressKind"),
        )
    }
}

/** `optString` that maps JSON null / missing keys to a real Kotlin null. */
internal fun JSONObject.optStringOrNull(key: String): String? =
    if (has(key) && !isNull(key)) getString(key) else null
