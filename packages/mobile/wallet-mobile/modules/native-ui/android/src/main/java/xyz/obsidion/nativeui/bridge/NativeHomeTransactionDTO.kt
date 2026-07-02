package xyz.obsidion.nativeui.bridge

import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import xyz.obsidion.nativeui.components.HomeTransaction
import xyz.obsidion.nativeui.components.HomeTransactionAvatar
import xyz.obsidion.nativeui.components.HomeTransactionKind
import xyz.obsidion.nativeui.models.colorFromHex
import java.util.Date

/**
 * Kotlin port of ios/Bridge/Shared/NativeHomeTransactionDTO.swift — the wire
 * decoder for the `transactions` JSON-string prop shared by the Home and
 * Activity bridges. org.json replaces Swift's `JSONDecoder`; field names and
 * fallback defaults mirror the DTO exactly.
 */
object NativeHomeTransactionMapper {

    fun decode(json: String?): List<HomeTransaction> {
        if (json.isNullOrEmpty()) return emptyList()
        return try {
            val array = JSONArray(json)
            (0 until array.length()).map { toHomeTransaction(array.getJSONObject(it)) }
        } catch (e: Exception) {
            Log.w("NativeUI", "Failed to decode transactions: $e")
            emptyList()
        }
    }

    private fun toHomeTransaction(obj: JSONObject): HomeTransaction = HomeTransaction(
        id = obj.getString("id"),
        counterparty = obj.getString("counterparty"),
        counterpartyBadge = obj.optStringOrNull("counterpartyBadge"),
        timestamp = Date(obj.getDouble("timestampMs").toLong()),
        amount = obj.getString("amountFormatted"),
        kind = HomeTransactionKind.fromRaw(obj.getString("kind")) ?: HomeTransactionKind.Received,
        avatar = avatar(obj.optJSONObject("avatar")),
        pending = obj.optBoolean("pending", false),
        phaseLabel = obj.optStringOrNull("phaseLabel"),
        legKind = obj.optStringOrNull("legKind") ?: "send",
        canShowCancel = obj.optBoolean("canShowCancel", false),
    )

    private fun avatar(dto: JSONObject?): HomeTransactionAvatar {
        if (dto == null) return HomeTransactionAvatar.BrandGradient
        return when (dto.optString("type")) {
            "brandGradientIcon" ->
                HomeTransactionAvatar.BrandGradientIcon(dto.optStringOrNull("name") ?: "arrow.up")
            "linkGlyph" -> HomeTransactionAvatar.LinkGlyph
            "walletGlyph" -> HomeTransactionAvatar.WalletGlyph
            "image" -> HomeTransactionAvatar.Image(dto.optStringOrNull("name") ?: "")
            "contact" -> {
                // Need both `name` (for the initial) and `colorHex` (gradient).
                // Falls back to brandGradient if either is missing so a malformed
                // payload doesn't render a broken avatar.
                val name = dto.optStringOrNull("name")
                val hexArray = dto.optJSONArray("colorHex")
                if (name == null || hexArray == null || hexArray.length() == 0) {
                    HomeTransactionAvatar.BrandGradient
                } else {
                    val colors = (0 until hexArray.length()).map { colorFromHex(hexArray.getString(it)) }
                    HomeTransactionAvatar.Contact(name = name, colors = colors)
                }
            }
            else -> HomeTransactionAvatar.BrandGradient
        }
    }
}

/** Null-safe optString — org.json's optString collapses null to "" / "null". */
internal fun JSONObject.optStringOrNull(key: String): String? =
    if (has(key) && !isNull(key)) getString(key) else null
