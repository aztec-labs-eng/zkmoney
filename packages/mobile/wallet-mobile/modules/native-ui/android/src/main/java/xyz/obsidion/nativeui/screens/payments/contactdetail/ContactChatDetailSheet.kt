package xyz.obsidion.nativeui.screens.payments.contactdetail

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.ConfirmationSheetDetailRow
import xyz.obsidion.nativeui.components.ConfirmationSheetHeader
import xyz.obsidion.nativeui.components.ConfirmationSheetPartyCard
import xyz.obsidion.nativeui.components.ConfirmationSheetSectionLabel
import xyz.obsidion.nativeui.components.DestructiveActionButton
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.GradientInitialAvatar
import xyz.obsidion.nativeui.components.LiquidGlassPill
import xyz.obsidion.nativeui.components.PrimaryButtonStyle
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.SheetDragHandle
import xyz.obsidion.nativeui.models.ContactChatMessage
import xyz.obsidion.nativeui.models.PaymentContact
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/ContactDetail/ContactChatDetailSheet.swift.
 *
 * Slim purpose-built detail sheet for a contact-chat bubble tap. The request /
 * transfer variants (outgoing request, received transfer, sent transfer,
 * declined request) share one unified layout (frames 7458-4898 / 7458-5954 /
 * 7458-6276·6488 / 7585-7142 / 7579-5675); the legacy From/To party-card
 * layout is kept for onchain deposit/withdrawal transfers and the
 * incoming-request Accept/Decline sheet.
 */

/** Mirror of the Swift `ContactChatDetailSheet.Variant` enum. */
sealed class ChatDetailVariant {
    data class Transfer(val isSent: Boolean) : ChatDetailVariant()

    /** Frame 7458-5954 — a received P2P transfer. */
    data object ReceivedTransfer : ChatDetailVariant()

    /** Frames 7458-6276 / 7458-6488 / 7585-7142 — outgoing sent transfer. */
    data class SentTransfer(val status: SentStatus) : ChatDetailVariant()

    data object OutgoingRequest : ChatDetailVariant()
    data object IncomingRequest : ChatDetailVariant()

    /** Frame 7579-5675 — a declined outgoing request. */
    data object Declined : ChatDetailVariant()
}

/** Lifecycle of an outgoing sent transfer, for the sheet's pill/status/footer. */
enum class SentStatus { Pending, Completed, Canceled, Failed }

/** Map a chat message's transfer status to the sent-detail sheet status. */
fun sentDetailStatus(status: ContactChatMessage.Status): SentStatus = when (status) {
    ContactChatMessage.Status.Pending -> SentStatus.Pending
    ContactChatMessage.Status.Confirmed -> SentStatus.Completed
    ContactChatMessage.Status.Cancelled -> SentStatus.Canceled
    ContactChatMessage.Status.Failed -> SentStatus.Failed
}

@Composable
fun ContactChatDetailSheet(
    variant: ChatDetailVariant,
    amount: String,
    contact: PaymentContact,
    date: String,
    /** Pre-truncated tx identifier; empty hides the Transaction ID row. */
    transactionId: String = "",
    /** Count for the "See all N transactions" footer. */
    transactionCount: Int = 0,
    /** Pending-status trailing text for a sent transfer. Empty → "Pending". */
    statusRemaining: String = "",
    currentUserName: String = "You",
    currentUserHandle: String = "",
    currentUserAvatarColors: List<Color> = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
    onClose: () -> Unit = {},
    onCancelRequest: () -> Unit = {},
    onCancelPayment: () -> Unit = {},
    onAccept: () -> Unit = {},
    onDecline: () -> Unit = {},
    /** Tap on the hero (avatar + name + handle) — parent presents the profile sheet. */
    onShowProfile: () -> Unit = {},
    /** "See all N transactions" footer tap (received / declined). */
    onSeeAll: () -> Unit = {},
) {
    when (variant) {
        is ChatDetailVariant.OutgoingRequest,
        is ChatDetailVariant.ReceivedTransfer,
        is ChatDetailVariant.SentTransfer,
        is ChatDetailVariant.Declined,
        -> UnifiedDetailBody(
            variant, amount, contact, date, transactionId, transactionCount,
            statusRemaining, onClose, onCancelRequest, onCancelPayment,
            onShowProfile, onSeeAll,
        )
        else -> LegacyBody(
            variant, amount, contact, date, currentUserName, currentUserHandle,
            currentUserAvatarColors, onClose, onCancelRequest, onAccept, onDecline,
            onShowProfile,
        )
    }
}

