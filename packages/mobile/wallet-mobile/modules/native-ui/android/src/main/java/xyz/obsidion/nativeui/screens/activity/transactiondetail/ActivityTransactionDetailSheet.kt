package xyz.obsidion.nativeui.screens.activity.transactiondetail

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.ActivityTxFlowKind
import xyz.obsidion.nativeui.components.ActivityTxLegKind
import xyz.obsidion.nativeui.components.CancelConfirmSheet
import xyz.obsidion.nativeui.components.FloatingSheet
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.LiquidGlassPill
import xyz.obsidion.nativeui.components.PrimaryButtonStyle
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.components.ScrollableSheetBody
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.SheetSurface
import xyz.obsidion.nativeui.components.StatusPill
import xyz.obsidion.nativeui.components.TxRaceTerminalKind
import xyz.obsidion.nativeui.components.TxRaceTerminalPill
import xyz.obsidion.nativeui.models.colorFromHex
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Activity/TransactionDetail/ActivityTransactionDetailSheet.swift.
 *
 * Transaction-detail sheet opened from the Activity list, unified onto the
 * same detail layout as the contact-chat / withdraw detail sheets (frames
 * 7585-9703 pending / 7585-9891 completed): a top-left back button, a status
 * pill, the signless amount, a gradient-bordered identity card, a hairline
 * Date/Fees/Status card, a Token/Network card (bridge kinds), and a bottom
 * destructive action. Kind- and status-driven.
 */
