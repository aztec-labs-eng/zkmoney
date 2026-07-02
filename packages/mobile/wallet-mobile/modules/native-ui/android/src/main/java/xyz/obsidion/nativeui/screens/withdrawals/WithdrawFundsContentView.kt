package xyz.obsidion.nativeui.screens.withdrawals

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.AmountChipRow
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.LiquidGlassPill
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.SheetDragHandle
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Kotlin port of ios/Screens/Withdrawals/WithdrawFundsContentView.swift.
 *
 * L2→L1 withdraw on the send-to-existing-user visual language (Figma
 * 7458-5366 / 7585-9149 amount · 7585-9420 confirm · 7585-9570 sending ·
 * 7585-9703 detail-pending · 7585-9891 detail-completed). The recipient is an
 * L1 address (not a contact) and the cards carry Token (USDC) + Network
 * (Ethereum ERC20) rows.
 *
 * Step machine (React-driven via useWithdrawFlow):
 *   - amount   → recipient header + glass "Send ↗" amount card + Token/Network
 *                + chips + system decimal-pad + "Send money" CTA
 *   - confirm  → bottom sheet ("Confirm details" + Send-to + details +
 *                Token/Network + "Confirm & Send")
 *   - sending  → same sheet, CTA morphs to the gradient "Cancel (Ns)" undo
 *                window (overlaps proving; cancel aborts off-chain)
 *   - detail   → sent-transfer detail sheet (Sent pill + amount + Status row,
 *                pending amber spinner → green Completed); "Cancel transaction"
 *                while pending
 *   - failed   → error + Try again
 */
