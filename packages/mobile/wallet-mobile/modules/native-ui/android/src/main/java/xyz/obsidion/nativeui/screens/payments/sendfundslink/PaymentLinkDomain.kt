package xyz.obsidion.nativeui.screens.payments.sendfundslink

import android.util.Log
import androidx.compose.ui.text.input.KeyboardType
import java.util.UUID

/**
 * Kotlin port of ios/Screens/Payments/SendFundsLink/PaymentLinkDomain.swift.
 *
 * What identity a protected payment is bound to. Lives at file scope so the
 * binding type can be carried across views (drafts, success props) without
 * dragging a view's namespace along.
 */
enum class PaymentBindingType {
    XHandle,
    Email;

    companion object {
        /**
         * Bridge → enum. Falls back to [Email] on unknown input (matches the
         * pre-redesign implicit behavior in `SendFundsLinkContentView`); never
         * strands the UI.
         */
        fun fromBridgeString(bridgeString: String): PaymentBindingType = when (bridgeString) {
            "x" -> XHandle
            "email" -> Email
            else -> {
                Log.w("PaymentLinkDomain", "Unknown validationType '$bridgeString', defaulting to email")
                Email
            }
        }
    }

    val bridgeString: String
        get() = when (this) {
            XHandle -> "x"
            Email -> "email"
        }

    val label: String
        get() = when (this) {
            XHandle -> "X handle"
            Email -> "Email address"
        }

    val fieldLabel: String
        get() = when (this) {
            XHandle -> "X Username"
            Email -> "Email address"
        }

    val placeholder: String
        get() = when (this) {
            XHandle -> "@username"
            Email -> "you@example.com"
        }

    /** iOS `UIKeyboardType` → Compose [KeyboardType]. */
    val keyboardType: KeyboardType
        get() = when (this) {
            XHandle -> KeyboardType.Text
            Email -> KeyboardType.Email
        }
}

/** Length of time before a payment-link expires. */
enum class PaymentLinkExpiration(val days: Int) {
    SevenDays(7),
    FifteenDays(15),
    ThirtyDays(30),
    SixtyDays(60),

    /**
     * Dev-only short window. [days] is the sentinel `0` carried across the
     * bridge; the RN boundary (`__DEV__`-gated) maps it to a ~5-min
     * `expirySecondsOverride`. Offered only when `showTestExpiryOption` is
     * set, and never produced by [fromDays] (the sentinel never round-trips
     * back into the day path).
     */
    TestShort(0),
    ;

    companion object {
        /** Bridge int → enum. Falls back to [SevenDays] on unknown input. */
        fun fromDays(days: Int): PaymentLinkExpiration =
            entries.firstOrNull { it != TestShort && it.days == days } ?: run {
                Log.w("PaymentLinkDomain", "Unknown expirationDays '$days', defaulting to 7")
                SevenDays
            }
    }

    val label: String
        get() = when (this) {
            TestShort -> "Expire in ~5 min (test)"
            else -> "Expire in $days days"
        }

    /** Short form used in confirmation summary rows. */
    val shortLabel: String
        get() = when (this) {
            TestShort -> "~5 min (test)"
            else -> "in $days days"
        }
}

/** Draft passed from `PaymentLinkAmountView` → `PaymentLinkConfirmSheet`. */
data class PaymentLinkDraft(
    val amount: Double,
    val senderName: String,
    val senderHandle: String,
    val isProtected: Boolean,
    val bindingType: PaymentBindingType,
    val bindingValue: String,
    val expiration: PaymentLinkExpiration,
) {
    val id: UUID = UUID.randomUUID()
}