@Composable
fun ActivityTransactionDetailSheet(
    detail: ActivityTxDetail,
    onClose: () -> Unit = {},
    onCopyLink: () -> Unit = {},
    onShareLink: () -> Unit = {},
    onCancelReclaim: () -> Unit = {},
    onCancelRequest: () -> Unit = {},
    onAccept: () -> Unit = {},
    onDecline: () -> Unit = {},
    /**
     * user confirmed Cancel in the disclosure sheet. Forwarded to the
     * React-side `useActivityRowRemediation.requestCancel`.
     */
    onRequestRowCancel: () -> Unit = {},
    onOpenExplorer: (String) -> Unit = {},
    /**
     * User tapped the identity card. React closes the tx-detail sheet and
     * navigates to the contact's chat in the payments tab. Only fires when
     * `detail.contact != null`.
     */
    onShowContact: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current
    val configuration = LocalConfiguration.current
    val screenHeightPx = with(density) { configuration.screenHeightDp.dp.toPx() }

    val scrimOpacity = remember { Animatable(0f) }
    val sheetOffset = remember { Animatable(screenHeightPx) }
    var dragOffset by remember { mutableFloatStateOf(0f) }
    var isDismissing by remember { mutableStateOf(false) }
    var showCancelSheet by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    fun animateDismiss() {
        if (isDismissing) return
        isDismissing = true
        scope.launch { scrimOpacity.animateTo(0f, tween(durationMillis = 200)) }
        scope.launch {
            sheetOffset.animateTo(
                screenHeightPx,
                androidx.compose.animation.core.spring(dampingRatio = 0.95f, stiffness = 380f),
            )
        }
        scope.launch {
            delay(350)
            onClose()
        }
    }

    LaunchedEffect(Unit) {
        launch { scrimOpacity.animateTo(0.85f, tween(durationMillis = 300)) }
        launch {
            sheetOffset.animateTo(
                0f,
                androidx.compose.animation.core.spring(dampingRatio = 0.92f, stiffness = 300f),
            )
        }
    }

    val hitTestable = scrimOpacity.value > 0f
    val safeAreaBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()

    Box(modifier = modifier.fillMaxSize()) {
        // Scrim dims the activity list behind the floating sheet.
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(colorFromHex("#030303").copy(alpha = scrimOpacity.value))
                .then(
                    if (hitTestable) {
                        Modifier.clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                        ) { animateDismiss() }
                    } else {
                        Modifier
                    },
                ),
        )

        Column(
            verticalArrangement = Arrangement.Bottom,
            modifier = Modifier.fillMaxSize(),
        ) {
            Box(
                modifier = Modifier
                    .padding(horizontal = 12.dp)
                    .padding(bottom = safeAreaBottom + 12.dp)
                    .graphicsLayer {
                        translationY = sheetOffset.value + maxOf(dragOffset, 0f)
                    },
            ) {
                SheetSurface {
                    ScrollableSheetBody(
                        dragOffset = dragOffset,
                        onDragOffsetChange = { dragOffset = it },
                        isDismissing = isDismissing,
                        onDismiss = { animateDismiss() },
                        topAccessory = {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    // Clears SheetSurface's floating drag handle.
                                    .padding(horizontal = 24.dp)
                                    .padding(top = 16.dp),
                            ) {
                                GlassCircleButton(
                                    onClick = { animateDismiss() },
                                    modifier = Modifier.align(Alignment.CenterStart),
                                ) {
                                    IconShape(
                                        path = IconShapes::backArrowShapePath,
                                        tint = Color.White,
                                        modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
                                    )
                                }
                                // Paylink history detail carries a centered title
                                // ("Sent via link", Figma 8233-7531); other kinds keep
                                // the title-less unified header.
                                val title = headerTitle(detail)
                                if (title != null) {
                                    BasicText(
                                        text = title,
                                        style = TextStyle(
                                            fontFamily = AppFonts.sen,
                                            fontSize = 20.sp,
                                            fontWeight = FontWeight.Bold,
                                            color = Color.White,
                                        ),
                                        modifier = Modifier.align(Alignment.Center),
                                    )
                                }
                            }
                        },
                    ) {
                        CardContent(
                            detail = detail,
                            onCopyLink = onCopyLink,
                            onShareLink = onShareLink,
                            onCancelReclaim = onCancelReclaim,
                            onCancelRequest = onCancelRequest,
                            onAccept = onAccept,
                            onDecline = onDecline,
                            onOpenExplorer = onOpenExplorer,
                            onShowContact = onShowContact,
                            onShowCancelSheet = { showCancelSheet = true },
                        )
                    }
                }
            }
        }

        // Cancel disclosure sheet (SwiftUI `.sheet` → FloatingSheet overlay).
        FloatingSheet(
            isPresented = showCancelSheet,
            onDismissRequest = { showCancelSheet = false },
        ) {
            CancelConfirmSheet(
                estimatedFee = detail.remediation?.cancelFeeEstimate ?: "—",
                flowKind = detail.flowKind,
                onConfirm = {
                    showCancelSheet = false
                    onRequestRowCancel()
                },
                onClose = { showCancelSheet = false },
            )
        }
    }
}

// MARK: - Card content

@Composable
private fun CardContent(
    detail: ActivityTxDetail,
    onCopyLink: () -> Unit,
    onShareLink: () -> Unit,
    onCancelReclaim: () -> Unit,
    onCancelRequest: () -> Unit,
    onAccept: () -> Unit,
    onDecline: () -> Unit,
    onOpenExplorer: (String) -> Unit,
    onShowContact: () -> Unit,
    onShowCancelSheet: () -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp)
            .padding(bottom = 24.dp),
    ) {
        // Status pill + signless amount.
        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            DetailPill(detail)

            val struck = isAmountStruckThrough(detail)
            BasicText(
                text = displayAmount(detail),
                style = AppTypography.appHero.copy(
                    color = Color.White,
                    textAlign = TextAlign.Center,
                    textDecoration = if (struck) TextDecoration.LineThrough else TextDecoration.None,
                ),
                // iOS shrinks down to 50% via minimumScaleFactor; Compose has no
                // direct analogue on BasicText, so long amounts ellipsize.
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }

        val identityLabel = identityCardLabel(detail)
        if (identityLabel != null && identityValue(detail).isNotEmpty()) {
            IdentityCard(detail, identityLabel, onShowContact)
        }

        // Paylink share: underlined link + Copy/Share buttons (Figma 8233-7531).
        val paylink = detail.paylink
        if (paylink != null) {
            ActivityTxPaylinkShareSection(
                claimURL = paylink.claimURL,
                claimURLSuffix = paylink.claimURLSuffix,
                onCopy = onCopyLink,
                onShare = onShareLink,
            )
        }

        DetailCard(detail, onOpenExplorer)

        if (isBridgeKind(detail)) {
            TokenNetworkCard()
        }

        if (detail.legs.isNotEmpty()) {
            LegsSection(detail.legs)
        }

        RemediationSection(detail, onShowCancelSheet)

        BottomActionView(
            detail = detail,
            onCancelReclaim = onCancelReclaim,
            onCancelRequest = onCancelRequest,
            onAccept = onAccept,
            onDecline = onDecline,
            onOpenExplorer = onOpenExplorer,
        )
    }
}