@Composable
fun WithdrawFundsContentView(
    viewModel: WithdrawFundsViewModel,
    /** Amount-step back (→ dismiss) AND confirm-sheet back (→ amount). The
     * integration branches on `viewModel.step`. */
    onBack: (() -> Unit)? = null,
    onAmountEntered: ((String) -> Unit)? = null,
    onConfirmTap: (() -> Unit)? = null,
    /** Detail/failed close + back → dismiss the flow. */
    onDone: (() -> Unit)? = null,
    onRetry: (() -> Unit)? = null,
    /** Cancel during the undo window OR "Cancel transaction" on the pending
     * detail. Routes to React's withdrawFlow.cancel(). */
    onRequestLocalCancel: (() -> Unit)? = null,
) {
    if (!viewModel.visible) return

    val keyboard = LocalSoftwareKeyboardController.current
    val amountFocus = remember { FocusRequester() }

    var amountText by remember { mutableStateOf(viewModel.amount) }
    var isAmountFocused by remember { mutableStateOf(false) }
    /** Live downward drag of the confirm/detail overlay (swipe-to-dismiss). */
    var dragOffset by remember { mutableFloatStateOf(0f) }
    /** Stamped once when the sheet first appears so confirm + detail share one
     * "Today, HH:mm" date. Cleared on dismiss (via remount). */
    var dateLabel by remember { mutableStateOf("") }

    val networkDisplay = "Ethereum (ERC20)"

    val amountValue = amountText.toDoubleOrNull() ?: 0.0
    val canSubmit = amountValue > 0

    // True when the typed amount exceeds the spendable balance. Gated on a
    // positive balance so a still-loading balance (defaults to 0) doesn't
    // falsely flag every amount (mirrors ContactAmountFlow.isOverspent).
    val isOverspent = viewModel.balanceRaw > 0 && amountValue > viewModel.balanceRaw

    val displayRecipient = compactAddress(viewModel.recipientAddress)
    val displayLabel = viewModel.recipientAlias.trim().ifEmpty { displayRecipient }
    val hasAlias = viewModel.recipientAlias.trim().isNotEmpty()

    val sheetVisible = viewModel.step == "confirm" || viewModel.step == "sending" ||
        viewModel.step == "detail" || viewModel.step == "failed"

    val formattedAmount = formatUsd(viewModel.amount.toDoubleOrNull() ?: amountValue)
    val etaDisplay = viewModel.etaText.ifEmpty { "~15 minutes" }

    // Step transitions (mirrors iOS `.onChange(step)`): restore the amount
    // when landing back on the amount step, manage focus, stamp the date.
    LaunchedEffect(viewModel.step) {
        if (viewModel.step == "amount") {
            amountText = viewModel.amount
            delay(150)
            runCatching { amountFocus.requestFocus() }
        } else {
            keyboard?.hide()
        }
        if ((viewModel.step == "confirm" || viewModel.step == "detail") && dateLabel.isEmpty()) {
            dateLabel = formattedNow()
        }
    }

    LaunchedEffect(sheetVisible) {
        if (sheetVisible) dragOffset = 0f
    }

    Box(modifier = Modifier.fillMaxSize()) {
        // MARK: Main content (amount step)
        Box(modifier = Modifier.fillMaxSize()) {
            AuroraBackground()

            Column(modifier = Modifier.fillMaxSize()) {
                Column(
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier
                        .weight(1f)
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 24.dp)
                        .padding(top = 104.dp),
                ) {
                    BalanceMaxRow(
                        balanceRaw = viewModel.balanceRaw,
                        onMax = {
                            val bal = viewModel.balanceRaw
                            if (bal > 0) {
                                amountText = if (bal == Math.floor(bal)) {
                                    bal.toLong().toString()
                                } else {
                                    bal.toString()
                                }
                                runCatching { amountFocus.requestFocus() }
                            }
                        },
                    )

                    AmountCard(
                        amountText = amountText,
                        onAmountChange = { amountText = it },
                        isOverspent = isOverspent,
                        editable = viewModel.step == "amount",
                        focusRequester = amountFocus,
                        onFocusChanged = { isAmountFocused = it },
                    )

                    if (isOverspent) {
                        BasicText(
                            text = "You don't have enough balance.",
                            style = AppTypography.appBodySmall.copy(
                                color = AppTheme.accentPink,
                                textAlign = TextAlign.Center,
                            ),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }

                    TokenNetworkCard(tokenSymbol = viewModel.tokenSymbol, networkDisplay = networkDisplay)
                }

                // MARK: Bottom bar (CTA + chips)
                Column(
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(
                            if (isAmountFocused) AppTheme.background else Color.Transparent,
                            RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
                        )
                        .padding(horizontal = 24.dp)
                        .padding(top = 12.dp, bottom = if (isAmountFocused) 16.dp else 12.dp),
                ) {
                    PrimaryGradientButton(title = "Send money", isDisabled = !canSubmit) {
                        // Overspend: the CTA stays an active gradient per Figma
                        // but tapping doesn't proceed — the helper above says why.
                        if (canSubmit && !isOverspent) {
                            keyboard?.hide()
                            onAmountEntered?.invoke(amountText)
                        }
                    }

                    AnimatedVisibility(visible = isAmountFocused) {
                        AmountChipRow(values = listOf(10, 25, 50, 250), glass = true) { value ->
                            amountText = value.toString()
                            runCatching { amountFocus.requestFocus() }
                        }
                    }
                }
            }

            // MARK: Top bar (recipient header)
            TopBar(
                displayLabel = displayLabel,
                displayRecipient = displayRecipient,
                hasAlias = hasAlias,
                onBackTap = {
                    keyboard?.hide()
                    onBack?.invoke()
                },
            )
        }

        // MARK: Overlay sheet (confirm / sending / detail / failed)
        //
        // Drawn over a dimmed scrim; the amount screen stays visible behind it.
        AnimatedVisibility(
            visible = sheetVisible,
            enter = fadeIn(tween(250)),
            exit = fadeOut(tween(250)),
        ) {
            val scrimAlpha = 0.6f * (1f - minOf(dragOffset / 500f, 0.6f))
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = scrimAlpha))
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                    ) {
                        if (viewModel.step == "confirm") onBack?.invoke()
                    },
            )
        }

        AnimatedVisibility(
            visible = sheetVisible,
            enter = slideInVertically(initialOffsetY = { it }) + fadeIn(tween(250)),
            exit = slideOutVertically(targetOffsetY = { it }) + fadeOut(tween(250)),
            modifier = Modifier.align(Alignment.BottomCenter),
        ) {
            Box(
                modifier = Modifier
                    .padding(horizontal = 12.dp)
                    .padding(bottom = 12.dp)
                    .graphicsLayer { translationY = dragOffset }
                    // Swipe-to-dismiss: only `confirm` (→ back to amount) and
                    // `detail` (→ dismiss) are dismissible; `sending` is locked
                    // so a prove can't be torn off, `failed` flows via its CTAs.
                    .pointerInput(viewModel.step) {
                        val dismissible = viewModel.step == "confirm" || viewModel.step == "detail"
                        if (!dismissible) return@pointerInput
                        detectVerticalDragGestures(
                            onDragEnd = {
                                if (dragOffset > 350f) {
                                    if (viewModel.step == "confirm") onBack?.invoke()
                                    else onDone?.invoke()
                                }
                                dragOffset = 0f
                            },
                            onDragCancel = { dragOffset = 0f },
                        ) { _, dragAmount ->
                            dragOffset = maxOf(0f, dragOffset + dragAmount)
                        }
                    },
            ) {
                when (viewModel.step) {
                    "detail" -> DetailSheet(
                        viewModel = viewModel,
                        displayRecipient = displayRecipient,
                        formattedAmount = formattedAmount,
                        etaDisplay = etaDisplay,
                        dateLabel = dateLabel,
                        networkDisplay = networkDisplay,
                        onDone = { onDone?.invoke() },
                        onRequestLocalCancel = { onRequestLocalCancel?.invoke() },
                    )
                    "failed" -> FailedSheet(
                        errorMessage = viewModel.errorMessage,
                        onDone = { onDone?.invoke() },
                        onRetry = { onRetry?.invoke() },
                    )
                    else -> ConfirmSheet(
                        sending = viewModel.step == "sending",
                        signing = viewModel.signing,
                        displayRecipient = displayRecipient,
                        formattedAmount = formattedAmount,
                        etaDisplay = etaDisplay,
                        dateLabel = dateLabel.ifEmpty { formattedNow() },
                        tokenSymbol = viewModel.tokenSymbol,
                        networkDisplay = networkDisplay,
                        onBack = { onBack?.invoke() },
                        onConfirmTap = { onConfirmTap?.invoke() },
                        onRequestLocalCancel = { onRequestLocalCancel?.invoke() },
                    )
                }
            }
        }
    }
}

