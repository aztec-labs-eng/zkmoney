package xyz.obsidion.nativeui.screens.payments.contactdetail

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.DoubleCheckIcon
import xyz.obsidion.nativeui.components.GradientInitialAvatar
import xyz.obsidion.nativeui.components.LiquidGlassPill
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.models.ContactChatMessage
import xyz.obsidion.nativeui.models.PaymentContact
import xyz.obsidion.nativeui.models.colorFromHex
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/ContactDetail/ContactChatBubble.swift.
 *
 * One chat bubble in `ContactChatHistoryView`. Layout swings between
 * left-aligned (incoming) and right-aligned (outgoing) and the role styles
 * each render with their own pill, background, and footer. The iOS
 * `UnevenRoundedRectangle` maps directly to per-corner `RoundedCornerShape`.
 */
@Composable
fun ContactChatBubble(
    message: ContactChatMessage,
    contact: PaymentContact,
    currentUserName: String = "You",
    currentUserAvatarColors: List<Color> = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
    onTap: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    when (val role = message.role) {
        is ContactChatMessage.Role.IncomingReceive ->
            IncomingBubble(message, contact, role.status, onTap, modifier)
        is ContactChatMessage.Role.OutgoingSend ->
            OutgoingSendBubble(message, currentUserName, currentUserAvatarColors, role.status, onTap, modifier)
        is ContactChatMessage.Role.OutgoingRequest ->
            OutgoingRequestBubble(message, currentUserName, currentUserAvatarColors, onTap, modifier)
        is ContactChatMessage.Role.IncomingRequest ->
            IncomingRequestBubble(message, contact, onView = onTap ?: {}, modifier)
        is ContactChatMessage.Role.DeclinedRequest ->
            DeclinedRequestBubble(message, contact, onTap, modifier)
        is ContactChatMessage.Role.Withdrawal ->
            WithdrawalBubble(message, currentUserName, currentUserAvatarColors, role.status, onTap, modifier)
        is ContactChatMessage.Role.Deposit ->
            DepositBubble(message, contact, role.status, onTap, modifier)
    }
}

// MARK: - Bubble shapes

/** Incoming: square bottom-leading corner. */
private val incomingShape: Shape =
    RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp, bottomStart = 0.dp, bottomEnd = 12.dp)

/** Outgoing: square bottom-trailing corner. */
private val outgoingShape: Shape =
    RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp, bottomStart = 12.dp, bottomEnd = 0.dp)

/**
 * Wraps the visible bubble in a scale-press clickable when [onTap] is
 * provided, leaving the surrounding row (avatar, spacer) outside the hit
 * area — mirroring iOS's `tappableBubble`.
 */
private fun Modifier.tappable(onTap: (() -> Unit)?): Modifier =
    if (onTap != null) this.scaleClickable(onClick = onTap) else this

// MARK: - Incoming receive (left, white)

@Composable
private fun IncomingBubble(
    message: ContactChatMessage,
    contact: PaymentContact,
    status: ContactChatMessage.Status,
    onTap: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.Bottom,
        modifier = modifier.fillMaxWidth(),
    ) {
        ContactAvatar(contact)
        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.Start,
            modifier = Modifier
                .tappable(onTap)
                .clip(incomingShape)
                .background(incomingTransferFill(status))
                .padding(12.dp),
        ) {
            TransferPill(label = "Received", pointsRight = false, color = transferPillColor(status))
            AmountText(message.amount)
            BubbleFooter(message = message, status = status)
        }
        Spacer(modifier = Modifier.weight(1f))
    }
}

// MARK: - Outgoing send (right, gradient)

@Composable
private fun OutgoingSendBubble(
    message: ContactChatMessage,
    currentUserName: String,
    currentUserAvatarColors: List<Color>,
    status: ContactChatMessage.Status,
    onTap: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.Bottom,
        modifier = modifier.fillMaxWidth(),
    ) {
        Spacer(modifier = Modifier.weight(1f))
        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.End,
            modifier = Modifier
                .tappable(onTap)
                .clip(outgoingShape)
                .outgoingTransferFill(status)
                .padding(12.dp),
        ) {
            TransferPill(label = "Sent", pointsRight = true, color = transferPillColor(status))
            AmountText(message.amount)
            // Figma 12: the in-flight sent bubble reads "Sending..." with a
            // light spinner on the bright gradient (not a timestamp).
            BubbleFooter(
                message = message,
                status = status,
                pendingLabel = "Sending...",
                pendingTint = Color.White,
            )
        }
        CurrentUserAvatar(currentUserName, currentUserAvatarColors)
    }
}