// MARK: - Status (unified)

private enum class DetailStatus { Pending, Completed, AwaitingClaim, Failed, Cancelled, Replaced }

/**
 * Prefer the explicit `highLevelStatus` (derived React-side from
 * `detailedStatus` + race terminal); fall back to the `state`-based mapping
 * for legacy rows (deposits, withdrawals, persisted transfers).
 */
private fun effectiveStatus(detail: ActivityTxDetail): DetailStatus {
    val hl = detail.highLevelStatus
    if (hl != null) {
        return when (hl) {
            ActivityTxHighLevelStatus.Pending -> DetailStatus.Pending
            ActivityTxHighLevelStatus.Successful -> DetailStatus.Completed
            ActivityTxHighLevelStatus.Failed -> DetailStatus.Failed
            ActivityTxHighLevelStatus.Cancelled -> DetailStatus.Cancelled
            ActivityTxHighLevelStatus.Replaced -> DetailStatus.Replaced
        }
    }
    return when (detail.state) {
        is ActivityTxState.Pending -> DetailStatus.Pending
        ActivityTxState.Completed -> DetailStatus.Completed
        ActivityTxState.AwaitingClaim -> DetailStatus.AwaitingClaim
        ActivityTxState.Cancelled -> DetailStatus.Cancelled
        ActivityTxState.Replaced -> DetailStatus.Replaced
    }
}

private fun isPendingState(detail: ActivityTxDetail): Boolean =
    detail.state is ActivityTxState.Pending

private fun isBridgeKind(detail: ActivityTxDetail): Boolean =
    detail.kind == ActivityTxKind.Deposit || detail.kind == ActivityTxKind.Withdrawal

private fun headerTitle(detail: ActivityTxDetail): String? =
    if (detail.kind == ActivityTxKind.Paylink) "Sent via link" else null

// MARK: - Amount

/** Signless — direction is carried by the status pill. */
private fun displayAmount(detail: ActivityTxDetail): String =
    detail.amount.replace("-", "").replace("+", "")

private fun isAmountStruckThrough(detail: ActivityTxDetail): Boolean {
    val status = effectiveStatus(detail)
    return status == DetailStatus.Failed || status == DetailStatus.Cancelled
}

// MARK: - Status pill