// MARK: - Top bar (recipient header)

@Composable
private fun TopBar(
    displayLabel: String,
    displayRecipient: String,
    hasAlias: Boolean,
    onBackTap: () -> Unit,
) {
    Box(modifier = Modifier.fillMaxWidth().height(120.dp)) {
        AuroraTopBarBackdrop(maskFadeStart = 0.5f)

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(2.dp),
                modifier = Modifier.padding(horizontal = 48.dp),
            ) {
                BasicText(
                    text = displayLabel,
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.SemiBold,
                        brush = AppTheme.titleTextGradient,
                    ),
                    maxLines = 1,
                )
                if (hasAlias) {
                    BasicText(
                        text = displayRecipient,
                        style = TextStyle(
                            fontFamily = AppFonts.sen,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            color = AppTheme.secondaryText,
                        ),
                        maxLines = 1,
                    )
                }
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth(),
            ) {
                GlassCircleButton(onClick = onBackTap) {
                    IconShape(
                        path = IconShapes::backArrowShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
                    )
                }
                Spacer(modifier = Modifier.weight(1f))
                // 44dp purple→cyan gradient circle + a white wallet glyph (Figma
                // 7458-5366 trailing icon — generic, not the wallet's brand logo).
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(CircleShape)
                        .background(AppTheme.purpleCyanGradient),
                    contentAlignment = Alignment.Center,
                ) {
                    WalletLineIconPlaceholder(size = 20.dp)
                }
            }
        }
    }
}

// MARK: - Amount card + balance + Token/Network

/** `Balance: $X` (left) + `MAX` (right). */
@Composable
private fun BalanceMaxRow(balanceRaw: Double, onMax: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = "Balance: ${formatUsd(balanceRaw)}",
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                color = AppTheme.secondaryText,
            ),
        )
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = "MAX",
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                color = AppTheme.primaryText,
            ),
            modifier = Modifier.scaleClickable(onClick = onMax),
        )
    }
}