// MARK: - Outgoing request (right, purple→cyan gradient — frame 7458-3532)

/**
 * Tappable (opens the request detail sheet). Per the revised Figma the
 * outgoing request bubble matches the Send-bubble treatment — a purple→cyan
 * gradient with a white "Requested" pill — and no longer carries an inline
 * Cancel button (cancel moved to the detail sheet).
 */
@Composable
private fun OutgoingRequestBubble(
    message: ContactChatMessage,
    currentUserName: String,
    currentUserAvatarColors: List<Color>,
    onTap: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.Bottom,
        modifier = modifier.fillMaxWidth(),
    ) {
        Spacer(modifier = Modifier.weight(1f))
        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.End,
            modifier = Modifier
                .tappable(onTap)
                .clip(outgoingShape)
                .background(AppTheme.purpleCyanGradient)
                .padding(12.dp),
        ) {
            TransferPill(label = "Requested", pointsRight = true, color = Color.White)
            AmountText(message.amount)
            TimeLabel(message.timeLabel)
        }
        CurrentUserAvatar(currentUserName, currentUserAvatarColors)
    }
}

// MARK: - Incoming request (left, golden)

@Composable
private fun IncomingRequestBubble(
    message: ContactChatMessage,
    contact: PaymentContact,
    onView: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.Bottom,
        modifier = modifier.fillMaxWidth(),
    ) {
        ContactAvatar(contact)
        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.Start,
            modifier = Modifier
                .clip(incomingShape)
                .background(AppTheme.accentGold.copy(alpha = 0.1f))
                .padding(12.dp),
        ) {
            TransferPill(label = "Is requesting", pointsRight = true, color = AppTheme.accentGold)
            AmountText(message.amount)
            TimeLabel(message.timeLabel)

            BasicText(
                text = "View request",
                style = AppTypography.appBodySemibold.copy(color = Color.White),
                modifier = Modifier
                    .scaleClickable(onClick = onView)
                    .clip(CircleShape)
                    .background(AppTheme.purpleCyanGradient)
                    .padding(horizontal = 32.dp, vertical = 8.dp),
            )
        }
        Spacer(modifier = Modifier.weight(1f))
    }
}

// MARK: - Declined request (left, strikethrough — frame 7579-5613)

/** Tappable (opens the declined request detail sheet, frame 7579-5675). */
@Composable
private fun DeclinedRequestBubble(
    message: ContactChatMessage,
    contact: PaymentContact,
    onTap: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.Bottom,
        modifier = modifier.fillMaxWidth(),
    ) {
        ContactAvatar(contact)
        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.Start,
            modifier = Modifier
                .tappable(onTap)
                .clip(incomingShape)
                .background(AppTheme.primaryText.copy(alpha = 0.1f))
                .padding(12.dp),
        ) {
            LiquidGlassPill(
                label = "Declined",
                icon = "",
                customIcon = {
                    SFSymbol(
                        name = "xmark",
                        tint = AppTheme.accentPink,
                        fontSize = 8.sp,
                        fontWeight = FontWeight.Bold,
                    )
                },
                iconLeading = true,
                foreground = AppTheme.accentPink,
                fallbackFill = colorFromHex("#FDFDFD").copy(alpha = 0.03f),
                labelTracking = (-0.11).sp,
                shadowRadius = 10.9.dp,
            )
            AmountText(message.amount, struckThrough = true)
            TimeLabel(message.timeLabel)
        }
        Spacer(modifier = Modifier.weight(1f))
    }
}

// MARK: - Onchain withdrawal (right, gradient — half opacity when pending)