/**
 * The amount is struck through for terminal-negative states: a declined
 * request and a canceled/failed sent transfer.
 */
private fun isAmountStruckThrough(variant: ChatDetailVariant): Boolean = when (variant) {
    is ChatDetailVariant.Declined -> true
    is ChatDetailVariant.SentTransfer ->
        variant.status == SentStatus.Canceled || variant.status == SentStatus.Failed
    else -> false
}

// MARK: - Unified request / transfer detail

@Composable
private fun UnifiedDetailBody(
    variant: ChatDetailVariant,
    amount: String,
    contact: PaymentContact,
    date: String,
    transactionId: String,
    transactionCount: Int,
    statusRemaining: String,
    onClose: () -> Unit,
    onCancelRequest: () -> Unit,
    onCancelPayment: () -> Unit,
    onShowProfile: () -> Unit,
    onSeeAll: () -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp)
            .padding(bottom = 24.dp),
    ) {
        Box(modifier = Modifier.padding(top = 16.dp)) { SheetDragHandle(opacity = 0.3f) }

        // Back affordance, top-left (the pill carries the label).
        Row(modifier = Modifier.fillMaxWidth()) {
            GlassCircleButton(onClick = onClose) {
                IconShape(
                    path = IconShapes::backArrowShapePath,
                    tint = Color.White,
                    modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
                )
            }
            Spacer(modifier = Modifier.weight(1f))
        }

        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            DetailPill(variant)
            BasicText(
                text = amount,
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 50.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White,
                    textDecoration = if (isAmountStruckThrough(variant)) TextDecoration.LineThrough
                    else TextDecoration.None,
                ),
                maxLines = 1,
            )
        }

        RecipientCard(variant, contact, onShowProfile)

        Column(
            verticalArrangement = Arrangement.spacedBy(20.dp),
            modifier = Modifier
                .fillMaxWidth()
                .detailCardBackground()
                .padding(24.dp),
        ) {
            RequestDetailRow("Date", date)
            RequestDetailRow("Fees", "Free")
            if (transactionId.isNotEmpty()) {
                TransactionIdRow(transactionId)
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(1.dp)
                    .background(Color.White.copy(alpha = 0.1f)),
            )
            StatusRow(variant, statusRemaining)
        }

        // Footer varies by variant: a destructive "Cancel" capsule for an
        // outgoing request or a pending sent transfer; "See all N transactions"
        // for completed transfers; nothing for a canceled/failed sent transfer.
        when {
            variant is ChatDetailVariant.OutgoingRequest ->
                DestructiveCapsuleButton("Cancel request", onCancelRequest)
            variant is ChatDetailVariant.SentTransfer && variant.status == SentStatus.Pending ->
                DestructiveCapsuleButton("Cancel payment", onCancelPayment)
            variant is ChatDetailVariant.SentTransfer &&
                (variant.status == SentStatus.Canceled || variant.status == SentStatus.Failed) -> Unit
            else -> SeeAllButton(transactionCount, onSeeAll)
        }
    }
}

/**
 * Centered pill: "Requested" (outgoing/declined) or "Received" / "Sent".
 * Declined tints the pill + arrow pink; received mirrors the arrow.
 */
@Composable
private fun DetailPill(variant: ChatDetailVariant) {
    when (variant) {
        is ChatDetailVariant.ReceivedTransfer -> DetailArrowPill("Received", Color.White, mirrored = true)
        is ChatDetailVariant.Declined -> DetailArrowPill("Requested", AppTheme.accentPink)
        is ChatDetailVariant.SentTransfer -> {
            // "Sent ↗" — white normally; pink on a canceled/failed send.
            if (variant.status == SentStatus.Canceled || variant.status == SentStatus.Failed) {
                DetailArrowPill("Sent", AppTheme.accentPink)
            } else {
                DetailArrowPill("Sent", Color.White)
            }
        }
        else -> DetailArrowPill("Requested", Color.White)
    }
}