/** Glass card: a "Send ↗" pill over a large signless `$amount`. */
@Composable
private fun AmountCard(
    amountText: String,
    onAmountChange: (String) -> Unit,
    isOverspent: Boolean,
    editable: Boolean,
    focusRequester: FocusRequester,
    onFocusChanged: (Boolean) -> Unit,
) {
    val amountColor = when {
        amountText.isEmpty() -> AppTheme.secondaryText
        isOverspent -> AppTheme.accentPink
        else -> AppTheme.primaryText
    }
    val amountStyle = TextStyle(
        fontFamily = AppFonts.sen,
        fontSize = 50.sp,
        fontWeight = FontWeight.SemiBold,
        color = amountColor,
    )

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Color.White.copy(alpha = 0.1f))
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
            ) {
                if (editable) runCatching { focusRequester.requestFocus() }
            }
            .padding(16.dp),
    ) {
        LiquidGlassPill(
            label = "Send",
            icon = "",
            customIcon = {
                IconShape(
                    path = IconShapes::shareForwardFillIconShapePath,
                    tint = Color.White,
                    modifier = Modifier.size(12.dp),
                )
            },
            foreground = Color.White,
            fallbackFill = Color(0xFFFDFDFD).copy(alpha = 0.03f),
            labelTracking = (-0.11).sp,
            shadowRadius = 10.9.dp,
        )

        Row(verticalAlignment = Alignment.CenterVertically) {
            BasicText(text = "$", style = amountStyle)
            Box(contentAlignment = Alignment.CenterStart) {
                if (amountText.isEmpty()) {
                    BasicText(text = "0", style = amountStyle)
                }
                BasicTextField(
                    value = amountText,
                    onValueChange = onAmountChange,
                    singleLine = true,
                    enabled = editable,
                    textStyle = amountStyle,
                    cursorBrush = SolidColor(AppTheme.purpleAccent),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    modifier = Modifier
                        .focusRequester(focusRequester)
                        .onFocusChanged { onFocusChanged(it.isFocused) }
                        // Grow with content instead of taking the whole width so
                        // the "$" prefix hugs the digits (iOS fixedSize).
                        .width(maxOf(40.dp, (amountText.length * 30 + 40).dp)),
                )
            }
        }
    }
}

/**
 * Token (USDC) + Network (Ethereum ERC20) rows — a separate hairline card
 * below the amount card (Figma 7585-9132). Reused verbatim on the confirm +
 * detail sheets.
 */
@Composable
private fun TokenNetworkCard(tokenSymbol: String, networkDisplay: String) {
    Column(
        verticalArrangement = Arrangement.spacedBy(20.dp),
        modifier = hairlineCardModifier().padding(24.dp),
    ) {
        TokenNetworkRow(label = "Token", value = tokenSymbol, iconRes = R.drawable.usdc_logo)
        TokenNetworkRow(label = "Network", value = networkDisplay, iconRes = R.drawable.eth_network_icon)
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

// MARK: - Overlay sheets

/**
 * Confirm (7585-9420) + sending (7585-9570): one card; the CTA morphs from
 * "Confirm & Send" to the gradient "Cancel (Ns)" countdown.
 */
@Composable
private fun ConfirmSheet(
    sending: Boolean,
    signing: Boolean,
    displayRecipient: String,
    formattedAmount: String,
    etaDisplay: String,
    dateLabel: String,
    tokenSymbol: String,
    networkDisplay: String,
    onBack: () -> Unit,
    onConfirmTap: () -> Unit,
    onRequestLocalCancel: () -> Unit,
) {
    SheetCardSurface {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(24.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 24.dp)
                .padding(bottom = 24.dp),
        ) {
            SheetDragHandle(opacity = 0.3f, modifier = Modifier.padding(top = 16.dp))

            SheetHeader(title = "Confirm details", backDisabled = sending, onLeading = onBack)

            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                SendToCard(displayRecipient)
                Column(
                    verticalArrangement = Arrangement.spacedBy(20.dp),
                    modifier = hairlineCardModifier().padding(24.dp),
                ) {
                    DetailRow("Date", dateLabel)
                    DetailRow("Fees", "Free")
                    DetailRow("Estimated time", etaDisplay)
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(1.dp)
                            .background(Color.White.copy(alpha = 0.1f)),
                    )
                    DetailRow("Amount", formattedAmount, emphasized = true)
                }
                TokenNetworkCard(tokenSymbol, networkDisplay)
            }

            if (sending) {
                WithdrawCancelButton(paused = signing, onCancel = onRequestLocalCancel)
            } else {
                PrimaryGradientButton(title = "Confirm & Send", onClick = onConfirmTap)
            }
        }
    }
}