@Composable
private fun DetailPill(detail: ActivityTxDetail) {
    val status = effectiveStatus(detail)
    val pink = status == DetailStatus.Failed || status == DetailStatus.Cancelled
    when (detail.kind) {
        ActivityTxKind.TransferSent, ActivityTxKind.Withdrawal ->
            ArrowPill(label = "Sent", mirrored = false, pink = pink)

        ActivityTxKind.TransferReceived, ActivityTxKind.Deposit ->
            ArrowPill(label = "Received", mirrored = true, pink = pink)

        // Outgoing "Sent via link" escrow — same "Sent ↗" pill as a transfer
        // (Figma 8233-7531), not the old "Payment link" 🔗 chip.
        ActivityTxKind.Paylink ->
            ArrowPill(label = "Sent", mirrored = false, pink = pink)

        ActivityTxKind.IncomingRequest -> LiquidGlassPill(
            label = "Requested",
            icon = "",
            customIcon = {
                SFSymbol(
                    name = "clock.fill",
                    tint = AppTheme.accentGold,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            },
            foreground = AppTheme.accentGold,
            fallbackFill = AppTheme.accentGold.copy(alpha = 0.03f),
        )
    }
}

/** "Sent ↗" / "Received ↙" — white normally, pink on a cancelled/failed tx. */
@Composable
private fun ArrowPill(label: String, mirrored: Boolean, pink: Boolean) {
    val tint = if (pink) AppTheme.accentPink else Color.White
    LiquidGlassPill(
        label = label,
        icon = "",
        customIcon = {
            IconShape(
                path = IconShapes::shareForwardFillIconShapePath,
                tint = tint,
                modifier = Modifier
                    .size(12.dp)
                    .graphicsLayer { scaleX = if (mirrored) -1f else 1f },
            )
        },
        foreground = tint,
        fallbackFill = if (pink) {
            AppTheme.accentPink.copy(alpha = 0.03f)
        } else {
            Color.White.copy(alpha = 0.03f)
        },
    )
}

// MARK: - Identity card

/**
 * "Send to" / "Receive from" / "Request from" — gradient-bordered card.
 * Omitted for paylinks (the From row + share section carry the identity).
 */
private fun identityCardLabel(detail: ActivityTxDetail): String? = when (detail.kind) {
    ActivityTxKind.TransferSent, ActivityTxKind.Withdrawal -> "Send to"
    ActivityTxKind.TransferReceived, ActivityTxKind.Deposit -> "Receive from"
    ActivityTxKind.IncomingRequest -> "Request from"
    ActivityTxKind.Paylink -> null
}

private fun identityValue(detail: ActivityTxDetail): String {
    // For a labelled L1 wallet show the saved label, not the raw address
    // `displayHandle` returns for L1. L2 contacts keep their `@handle`;
    // with no resolved contact, fall back to the record-derived counterparty.
    val contact = detail.contact
    if (contact != null) {
        return if (contact.hasUserLabel) contact.name else contact.displayHandle
    }
    return detail.counterparty
}

@Composable
private fun IdentityCard(
    detail: ActivityTxDetail,
    label: String,
    onShowContact: () -> Unit,
) {
    val shape = RoundedCornerShape(16.dp)
    var base = Modifier
        .fillMaxWidth()
        .clip(shape)
        .background(Color.White.copy(alpha = 0.05f))
        .border(1.dp, AppTheme.purpleCyanGradient, shape)
    if (detail.contact != null) {
        base = base.scaleClickable(onClick = onShowContact)
    }

    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = base.padding(24.dp),
    ) {
        BasicText(
            text = label,
            style = sen(14, FontWeight.Bold).copy(color = AppTheme.primaryText),
        )
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = identityValue(detail),
            style = sen(14, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
            maxLines = 1,
            // SwiftUI truncates in the middle; Compose only supports tail ellipsis.
            overflow = TextOverflow.Ellipsis,
        )
    }
}

// MARK: - Details card

@Composable
private fun DetailCard(detail: ActivityTxDetail, onOpenExplorer: (String) -> Unit) {
    Column(
        verticalArrangement = Arrangement.spacedBy(20.dp),
        modifier = hairlineCardModifier(),
    ) {
        DetailRows(detail, onOpenExplorer)

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(Color.White.copy(alpha = 0.1f)),
        )

        StatusRow(detail)
    }
}