@Composable
private fun DetailArrowPill(label: String, color: Color, mirrored: Boolean = false) {
    LiquidGlassPill(
        label = label,
        icon = "",
        customIcon = {
            IconShape(
                path = IconShapes::shareForwardFillIconShapePath,
                tint = color,
                modifier = Modifier
                    .size(12.dp)
                    .scale(scaleX = if (mirrored) -1f else 1f, scaleY = 1f),
            )
        },
        foreground = color,
        fallbackFill = if (color == Color.White) Color.White.copy(alpha = 0.03f)
        else color.copy(alpha = 0.03f),
    )
}

/** "Send to" / "Request from" | @cyphergirl.zk.money — purple→cyan border. */
@Composable
private fun RecipientCard(
    variant: ChatDetailVariant,
    contact: PaymentContact,
    onShowProfile: () -> Unit,
) {
    val label = if (variant is ChatDetailVariant.SentTransfer) "Send to" else "Request from"
    val shape = RoundedCornerShape(16.dp)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(Color.White.copy(alpha = 0.05f))
            .border(1.dp, AppTheme.purpleCyanGradient, shape)
            .scaleClickable(onClick = onShowProfile)
            .padding(horizontal = 24.dp, vertical = 20.dp),
    ) {
        BasicText(
            text = label,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 14.sp,
                fontWeight = FontWeight.Bold,
                color = AppTheme.primaryText,
            ),
        )
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = contact.displayHandle,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = AppTheme.primaryText,
            ),
            maxLines = 1,
            // SwiftUI truncates in the middle; Compose only supports tail ellipsis.
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun TransactionIdRow(transactionId: String) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        DetailRowLabel("Transaction ID")
        Spacer(modifier = Modifier.weight(1f))
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            DetailRowValue(transactionId)
            IconShape(
                path = IconShapes::shareBoxLineIconShapePath,
                tint = AppTheme.secondaryText,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}

@Composable
private fun StatusRow(variant: ChatDetailVariant, statusRemaining: String) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        DetailRowLabel("Status")
        Spacer(modifier = Modifier.weight(1f))
        when (variant) {
            is ChatDetailVariant.Declined -> StatusXmark("Declined")
            is ChatDetailVariant.ReceivedTransfer -> StatusDot("Completed", AppTheme.accentGreen)
            is ChatDetailVariant.SentTransfer -> when (variant.status) {
                SentStatus.Pending -> Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // Figma 7458-6276: amber spinner + an in-flight label.
                    RotatingSpinnerIcon(size = 8.dp, color = AppTheme.accentGold)
                    StatusText(statusRemaining.ifEmpty { "Pending" }, AppTheme.accentGold)
                }
                SentStatus.Completed -> StatusDot("Completed", AppTheme.accentGreen)
                SentStatus.Canceled -> StatusXmark("Canceled")
                SentStatus.Failed -> StatusXmark("Failed")
            }
            else -> StatusDot("Pending", AppTheme.accentGold)
        }
    }
}

@Composable
private fun StatusDot(label: String, color: Color) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(8.dp)
                .clip(CircleShape)
                .background(color),
        )
        StatusText(label, color)
    }
}

@Composable
private fun StatusXmark(label: String) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        SFSymbol(
            name = "xmark",
            tint = AppTheme.accentPink,
            fontSize = 10.sp,
            fontWeight = FontWeight.Bold,
        )
        StatusText(label, AppTheme.accentPink)
    }
}

@Composable
private fun StatusText(text: String, color: Color) {
    BasicText(
        text = text,
        style = TextStyle(
            fontFamily = AppFonts.sen,
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
            color = color,
        ),
    )
}

@Composable
private fun DetailRowLabel(text: String) {
    BasicText(
        text = text,
        style = TextStyle(
            fontFamily = AppFonts.sen,
            fontSize = 14.sp,
            fontWeight = FontWeight.Normal,
            color = AppTheme.secondaryText,
        ),
    )
}