@Composable
private fun WithdrawalBubble(
    message: ContactChatMessage,
    currentUserName: String,
    currentUserAvatarColors: List<Color>,
    status: ContactChatMessage.Status,
    onTap: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    // Pending withdrawals use the half-opacity Figma gradient (the same
    // purple→cyan but with each stop at 50% alpha) so the bubble reads as
    // "in flight". Other states match the existing outgoing treatment.
    val background: Modifier = if (status == ContactChatMessage.Status.Pending) {
        Modifier.background(
            Brush.horizontalGradient(
                colors = listOf(
                    colorFromHex("#A000FF").copy(alpha = 0.5f),
                    colorFromHex("#0099FF").copy(alpha = 0.5f),
                ),
            ),
        )
    } else {
        Modifier.outgoingTransferFill(status)
    }

    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.Bottom,
        modifier = modifier.fillMaxWidth(),
    ) {
        Spacer(modifier = Modifier.weight(1f))
        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.End,
            modifier = Modifier
                .tappable(onTap)
                .clip(outgoingShape)
                .then(background)
                .padding(12.dp),
        ) {
            OnchainPill(label = "Withdrawal", isWithdrawal = true, color = transferPillColor(status))
            AmountText(message.amount)
            BubbleFooter(message = message, status = status)
        }
        CurrentUserAvatar(currentUserName, currentUserAvatarColors)
    }
}

// MARK: - Onchain deposit (left, white-10%)

@Composable
private fun DepositBubble(
    message: ContactChatMessage,
    contact: PaymentContact,
    status: ContactChatMessage.Status,
    onTap: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.Bottom,
        modifier = modifier.fillMaxWidth(),
    ) {
        ContactAvatar(contact)
        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.Start,
            modifier = Modifier
                .tappable(onTap)
                .clip(incomingShape)
                .background(incomingTransferFill(status))
                .padding(12.dp),
        ) {
            OnchainPill(label = "Deposit", isWithdrawal = false, color = transferPillColor(status))
            AmountText(message.amount)
            BubbleFooter(message = message, status = status)
        }
        Spacer(modifier = Modifier.weight(1f))
    }
}

// MARK: - Pills

/**
 * Onchain pill — same chrome as the P2P transfer pill but with the Streamline
 * `Upload-2-Fill` / `Download-2-Fill` glyph instead of `Share-Forward-Fill`.
 */
@Composable
private fun OnchainPill(label: String, isWithdrawal: Boolean, color: Color) {
    LiquidGlassPill(
        label = label,
        icon = "",
        customIcon = {
            IconShape(
                path = if (isWithdrawal) IconShapes::withdrawTrayIconShapePath
                else IconShapes::depositTrayIconShapePath,
                tint = color,
                modifier = Modifier.size(12.dp),
            )
        },
        foreground = color,
        tint = null,
        tintOpacity = 0f,
        fallbackFill = colorFromHex("#FDFDFD").copy(alpha = 0.03f),
        labelTracking = (-0.11).sp,
        shadowRadius = 10.9.dp,
    )
}

/**
 * Transfer pill — Streamline `Share-Forward-Fill` at 12dp, mirrored
 * horizontally for the left-facing "Received" variant.
 */
@Composable
private fun TransferPill(label: String, pointsRight: Boolean, color: Color) {
    val isGold = color != Color.White
    LiquidGlassPill(
        label = label,
        icon = "",
        customIcon = {
            IconShape(
                path = IconShapes::shareForwardFillIconShapePath,
                tint = color,
                modifier = Modifier
                    .size(12.dp)
                    .scale(scaleX = if (pointsRight) 1f else -1f, scaleY = 1f),
            )
        },
        foreground = color,
        // Figma pill background is a dim ~3% tint of its accent color — no
        // additional gold tint overlay.
        tint = null,
        tintOpacity = 0f,
        fallbackFill = if (isGold) color.copy(alpha = 0.03f)
        else colorFromHex("#FDFDFD").copy(alpha = 0.03f),
        labelTracking = (-0.11).sp,
        shadowRadius = 10.9.dp,
    )
}

// MARK: - Shared bubble content

@Composable
private fun AmountText(amount: String, struckThrough: Boolean = false) {
    BasicText(
        text = amount,
        style = AppTypography.appTitleMedium.copy(
            color = AppTheme.primaryText,
            textDecoration = if (struckThrough) TextDecoration.LineThrough else TextDecoration.None,
        ),
        maxLines = 1,
    )
}