@Composable
private fun DetailRows(detail: ActivityTxDetail, onOpenExplorer: (String) -> Unit) {
    val paylink = detail.paylink
    val override = detail.infoRowsOverride
    if (paylink != null) {
        // Figma 8233-7531: Date / Amount / Validation. (Note + Expiry duration
        // are omitted — they aren't persisted on the paylink row.)
        DetailRow("Date", detail.createdOn)
        DetailRow("Amount", displayAmount(detail))
        if (paylink.claimableBy.isNotEmpty()) {
            DetailRow("Validation", paylink.claimableBy)
        }
    } else if (override != null) {
        override.forEach { row ->
            DetailRow(row.label, row.value)
        }
    } else {
        DetailRow("Date", detail.createdOn)
        DetailRow("Fees", "Free")
        if (isBridgeKind(detail) && isPendingState(detail)) {
            DetailRow("Estimated time", "~15 minutes")
        }
        if (showsTransactionIdRow(detail)) {
            TransactionIdRow(detail, onOpenExplorer)
        }
        CancelledByRow(detail)
    }
}

private fun showsTransactionIdRow(detail: ActivityTxDetail): Boolean =
    detail.transactionId.isNotEmpty() && detail.transactionId != "Pending"

/**
 * "Cancelled by Tx ID" row when the row's cancel race terminalized as
 * `mined-as-replacement` (the cancel tx that won the race).
 */
@Composable
private fun CancelledByRow(detail: ActivityTxDetail) {
    val r = detail.remediation ?: return
    val terminal = r.terminalKind ?: return
    if (terminal !is TxRaceTerminalKind.MinedAsReplacement) return
    val hash = r.replacementTxHash
    if (hash.isNullOrEmpty()) return
    DetailRow("Cancelled by Tx ID", shortenedTxId(hash))
}

@Composable
private fun DetailRow(label: String, value: String) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = label,
            style = sen(14, FontWeight.Normal).copy(color = AppTheme.secondaryText),
        )
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = value,
            style = sen(14, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
        )
    }
}

@Composable
private fun TransactionIdRow(detail: ActivityTxDetail, onOpenExplorer: (String) -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = "Transaction ID",
            style = sen(14, FontWeight.Normal).copy(color = AppTheme.secondaryText),
        )
        Spacer(modifier = Modifier.weight(1f))
        val url = detail.explorerUrl
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.scaleClickable(enabled = url != null) {
                if (url != null) onOpenExplorer(url)
            },
        ) {
            BasicText(
                text = detail.transactionId,
                style = sen(14, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
            )
            IconShape(
                path = IconShapes::shareBoxLineIconShapePath,
                tint = AppTheme.secondaryText,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}

@Composable
private fun StatusRow(detail: ActivityTxDetail) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = "Status",
            style = sen(14, FontWeight.Normal).copy(color = AppTheme.secondaryText),
        )
        Spacer(modifier = Modifier.weight(1f))
        StatusBadge(detail)
    }
}

@Composable
private fun StatusBadge(detail: ActivityTxDetail) {
    val paylink = detail.paylink
    if (detail.kind == ActivityTxKind.Paylink && paylink != null) {
        // Paylink status reflects the link lifecycle (awaiting claim / claimed
        // / refunded), not the create-tx's success. A static gold dot for the
        // awaiting-claim case, per Figma 8233-7531.
        PaylinkStatusBadge(paylink.expirationStatus)
    } else {
        GenericStatusBadge(detail)
    }
}

@Composable
private fun PaylinkStatusBadge(status: String) {
    val (color, label) = when (status) {
        "Claimed" -> AppTheme.accentGreen to "Claimed"
        "Refunded" -> AppTheme.accentPink to "Refunded"
        "Expired" -> AppTheme.accentPink to "Expired"
        else -> AppTheme.accentGold to "Pending"
    }
    DotBadge(color, label)
}