@Composable
private fun DetailRowValue(text: String) {
    BasicText(
        text = text,
        style = TextStyle(
            fontFamily = AppFonts.sen,
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
            color = AppTheme.primaryText,
        ),
    )
}

@Composable
private fun RequestDetailRow(label: String, value: String) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        DetailRowLabel(label)
        Spacer(modifier = Modifier.weight(1f))
        DetailRowValue(value)
    }
}

/**
 * Centered destructive capsule button. Per frame 7458-4898's `button`
 * instance (node 7458:5480): a fully-rounded capsule with an accent-pink 5%
 * fill and a white 10% hairline border — no trailing trash icon, unlike the
 * shared `DestructiveActionButton`.
 */
@Composable
private fun DestructiveCapsuleButton(label: String, action: () -> Unit) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .scaleClickable(onClick = action)
            .clip(CircleShape)
            .background(AppTheme.accentPink.copy(alpha = 0.05f))
            .border(1.dp, Color.White.copy(alpha = 0.1f), CircleShape)
            .padding(vertical = 16.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            text = label,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 18.sp,
                fontWeight = FontWeight.SemiBold,
                color = AppTheme.accentPink,
            ),
        )
    }
}

@Composable
private fun SeeAllButton(transactionCount: Int, onSeeAll: () -> Unit) {
    val label = if (transactionCount > 0) "See all $transactionCount transactions"
    else "See all transactions"

    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .detailCardBackground()
            .scaleClickable(onClick = onSeeAll)
            .padding(horizontal = 24.dp, vertical = 16.dp),
    ) {
        BasicText(
            text = label,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = AppTheme.primaryText,
            ),
        )
        Spacer(modifier = Modifier.weight(1f))
        IconShape(
            path = IconShapes::arrowRightShapePath,
            tint = AppTheme.primaryText,
            modifier = Modifier.size(20.dp),
        )
    }
}

/** White-5% fill + white-10% hairline, 16dp corners. */
private fun Modifier.detailCardBackground(): Modifier {
    val shape = RoundedCornerShape(16.dp)
    return this
        .clip(shape)
        .background(Color.White.copy(alpha = 0.05f))
        .border(1.dp, Color.White.copy(alpha = 0.1f), shape)
}

// MARK: - Legacy body (onchain transfer / incoming request)