/** Sent-transfer detail (7585-9703 pending / 7585-9891 completed). */
@Composable
private fun DetailSheet(
    viewModel: WithdrawFundsViewModel,
    displayRecipient: String,
    formattedAmount: String,
    etaDisplay: String,
    dateLabel: String,
    networkDisplay: String,
    onDone: () -> Unit,
    onRequestLocalCancel: () -> Unit,
) {
    val status = viewModel.txStatus
    SheetCardSurface {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 24.dp)
                .padding(bottom = 24.dp),
        ) {
            SheetDragHandle(opacity = 0.3f, modifier = Modifier.padding(top = 16.dp))

            Row(modifier = Modifier.fillMaxWidth()) {
                GlassCircleButton(onClick = onDone) {
                    IconShape(
                        path = IconShapes::backArrowShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
                    )
                }
                Spacer(modifier = Modifier.weight(1f))
            }

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                SentPill(failed = status == "failed")
                BasicText(
                    text = formattedAmount,
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 50.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Color.White,
                        textDecoration = if (status == "failed") TextDecoration.LineThrough else null,
                    ),
                    maxLines = 1,
                )
            }

            SendToCard(displayRecipient)

            Column(
                verticalArrangement = Arrangement.spacedBy(20.dp),
                modifier = hairlineCardModifier().padding(24.dp),
            ) {
                DetailRow("Date", dateLabel)
                DetailRow("Fees", "Free")
                DetailRow("Estimated time", etaDisplay)
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(1.dp)
                        .background(Color.White.copy(alpha = 0.1f)),
                )
                StatusRow(status = status, statusRemaining = viewModel.statusRemaining)
            }

            TokenNetworkCard(viewModel.tokenSymbol, networkDisplay)

            if (status == "pending") {
                DestructiveCapsuleButton("Cancel transaction", onRequestLocalCancel)
            }
        }
    }
}

@Composable
private fun FailedSheet(
    errorMessage: String,
    onDone: () -> Unit,
    onRetry: () -> Unit,
) {
    SheetCardSurface {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(20.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 24.dp)
                .padding(bottom = 24.dp),
        ) {
            SheetDragHandle(opacity = 0.3f, modifier = Modifier.padding(top = 16.dp))

            SheetHeader(title = "Withdrawal failed", backDisabled = false, onLeading = onDone)

            if (errorMessage.isNotEmpty()) {
                BasicText(
                    text = errorMessage,
                    style = AppTypography.appBodySmall.copy(color = AppTheme.accentPink),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(AppTheme.pinkSurface)
                        .padding(12.dp),
                )
            }

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                PrimaryGradientButton(title = "Try again", onClick = onRetry)
                BasicText(
                    text = "Close",
                    style = AppTypography.appBodyMedium.copy(color = AppTheme.secondaryText),
                    modifier = Modifier.scaleClickable(onClick = onDone),
                )
            }
        }
    }
}

// MARK: - Sheet building blocks

@Composable
private fun SheetCardSurface(content: @Composable () -> Unit) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(24.dp))
            .background(AppTheme.sheetSurface),
    ) {
        content()
    }
}

/** Circular back/close chevron pinned top-left + centered title. */
@Composable
private fun SheetHeader(
    title: String,
    backDisabled: Boolean,
    onLeading: () -> Unit,
) {
    Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        BasicText(
            text = title,
            style = AppTypography.appTitleSmall.copy(
                color = Color.White,
                letterSpacing = 0.3.sp,
            ),
        )
        Row(modifier = Modifier.fillMaxWidth()) {
            Box(modifier = Modifier.graphicsLayer { alpha = if (backDisabled) 0.4f else 1f }) {
                GlassCircleButton(onClick = { if (!backDisabled) onLeading() }) {
                    IconShape(
                        path = IconShapes::backArrowShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
                    )
                }
            }
            Spacer(modifier = Modifier.weight(1f))
        }
    }
}

/** "Send to" + truncated address — purple→cyan gradient border. */
@Composable
private fun SendToCard(displayRecipient: String) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(Color.White.copy(alpha = 0.05f))
            .border(1.dp, AppTheme.purpleCyanGradient, RoundedCornerShape(16.dp))
            .padding(24.dp),
    ) {
        BasicText(
            text = "Send to",
            style = sen(14, FontWeight.Bold).copy(color = AppTheme.primaryText),
        )
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = displayRecipient,
            style = sen(14, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
            maxLines = 1,
        )
    }
}

@Composable
private fun SentPill(failed: Boolean) {
    LiquidGlassPill(
        label = "Sent",
        icon = "",
        customIcon = {
            IconShape(
                path = IconShapes::shareForwardFillIconShapePath,
                tint = if (failed) AppTheme.accentPink else Color.White,
                modifier = Modifier.size(12.dp),
            )
        },
        foreground = if (failed) AppTheme.accentPink else Color.White,
        fallbackFill = if (failed) {
            AppTheme.accentPink.copy(alpha = 0.03f)
        } else {
            Color(0xFFFDFDFD).copy(alpha = 0.03f)
        },
    )
}