@Composable
private fun GenericStatusBadge(detail: ActivityTxDetail) {
    when (effectiveStatus(detail)) {
        DetailStatus.Pending -> Row(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RotatingSpinnerIcon(size = 8.dp, color = AppTheme.accentGold)
            BasicText(
                text = pendingStatusText(detail),
                style = sen(14, FontWeight.SemiBold).copy(color = AppTheme.accentGold),
            )
        }

        DetailStatus.Completed -> DotBadge(AppTheme.accentGreen, "Completed")
        DetailStatus.Replaced -> DotBadge(AppTheme.accentGreen, "Replaced")
        DetailStatus.AwaitingClaim -> DotBadge(AppTheme.accentGold, "Awaiting claim")
        DetailStatus.Failed -> StatusXmark("Failed")
        DetailStatus.Cancelled -> StatusXmark("Cancelled")
    }
}

@Composable
private fun DotBadge(color: Color, label: String) {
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
        BasicText(
            text = label,
            style = sen(14, FontWeight.SemiBold).copy(color = color),
        )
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
        BasicText(
            text = label,
            style = sen(14, FontWeight.SemiBold).copy(color = AppTheme.accentPink),
        )
    }
}

private fun pendingStatusText(detail: ActivityTxDetail): String {
    val ps = detail.pendingStatus
    if (!ps.isNullOrEmpty()) return ps
    val state = detail.state
    if (state is ActivityTxState.Pending && state.timeRemaining.isNotEmpty()) {
        return state.timeRemaining
    }
    return "Pending"
}

// MARK: - Token / Network (bridge kinds)

@Composable
private fun TokenNetworkCard() {
    Column(
        verticalArrangement = Arrangement.spacedBy(20.dp),
        modifier = hairlineCardModifier(),
    ) {
        TokenNetworkRow(label = "Token", value = "USDC", iconRes = R.drawable.usdc_logo)
        TokenNetworkRow(
            label = "Network",
            value = "Ethereum (ERC20)",
            iconRes = R.drawable.eth_network_icon,
        )
    }
}

@Composable
private fun TokenNetworkRow(label: String, value: String, iconRes: Int) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = label,
            style = sen(14, FontWeight.Normal).copy(color = AppTheme.secondaryText),
        )
        Spacer(modifier = Modifier.weight(1f))
        Row(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Image(
                painter = painterResource(iconRes),
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier.size(16.dp),
            )
            BasicText(
                text = value,
                style = sen(14, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
            )
        }
    }
}

// MARK: - Card backgrounds

@Composable
private fun hairlineCardModifier(): Modifier {
    val shape = RoundedCornerShape(16.dp)
    return Modifier
        .fillMaxWidth()
        .clip(shape)
        .background(Color.White.copy(alpha = 0.05f))
        .border(1.dp, Color.White.copy(alpha = 0.1f), shape)
        .padding(24.dp)
}

// MARK: - Cancel legs
//
// Render cancel race-leg sibling rows under the original tx, visually paired:
// smaller font, indented, header "Cancel attempt".

@Composable
private fun LegsSection(legs: List<ActivityTxLegRow>) {
    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 16.dp),
    ) {
        legs.forEach { leg ->
            LegRowView(leg)
        }
    }
}

@Composable
private fun LegRowView(leg: ActivityTxLegRow) {
    Column(
        verticalArrangement = Arrangement.spacedBy(4.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(AppTheme.cardSurface)
            .padding(vertical = 8.dp, horizontal = 12.dp),
    ) {
        BasicText(
            text = legHeader(leg.leg),
            style = AppTypography.appCaptionMedium.copy(color = AppTheme.secondaryText),
        )

        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            LegStatusPill(leg.state)
            Spacer(modifier = Modifier.weight(1f))
        }
    }
}

private fun legHeader(leg: ActivityTxLegKind): String = when (leg) {
    ActivityTxLegKind.Send -> "Original transaction"
    ActivityTxLegKind.Cancel -> "Cancel attempt"
}