@Composable
private fun LegacyBody(
    variant: ChatDetailVariant,
    amount: String,
    contact: PaymentContact,
    date: String,
    currentUserName: String,
    currentUserHandle: String,
    currentUserAvatarColors: List<Color>,
    onClose: () -> Unit,
    onCancelRequest: () -> Unit,
    onAccept: () -> Unit,
    onDecline: () -> Unit,
    onShowProfile: () -> Unit,
) {
    val title = when (variant) {
        is ChatDetailVariant.Transfer -> if (variant.isSent) "Sent" else "Received"
        is ChatDetailVariant.OutgoingRequest -> "Your request"
        is ChatDetailVariant.IncomingRequest -> "Incoming request"
        else -> ""
    }
    val heroCaption = when (variant) {
        is ChatDetailVariant.Transfer -> if (variant.isSent) "Sent to" else "Received from"
        is ChatDetailVariant.OutgoingRequest -> "You requested from"
        is ChatDetailVariant.IncomingRequest -> "Requested by"
        else -> ""
    }

    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp),
    ) {
        // Custom drag handle with the 16dp top padding shared by every sheet.
        Box(modifier = Modifier.padding(top = 16.dp)) { SheetDragHandle(opacity = 0.3f) }

        ConfirmationSheetHeader(title = title, onClose = onClose)

        // Hero: tappable avatar + name + handle, then the amount below.
        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.padding(top = 8.dp),
        ) {
            Column(
                verticalArrangement = Arrangement.spacedBy(8.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.scaleClickable(onClick = onShowProfile),
            ) {
                GradientInitialAvatar(
                    name = contact.name,
                    colors = contact.avatarColors,
                    size = 80.dp,
                )
                Column(
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    BasicText(
                        text = heroCaption,
                        style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
                    )
                    BasicText(
                        text = contact.name,
                        style = AppTypography.appCardTitle.copy(color = Color.White),
                        maxLines = 1,
                    )
                    BasicText(
                        text = contact.displayHandle,
                        style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            BasicText(
                text = amount,
                style = TextStyle(
                    fontFamily = AppFonts.inter,
                    fontSize = 44.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White,
                ),
                maxLines = 1,
            )
        }

        // From / To party cards.
        val currentUserParty = LegacyParty(
            name = currentUserName,
            handle = currentUserHandle,
            colors = currentUserAvatarColors,
            ringed = true,
            trailing = signedAmount(variant, amount, forCurrentUser = true),
        )
        val contactParty = LegacyParty(
            name = contact.name,
            handle = contact.tag,
            colors = contact.avatarColors,
            ringed = false,
            trailing = signedAmount(variant, amount, forCurrentUser = false),
        )
        val fromParty = when (variant) {
            is ChatDetailVariant.Transfer -> if (variant.isSent) currentUserParty else contactParty
            is ChatDetailVariant.OutgoingRequest -> contactParty // contact would pay
            is ChatDetailVariant.IncomingRequest -> currentUserParty // current user would pay
            else -> contactParty
        }
        val toParty = when (variant) {
            is ChatDetailVariant.Transfer -> if (variant.isSent) contactParty else currentUserParty
            is ChatDetailVariant.OutgoingRequest -> currentUserParty // requester receives
            is ChatDetailVariant.IncomingRequest -> contactParty // contact receives
            else -> currentUserParty
        }

        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            ConfirmationSheetSectionLabel("From")
            PartyCard(fromParty)

            ConfirmationSheetSectionLabel("To")
            PartyCard(toParty)
        }

        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            ConfirmationSheetDetailRow(label = "Date", value = date)
        }

        // Bottom action.
        Box(modifier = Modifier.padding(bottom = 24.dp)) {
            when (variant) {
                is ChatDetailVariant.OutgoingRequest ->
                    DestructiveActionButton(title = "Cancel request", action = onCancelRequest)
                is ChatDetailVariant.IncomingRequest -> Row(
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Box(modifier = Modifier.weight(1f)) {
                        PrimaryGradientButton(
                            title = "Decline",
                            style = PrimaryButtonStyle.Dark,
                            onClick = onDecline,
                        )
                    }
                    Box(modifier = Modifier.weight(1f)) {
                        PrimaryGradientButton(title = "Accept", onClick = onAccept)
                    }
                }
                else -> Unit
            }
        }
    }
}

private class LegacyParty(
    val name: String,
    val handle: String,
    val colors: List<Color>,
    val ringed: Boolean,
    val trailing: String,
)

@Composable
private fun PartyCard(party: LegacyParty) {
    ConfirmationSheetPartyCard(
        name = party.name,
        handle = party.handle,
        trailingText = party.trailing,
    ) {
        GradientInitialAvatar(
            name = party.name,
            colors = party.colors,
            size = 44.dp,
            ringed = party.ringed,
        )
    }
}

private fun signedAmount(
    variant: ChatDetailVariant,
    amount: String,
    forCurrentUser: Boolean,
): String {
    val absAmount = amount.replace("-", "").replace("+", "")
    val sign = when (variant) {
        is ChatDetailVariant.Transfer ->
            if ((variant.isSent && forCurrentUser) || (!variant.isSent && !forCurrentUser)) "-" else "+"
        is ChatDetailVariant.OutgoingRequest -> if (forCurrentUser) "+" else "-"
        is ChatDetailVariant.IncomingRequest -> if (forCurrentUser) "-" else "+"
        is ChatDetailVariant.ReceivedTransfer -> if (forCurrentUser) "+" else "-"
        is ChatDetailVariant.SentTransfer -> if (forCurrentUser) "-" else "+"
        is ChatDetailVariant.Declined -> if (forCurrentUser) "+" else "-"
    }
    return "$sign$absAmount"
}
