package xyz.obsidion.nativeui.screens.settings.securityprivacy

import org.json.JSONArray

/**
 * Kotlin port of ios/Screens/Settings/SecurityPrivacy/SecurityItemRow.swift.
 *
 * Parsed security item — JSON DTO from the TS layer. The data model, not a
 * view. Rendering happens at the `SecurityPrivacyContentView` call site via
 * `SettingsRow`.
 */
data class SecurityItemData(
    val key: String,
    val needsAttention: Boolean,
    val toggleable: Boolean,
    val toggleValue: Boolean,
) {
    val id: String get() = key

    /** SF Symbol for the item's icon circle. */
    val iconName: String
        get() = when (key) {
            "passkey" -> "person.fill"
            "email" -> "envelope.fill"
            "biometrics" -> "touchid"
            "secret-key" -> "icloud.and.arrow.up.fill"
            "signing-key" -> "key.fill"
            else -> "circle.fill"
        }

    /** Display label for the row. */
    val displayLabel: String
        get() = when (key) {
            "passkey" -> "Passkey"
            "email" -> "Email address"
            "biometrics" -> "Biometrics"
            "secret-key" -> "Secret key"
            "signing-key" -> "Signing Key"
            else -> key
        }

    companion object {
        /** Parses a JSON array of `{key, needsAttention, toggleable?, toggleValue?}`. */
        fun parse(json: String?): List<SecurityItemData> {
            if (json.isNullOrEmpty()) return emptyList()
            return try {
                val arr = JSONArray(json)
                buildList {
                    for (i in 0 until arr.length()) {
                        val dict = arr.optJSONObject(i) ?: continue
                        val key = dict.optString("key", "")
                        if (key.isEmpty()) continue
                        add(
                            SecurityItemData(
                                key = key,
                                needsAttention = dict.optBoolean("needsAttention", false),
                                toggleable = dict.optBoolean("toggleable", false),
                                toggleValue = dict.optBoolean("toggleValue", false),
                            ),
                        )
                    }
                }
            } catch (_: Exception) {
                emptyList()
            }
        }
    }
}