@Composable
private fun LegStatusPill(state: ActivityTxState) {
    when (state) {
        is ActivityTxState.Pending -> StatusPill(
            label = state.timeRemaining.ifEmpty { "Pending" },
            icon = "clock.fill",
            labelColor = AppTheme.accentGold,
            iconColor = AppTheme.accentGold,
        )

        ActivityTxState.Completed -> ActivitySuccessfulStatusPill()

        ActivityTxState.AwaitingClaim -> StatusPill(
            label = "Awaiting claim",
            icon = "clock.fill",
            labelColor = AppTheme.accentGold,
            iconColor = AppTheme.accentGold,
        )

        ActivityTxState.Cancelled -> ActivityCancelledStatusPill()
        ActivityTxState.Replaced -> ActivityReplacedStatusPill()
    }
}

// MARK: - Bottom action

private fun resolvedBottomAction(detail: ActivityTxDetail): ActivityTxBottomAction {
    val action = detail.bottomAction
    if (action != null) return action
    // Only paylinks awaiting claim get a destructive CTA — the sender can
    // cancel and reclaim the funds before the recipient claims. Every other
    // terminal state leaves the bottom bare; transactions aren't deletable on
    // the client, only the activity row.
    if (detail.kind == ActivityTxKind.Paylink && detail.state == ActivityTxState.AwaitingClaim) {
        return ActivityTxBottomAction.CancelReclaim
    }
    return ActivityTxBottomAction.None
}

/**
 * Creator-side refund affordance for a paylink-create row shown in activity
 * history. Eligibility is computed React-side from cheap row fields and
 * carried on `detail.paylink`. Distinct from the in-session `CancelReclaim`
 * bottom action (the success-sheet "Cancel & reclaim funds" right after
 * create): here the row is terminal and the CTA reads "Reclaim funds" for
 * both the grace and expired windows.
 */
@Composable
private fun PaylinkRefundView(detail: ActivityTxDetail, onCancelReclaim: () -> Unit) {
    val p = detail.paylink ?: return
    if (p.refundEligible) {
        DestructiveCapsuleButton(
            label = p.refundLabel ?: "Reclaim funds",
            testTag = "tx-detail-reclaim-funds",
            action = onCancelReclaim,
        )
    } else {
        val reason = p.refundDisabledReason
        if (reason != null) {
            BasicText(
                text = reason,
                style = AppTypography.appCaption.copy(
                    color = AppTheme.secondaryText,
                    textAlign = TextAlign.Center,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("tx-detail-reclaim-disabled"),
            )
        }
    }
}

@Composable
private fun BottomActionView(
    detail: ActivityTxDetail,
    onCancelReclaim: () -> Unit,
    onCancelRequest: () -> Unit,
    onAccept: () -> Unit,
    onDecline: () -> Unit,
    onOpenExplorer: (String) -> Unit,
) {
    PaylinkRefundView(detail, onCancelReclaim)
    when (resolvedBottomAction(detail)) {
        ActivityTxBottomAction.CancelReclaim -> DestructiveCapsuleButton(
            label = "Cancel link",
            testTag = "tx-detail-cancel-reclaim",
            action = onCancelReclaim,
        )

        ActivityTxBottomAction.CancelRequest -> DestructiveCapsuleButton(
            label = "Cancel request",
            testTag = "tx-detail-cancel-request",
            action = onCancelRequest,
        )

        ActivityTxBottomAction.AcceptDecline -> Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            PrimaryGradientButton(
                title = "Decline",
                style = PrimaryButtonStyle.Dark,
                modifier = Modifier.weight(1f),
                onClick = onDecline,
            )
            PrimaryGradientButton(
                title = "Accept",
                modifier = Modifier.weight(1f),
                onClick = onAccept,
            )
        }

        ActivityTxBottomAction.ViewOnEtherscan -> {
            val url = detail.explorerUrl
            if (url != null) {
                PrimaryGradientButton(
                    title = "View on etherscan",
                    style = PrimaryButtonStyle.Dark,
                    modifier = Modifier.testTag("tx-detail-view-etherscan"),
                    onClick = { onOpenExplorer(url) },
                )
            }
        }

        ActivityTxBottomAction.None -> Unit
    }
}

