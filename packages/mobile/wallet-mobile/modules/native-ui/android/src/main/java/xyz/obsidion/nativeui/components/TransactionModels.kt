package xyz.obsidion.nativeui.components

import androidx.compose.ui.graphics.Color
import java.util.Date

/** Kotlin port of ios/Components/Shared/TransactionModels.swift. */
enum class HomeTransactionKind(val rawValue: String) {
    Received("received"),
    Sent("sent"),
    Deposit("deposit"),
    Withdraw("withdraw"),
    IncomingRequest("incomingRequest"),
    OutgoingLink("outgoingLink"),
    ;

    companion object {
        fun fromRaw(raw: String): HomeTransactionKind? = entries.firstOrNull { it.rawValue == raw }
    }
}

sealed class HomeTransactionAvatar {
    data object BrandGradient : HomeTransactionAvatar()
    data class BrandGradientIcon(val systemName: String) : HomeTransactionAvatar()
    data class Image(val assetName: String) : HomeTransactionAvatar()

    /**
     * `GradientInitialAvatar`-style avatar: gradient circle with the
     * contact's initial centred. Matches the avatar used in the
     * transaction-details / contact-profile heroes so a row and its
     * detail surface use the same visual identity. Populated by the
     * React layer from `ContactStorage` lookups (transfers).
     */
    data class Contact(val name: String, val colors: List<Color>) : HomeTransactionAvatar()

    /**
     * Brand-gradient circle with the Figma chain-link glyph centred —
     * used by paylink rows ("Sent via link" / "Requested via link").
     */
    data object LinkGlyph : HomeTransactionAvatar()

    /**
     * Brand-gradient circle with the Figma wallet glyph centred — used by
     * bridge rows (deposits / withdrawals to a linked external wallet).
     */
    data object WalletGlyph : HomeTransactionAvatar()
}

data class TransactionRowAction(
    val title: String,
    val style: Style,
    val onTap: () -> Unit,
) {
    enum class Style { Neutral, Gradient }
}

data class HomeTransaction(
    val id: String,
    val counterparty: String,
    val counterpartyBadge: String? = null,
    val timestamp: Date,
    val amount: String,
    val kind: HomeTransactionKind,
    val avatar: HomeTransactionAvatar = HomeTransactionAvatar.BrandGradient,
    val pending: Boolean = false,
    val phaseLabel: String? = null,
    val actions: List<TransactionRowAction> = emptyList(),
    /**
     * race-leg classification of this row. `'send'` (default) or `'cancel'`.
     * Drives detail-sheet pairing and lets the activity feed route a tap to
     * the right detail entry.
     */
    val legKind: String = "send",
    /**
     * whether the row should expose the Cancel affordance. Computed
     * React-side from `submittedAt + CANCEL_VISIBLE_THRESHOLD_MS`, the row's
     * terminal status, and the wallet's `IPendingTxStore`.
     */
    val canShowCancel: Boolean = false,
)