@Composable
private fun TimeLabel(text: String, tint: Color = AppTheme.secondaryText) {
    BasicText(
        text = text,
        style = AppTypography.appMicro.copy(
            letterSpacing = (-0.121).sp,
            color = tint,
        ),
        modifier = Modifier.padding(horizontal = 4.dp),
    )
}

// MARK: - Footer (time + status)

@Composable
private fun BubbleFooter(
    message: ContactChatMessage,
    status: ContactChatMessage.Status,
    pendingLabel: String? = null,
    pendingTint: Color? = null,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.padding(horizontal = 4.dp),
    ) {
        when (status) {
            ContactChatMessage.Status.Confirmed -> {
                BasicText(
                    text = message.timeLabel,
                    style = AppTypography.appMicro.copy(
                        letterSpacing = (-0.121).sp,
                        color = AppTheme.secondaryText,
                    ),
                )
                DoubleCheckIcon(modifier = Modifier.size(width = 14.dp, height = 10.dp))
            }
            ContactChatMessage.Status.Pending -> {
                // `pendingLabel`/`pendingTint` let the outgoing-send bubble
                // show "Sending..." in white on its gradient (Figma 12); other
                // callers fall back to the timestamp in muted secondaryText.
                BasicText(
                    text = pendingLabel ?: message.timeLabel,
                    style = AppTypography.appMicro.copy(
                        letterSpacing = (-0.121).sp,
                        color = pendingTint ?: AppTheme.secondaryText,
                    ),
                )
                RotatingSpinnerIcon(size = 11.dp, color = pendingTint ?: AppTheme.secondaryText)
            }
            ContactChatMessage.Status.Failed -> {
                BasicText(
                    text = "Failed",
                    style = AppTypography.appMicro.copy(
                        letterSpacing = (-0.121).sp,
                        color = AppTheme.accentPink,
                    ),
                )
                SFSymbol(
                    name = "exclamationmark.triangle.fill",
                    tint = AppTheme.accentPink,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            ContactChatMessage.Status.Cancelled -> {
                BasicText(
                    text = "Cancelled",
                    style = AppTypography.appMicro.copy(
                        letterSpacing = (-0.121).sp,
                        color = AppTheme.secondaryText,
                    ),
                )
                SFSymbol(
                    name = "xmark.circle.fill",
                    tint = AppTheme.secondaryText,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
    }
}

// MARK: - Avatars

@Composable
private fun ContactAvatar(contact: PaymentContact) {
    GradientInitialAvatar(
        name = contact.name,
        colors = contact.avatarColors,
        size = 40.dp,
    )
}

@Composable
private fun CurrentUserAvatar(name: String, colors: List<Color>) {
    GradientInitialAvatar(
        name = name,
        colors = colors,
        size = 40.dp,
        ringed = true,
    )
}

// MARK: - Backgrounds

private fun transferPillColor(status: ContactChatMessage.Status): Color = when (status) {
    ContactChatMessage.Status.Failed -> AppTheme.accentPink
    ContactChatMessage.Status.Cancelled -> AppTheme.secondaryText
    ContactChatMessage.Status.Confirmed, ContactChatMessage.Status.Pending -> Color.White
}

private fun incomingTransferFill(status: ContactChatMessage.Status): Color = when (status) {
    ContactChatMessage.Status.Failed -> AppTheme.accentPink.copy(alpha = 0.12f)
    ContactChatMessage.Status.Cancelled -> AppTheme.primaryText.copy(alpha = 0.06f)
    ContactChatMessage.Status.Confirmed, ContactChatMessage.Status.Pending ->
        AppTheme.primaryText.copy(alpha = 0.1f)
}

private fun Modifier.outgoingTransferFill(status: ContactChatMessage.Status): Modifier =
    when (status) {
        ContactChatMessage.Status.Failed ->
            this.background(AppTheme.accentPink.copy(alpha = 0.12f))
        ContactChatMessage.Status.Cancelled ->
            this.background(AppTheme.primaryText.copy(alpha = 0.06f))
        ContactChatMessage.Status.Confirmed, ContactChatMessage.Status.Pending ->
            this.background(AppTheme.purpleCyanGradient)
    }