// MARK: - Remediation (Cancel)

@Composable
private fun RemediationSection(
    detail: ActivityTxDetail,
    onShowCancelSheet: () -> Unit,
) {
    val r = detail.remediation ?: return
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        val terminal = r.terminalKind
        val phase = r.provingPhase
        if (terminal != null) {
            TxRaceTerminalPill(
                kind = terminal,
                originalStillPending = r.originalStillPending,
            )
        } else if (phase != null && r.inFlight != null) {
            InFlightStatusView(phase = phase, transitional = r.transitionalCopy)
        } else {
            RemediationButtons(detail, r, onShowCancelSheet)
        }
    }
}

@Composable
private fun RemediationButtons(
    detail: ActivityTxDetail,
    r: RowRemediationState,
    onShowCancelSheet: () -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.fillMaxWidth(),
    ) {
        if (detail.canShowCancel) {
            DestructiveCapsuleButton(
                label = "Cancel transaction",
                testTag = "activity-row-cancel",
                action = onShowCancelSheet,
            )
        }
        // Gate the eligibility microcopy on the PRECISE eligibility
        // (`r.canCancel` from the hook), not the coarse visibility flag.
        val copy = eligibilityMicrocopy(detail, r)
        if (copy != null) {
            BasicText(
                text = copy,
                style = AppTypography.appCaption.copy(
                    color = AppTheme.secondaryText,
                    textAlign = TextAlign.Center,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

private fun eligibilityMicrocopy(detail: ActivityTxDetail, r: RowRemediationState): String? {
    if (!(detail.canShowCancel && r.canCancel)) return null
    return when (detail.flowKind) {
        ActivityTxFlowKind.Send -> "You can cancel until your payment mines."
        ActivityTxFlowKind.Withdraw -> "You can cancel until your withdrawal mines on L2."
        ActivityTxFlowKind.PaylinkCreate -> "You can cancel until your paylink is created on L2."
    }
}

@Composable
private fun InFlightStatusView(phase: ProvingPhase, transitional: String?) {
    val copy = if (!transitional.isNullOrEmpty()) {
        transitional
    } else if (phase == ProvingPhase.Preparing) {
        "Preparing cancellation…"
    } else {
        "Cancelling…"
    }

    Row(
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Color.White.copy(alpha = 0.05f))
            .padding(horizontal = 14.dp, vertical = 12.dp),
    ) {
        RotatingSpinnerIcon(size = 16.dp, color = AppTheme.primaryText)
        BasicText(
            text = copy,
            style = AppTypography.appBody.copy(color = AppTheme.primaryText),
        )
    }
}

/**
 * Centered destructive capsule (accent-pink 5% fill, white 10% hairline) —
 * matches the unified detail design (frame 7585-9703).
 */
@Composable
private fun DestructiveCapsuleButton(
    label: String,
    testTag: String,
    action: () -> Unit,
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .fillMaxWidth()
            .clip(CircleShape)
            .background(AppTheme.accentPink.copy(alpha = 0.05f))
            .border(1.dp, Color.White.copy(alpha = 0.1f), CircleShape)
            .scaleClickable(onClick = action)
            .padding(vertical = 16.dp)
            .testTag(testTag),
    ) {
        BasicText(
            text = label,
            style = sen(18, FontWeight.SemiBold).copy(color = AppTheme.accentPink),
        )
    }
}

private fun shortenedTxId(hash: String): String {
    if (hash.length <= 12) return hash
    return "${hash.take(6)}…${hash.takeLast(4)}"
}

/** Local mirror of the iOS `.scaledSen(size, weight:)` font helper. */
private fun sen(size: Int, weight: FontWeight): TextStyle = TextStyle(
    fontFamily = AppFonts.sen,
    fontSize = size.sp,
    fontWeight = weight,
)