@Composable
private fun StatusRow(status: String, statusRemaining: String) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = "Status",
            style = sen(14, FontWeight.Normal).copy(color = AppTheme.secondaryText),
        )
        Spacer(modifier = Modifier.weight(1f))
        when (status) {
            "completed" -> Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(AppTheme.accentGreen),
                )
                BasicText(
                    text = "Completed",
                    style = sen(14, FontWeight.SemiBold).copy(color = AppTheme.accentGreen),
                )
            }
            "failed" -> Row(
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
                    text = "Failed",
                    style = sen(14, FontWeight.SemiBold).copy(color = AppTheme.accentPink),
                )
            }
            else -> Row(
                // pending — amber spinner + best-effort ETA ("3 minutes...").
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RotatingSpinnerIcon(size = 8.dp, color = AppTheme.accentGold)
                BasicText(
                    text = statusRemaining.ifEmpty { "Pending" },
                    style = sen(14, FontWeight.SemiBold).copy(color = AppTheme.accentGold),
                )
            }
        }
    }
}

/**
 * Centered destructive capsule (accent-pink 5% fill, white 10% hairline) —
 * "Cancel transaction" on the pending detail (Figma 7585-9703).
 */
@Composable
private fun DestructiveCapsuleButton(label: String, action: () -> Unit) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(CircleShape)
            .background(AppTheme.accentPink.copy(alpha = 0.05f))
            .border(1.dp, Color.White.copy(alpha = 0.1f), CircleShape)
            .scaleClickable(onClick = action)
            .padding(vertical = 16.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            text = label,
            style = sen(18, FontWeight.SemiBold).copy(color = AppTheme.accentPink),
        )
    }
}

@Composable
private fun DetailRow(label: String, value: String, emphasized: Boolean = false) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = label,
            style = sen(if (emphasized) 16 else 14, FontWeight.Normal)
                .copy(color = AppTheme.secondaryText),
        )
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = value,
            style = sen(if (emphasized) 16 else 14, FontWeight.SemiBold)
                .copy(color = AppTheme.primaryText),
        )
    }
}

@Composable
private fun hairlineCardModifier(): Modifier = Modifier
    .fillMaxWidth()
    .clip(RoundedCornerShape(16.dp))
    .background(Color.White.copy(alpha = 0.05f))
    .border(1.dp, Color.White.copy(alpha = 0.1f), RoundedCornerShape(16.dp))

// MARK: - Cancel button (fixed proving-estimate countdown)

/**
 * Gradient "Cancel (Ns)" CTA shown during the `sending` step — a fixed 40s
 * proving estimate that counts down, then drops the parenthetical and just
 * reads "Cancel" once proving outlasts the estimate (the spinner keeps
 * spinning until the L2 burn is submitted and the modal flips to `detail`).
 * Modelled on the paylink `PaylinkProvingSheet` so both flows share one cancel
 * model: a Compose-local timer, not a per-second prop pushed across the bridge.
 */
@Composable
private fun WithdrawCancelButton(
    /** Freezes the countdown while a native passkey/WebAuthn modal is up. */
    paused: Boolean = false,
    onCancel: () -> Unit,
) {
    // Fresh `sending` step (new prove) re-enters composition and starts at 40.
    var remaining by remember { mutableIntStateOf(40) }
    val pausedState by rememberUpdatedState(paused)

    LaunchedEffect(Unit) {
        while (true) {
            delay(1000)
            if (!pausedState && remaining > 0) remaining -= 1
        }
    }

    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(CircleShape)
            .background(AppTheme.purpleCyanGradient)
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onCancel,
            )
            .padding(horizontal = 24.dp, vertical = 16.dp),
    ) {
        RotatingSpinnerIcon(size = 24.dp, color = Color.White)
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = if (remaining > 0) "Cancel (${remaining}s)" else "Cancel",
            style = sen(18, FontWeight.SemiBold).copy(color = Color.White),
        )
        Spacer(modifier = Modifier.weight(1f))
        Box(modifier = Modifier.size(24.dp))
    }
}

// MARK: - Helpers

private fun sen(size: Int, weight: FontWeight) = TextStyle(
    fontFamily = AppFonts.sen,
    fontSize = size.sp,
    fontWeight = weight,
)

/** "$1,234" for whole values, "$1,234.50" otherwise (mirrors NumberFormatter). */
private fun formatUsd(value: Double): String {
    return if (value == Math.floor(value) && !value.isInfinite()) {
        String.format(Locale.US, "$%,.0f", value)
    } else {
        String.format(Locale.US, "$%,.2f", value)
    }
}

private fun formattedNow(): String {
    val formatter = SimpleDateFormat("HH:mm", Locale.getDefault())
    return "Today, ${formatter.format(Date())}"
}
