package xyz.obsidion.nativeui.screens.payments.contactamountflow

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.AmountChipRow
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.GradientInitialAvatar
import xyz.obsidion.nativeui.components.LiquidGlassPill
import xyz.obsidion.nativeui.components.NumpadView
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.components.TopNavBar
import xyz.obsidion.nativeui.components.TopNavBarStackedTitle
import xyz.obsidion.nativeui.models.PaymentContact
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Screens/Payments/ContactAmountFlow/ContactAmountFlowContentView.swift.
 *
 * Send/Request unified amount-entry flow shown after tapping Send or Request
 * on a contact's detail. Step transitions are React-driven; this view just
 * renders the right surface per `step`:
 *
 * - `amount`   → cards + in-app numpad (Android has no system decimal pad
 *                overlay in this hosted context, so the shared [NumpadView]
 *                plays the keyboard role)
 * - `confirm`  → cards + ContactConfirmationSheet (state: Confirm)
 * - `sending`  → cards + ContactConfirmationSheet (state: Sending)
 * - `failed`   → cards + ContactConfirmationSheet (state: Failed)
 * - `success`  → SendSuccessView covering everything
 */
@Composable
fun ContactAmountFlowContentView(
    viewModel: ContactAmountFlowViewModel,
    onBack: () -> Unit = {},
    onAmountEntered: (Double) -> Unit = {},
    onConfirmTap: () -> Unit = {},
    onCancelConfirm: () -> Unit = {},
    onDone: () -> Unit = {},
    onRetry: () -> Unit = {},
    onRequestLocalCancel: () -> Unit = {},
    onViewActivity: () -> Unit = {},
    onRetryCancel: () -> Unit = {},
) {
    var amountText by remember { mutableStateOf("") }
    var isAmountFocused by remember { mutableStateOf(false) }
    // Live downward drag of the confirm overlay card (swipe-to-dismiss), px.
    var dragOffset by remember { mutableFloatStateOf(0f) }

    val amountValue = amountText.toDoubleOrNull() ?: 0.0
    val canSubmit = amountValue > 0
    val isRequestMode = viewModel.modeKey == "request"

    // The confirm modal stays mounted across confirm → sending → failed.
    val confirmShown = viewModel.step == "confirm" ||
        viewModel.step == "sending" ||
        viewModel.step == "failed"

    // True when the typed amount exceeds the spendable balance. Gated on a
    // positive balance (see iOS comment: a still-loading balance defaults to 0).
    val isOverspent = viewModel.balance > 0 && amountValue > viewModel.balance

    // Focus the amount field only when this surface actually becomes visible
    // (the view is permanently mounted underneath the Payments tab).
    LaunchedEffect(viewModel.visible) {
        if (viewModel.visible && viewModel.step == "amount") {
            amountText = ""
            isAmountFocused = true
        } else if (!viewModel.visible) {
            isAmountFocused = false
        }
    }
    LaunchedEffect(viewModel.step) {
        if (viewModel.visible) isAmountFocused = viewModel.step == "amount"
    }
    // Reset the swipe offset whenever the modal (re)appears so a fresh present
    // always starts seated.
    LaunchedEffect(confirmShown) {
        if (confirmShown) dragOffset = 0f
    }

    val density = LocalDensity.current

    Box(
        modifier = Modifier
            .fillMaxSize()
            // iOS gates with `.opacity(visible ? 1 : 0)` + allowsHitTesting;
            // React's pointerEvents disables touches while hidden.
            .alpha(if (viewModel.visible) 1f else 0f),
    ) {
        // "handed-off": hide mainContent like "success" so we don't flash back
        // to the amount-entry view between transitions.
        val hideMain = viewModel.step == "success" || viewModel.step == "handed-off"

        Box(modifier = Modifier.fillMaxSize().alpha(if (hideMain) 0f else 1f)) {
            MainContent(
                viewModel = viewModel,
                amountText = amountText,
                isAmountFocused = isAmountFocused,
                isRequestMode = isRequestMode,
                isOverspent = isOverspent,
                canSubmit = canSubmit,
                onAmountTextChange = { amountText = it },
                onFocusChange = { isAmountFocused = it },
                onBack = onBack,
                onAmountEntered = onAmountEntered,
                onRetry = onRetry,
            )
        }

        if (viewModel.step == "success") {
            SendSuccessView(
                title = viewModel.successTitle,
                subtitle = viewModel.successSubtitle,
                onDone = onDone,
            )
        }

        // Confirm modal — a floating custom overlay (scrim + bottom card),
        // mirroring the iOS overlay-not-sheet pattern. Stays mounted across
        // confirm → sending → failed; the scrim only dismisses on confirm.
        if (confirmShown) {
            val dragOffsetDp = with(density) { dragOffset.toDp().value }
            val scrimAlpha = 0.6f * (1f - minOf(dragOffsetDp / 500f, 0.6f))
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = scrimAlpha))
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                    ) {
                        if (viewModel.step == "confirm") onCancelConfirm()
                    },
            )

            Column(
                verticalArrangement = Arrangement.Bottom,
                modifier = Modifier.fillMaxSize(),
            ) {
                Box(
                    modifier = Modifier
                        .padding(horizontal = 12.dp)
                        .padding(bottom = 12.dp)
                        .navigationBarsPadding()
                        .graphicsLayer { translationY = dragOffset }
                        // Swipe-to-dismiss: only the confirm step is
                        // dismissible (sending is locked so a prove can't be
                        // torn off; failed flows through its CTAs).
                        .pointerInput(viewModel.step) {
                            var total = 0f
                            detectVerticalDragGestures(
                                onDragStart = { total = 0f },
                                onVerticalDrag = { _, dragAmount ->
                                    if (viewModel.step != "confirm") return@detectVerticalDragGestures
                                    total += dragAmount
                                    dragOffset = maxOf(0f, total)
                                },
                                onDragEnd = {
                                    if (viewModel.step != "confirm") return@detectVerticalDragGestures
                                    if (dragOffset > with(density) { 140.dp.toPx() }) {
                                        onCancelConfirm()
                                    } else {
                                        dragOffset = 0f
                                    }
                                },
                                onDragCancel = { dragOffset = 0f },
                            )
                        },
                ) {
                    ContactConfirmationSheet(
                        mode = if (isRequestMode) ContactConfirmationMode.Request else ContactConfirmationMode.Send,
                        sheetState = when (viewModel.step) {
                            "sending" -> ContactConfirmationSheetState.Sending
                            "failed" -> ContactConfirmationSheetState.Failed
                            else -> ContactConfirmationSheetState.Confirm
                        },
                        contact = viewModel.contact,
                        amount = amountValue,
                        currentUserName = viewModel.currentUserName,
                        currentUserHandle = viewModel.currentUserHandle,
                        currentUserAvatarColors = viewModel.currentUserAvatarColors,
                        provingStage = viewModel.provingStage,
                        provingElapsed = viewModel.provingElapsed,
                        errorMessage = viewModel.errorMessage,
                        failureKind = viewModel.failureKind,
                        signing = viewModel.signing,
                        cancelCountdown = viewModel.cancelCountdown,
                        onClose = onCancelConfirm,
                        onConfirm = onConfirmTap,
                        onCancel = onRequestLocalCancel,
                        onRetry = onRetry,
                        onViewActivity = onViewActivity,
                        onRetryCancel = onRetryCancel,
                    )
                }
            }
        }
    }
}

// MARK: - Main content (cards + amount entry + bottom CTA)

@Composable
private fun MainContent(
    viewModel: ContactAmountFlowViewModel,
    amountText: String,
    isAmountFocused: Boolean,
    isRequestMode: Boolean,
    isOverspent: Boolean,
    canSubmit: Boolean,
    onAmountTextChange: (String) -> Unit,
    onFocusChange: (Boolean) -> Unit,
    onBack: () -> Unit,
    onAmountEntered: (Double) -> Unit,
    onRetry: () -> Unit,
) {
    Box(modifier = Modifier.fillMaxSize()) {
        AuroraBackground()

        Column(modifier = Modifier.fillMaxSize()) {
            Column(
                verticalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    // Tap-outside-to-dismiss, scoped to the form only — the
                    // bottom bar swallows its own taps (see below).
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                    ) { onFocusChange(false) }
                    .padding(horizontal = 24.dp),
            ) {
                Spacer(modifier = Modifier.height(104.dp))

                if (isRequestMode) {
                    AmountCard(
                        pillLabel = "Request",
                        mirroredIcon = true,
                        amountText = amountText,
                        amountColor = if (amountText.isEmpty()) AppTheme.secondaryText else AppTheme.primaryText,
                        enabled = viewModel.step == "amount",
                        onTap = { if (viewModel.step == "amount") onFocusChange(true) },
                    )
                } else {
                    SendAmountSection(
                        viewModel = viewModel,
                        amountText = amountText,
                        isOverspent = isOverspent,
                        onAmountTextChange = onAmountTextChange,
                        onFocusChange = onFocusChange,
                    )
                }

                if (viewModel.step == "failed" && viewModel.errorMessage.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(16.dp))
                    ErrorBanner(message = viewModel.errorMessage)
                }
            }

            BottomBar(
                viewModel = viewModel,
                amountText = amountText,
                isAmountFocused = isAmountFocused,
                isRequestMode = isRequestMode,
                isOverspent = isOverspent,
                canSubmit = canSubmit,
                onAmountTextChange = onAmountTextChange,
                onFocusChange = onFocusChange,
                onAmountEntered = onAmountEntered,
                onRetry = onRetry,
            )
        }

        TopBar(viewModel = viewModel, onBack = onBack, onFocusChange = onFocusChange)
    }
}

// MARK: - Top bar

@Composable
private fun TopBar(
    viewModel: ContactAmountFlowViewModel,
    onBack: () -> Unit,
    onFocusChange: (Boolean) -> Unit,
) {
    // Stacked "@handle" / ".zk.money" title + trailing contact avatar — like
    // the contact-detail screen.
    Box(modifier = Modifier.fillMaxWidth()) {
        AuroraTopBarBackdrop(
            maskFadeStart = 0.5f,
            modifier = Modifier.matchParentSize(),
        )

        TopNavBar(
            title = {
                TopNavBarStackedTitle(
                    name = viewModel.contact.handleName,
                    handle = viewModel.contact.handleSuffix,
                )
            },
            leading = {
                // Back button. Drops focus *before* navigating so the numpad
                // collapses immediately even if React is slow to flip `visible`.
                GlassCircleButton(onClick = {
                    onFocusChange(false)
                    onBack()
                }) {
                    IconShape(
                        path = IconShapes::backArrowShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
                    )
                }
            },
            trailing = {
                GradientInitialAvatar(
                    name = viewModel.contact.name,
                    colors = viewModel.contact.avatarColors,
                    size = 40.dp,
                )
            },
        )
    }
}

// MARK: - Send amount section

/**
 * Send mirror of the request layout: a Balance/MAX row, a single glass
 * "Send ↗" card, and (when the amount exceeds the balance) a pink
 * "not enough balance" helper.
 */
@Composable
private fun SendAmountSection(
    viewModel: ContactAmountFlowViewModel,
    amountText: String,
    isOverspent: Boolean,
    onAmountTextChange: (String) -> Unit,
    onFocusChange: (Boolean) -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        // `Balance: $X` (left) + `MAX` (right).
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            BasicText(
                text = "Balance: ${formatUsdAmount(viewModel.balance)}",
                style = senStyle(12, FontWeight.Medium).copy(color = AppTheme.secondaryText),
            )

            Spacer(modifier = Modifier.weight(1f))

            BasicText(
                text = "MAX",
                style = senStyle(12, FontWeight.Medium).copy(color = AppTheme.primaryText),
                modifier = Modifier.clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                ) {
                    // Fill the amount with the full available balance and
                    // re-focus the numpad.
                    val bal = viewModel.balance
                    if (bal > 0) {
                        onAmountTextChange(
                            if (bal == Math.floor(bal)) bal.toLong().toString() else bal.toString(),
                        )
                        onFocusChange(true)
                    }
                },
            )
        }

        val amountColor = when {
            amountText.isEmpty() -> AppTheme.secondaryText
            isOverspent -> AppTheme.accentPink
            else -> AppTheme.primaryText
        }
        AmountCard(
            pillLabel = "Send",
            mirroredIcon = false,
            amountText = amountText,
            amountColor = amountColor,
            enabled = viewModel.step == "amount",
            onTap = { if (viewModel.step == "amount") onFocusChange(true) },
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
    }
}

// MARK: - Amount card (shared by send + request)

/**
 * Single glass card: a "Send"/"Request" pill (share arrow, mirrored for
 * request) over a large signless amount — "$0" muted when empty.
 */
@Composable
private fun AmountCard(
    pillLabel: String,
    mirroredIcon: Boolean,
    amountText: String,
    amountColor: Color,
    enabled: Boolean,
    onTap: () -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Color.White.copy(alpha = 0.1f))
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                enabled = enabled,
                onClick = onTap,
            )
            .padding(16.dp),
    ) {
        LiquidGlassPill(
            label = pillLabel,
            icon = "",
            customIcon = {
                IconShape(
                    path = IconShapes::shareForwardFillIconShapePath,
                    tint = Color.White,
                    modifier = Modifier
                        .size(12.dp)
                        .graphicsLayer { if (mirroredIcon) scaleX = -1f },
                )
            },
            foreground = Color.White,
            fallbackFill = Color(0xFFFDFDFD).copy(alpha = 0.03f),
            labelTracking = (-0.11).sp,
            shadowRadius = 10.9.dp,
        )

        val style = senStyle(50, FontWeight.SemiBold).copy(color = amountColor)
        Row(verticalAlignment = Alignment.CenterVertically) {
            BasicText(text = "$", style = style, maxLines = 1)
            BasicText(text = amountText.ifEmpty { "0" }, style = style, maxLines = 1)
        }
    }
}

// MARK: - Bottom bar (CTA + chips + numpad)

@Composable
private fun BottomBar(
    viewModel: ContactAmountFlowViewModel,
    amountText: String,
    isAmountFocused: Boolean,
    isRequestMode: Boolean,
    isOverspent: Boolean,
    canSubmit: Boolean,
    onAmountTextChange: (String) -> Unit,
    onFocusChange: (Boolean) -> Unit,
    onAmountEntered: (Double) -> Unit,
    onRetry: () -> Unit,
) {
    val amountValue = amountText.toDoubleOrNull() ?: 0.0
    val panelAlpha by animateFloatAsState(
        targetValue = if (isAmountFocused) 1f else 0f,
        animationSpec = spring(),
        label = "bottomBarPanel",
    )

    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier
            .fillMaxWidth()
            // While the numpad is up, the CTA + chips ride a rounded-top solid
            // panel; when unfocused the panel fades so the CTA floats.
            .background(
                AppTheme.background.copy(alpha = panelAlpha),
                RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
            )
            // The bar is an action tray: swallow taps on its dead space so a
            // near-miss doesn't fall through to the form's tap-outside gesture.
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
            ) {}
            .padding(horizontal = 24.dp)
            .padding(top = 12.dp, bottom = if (isAmountFocused) 16.dp else 12.dp)
            .navigationBarsPadding(),
    ) {
        val parkedState = viewModel.parkedSendButtonState
        if (parkedState != null) {
            // Parked-prove hook has surfaced a button state (held / failed) —
            // it overrides the standard CTA.
            val reason = parkedState.failedReason
            if (!reason.isNullOrEmpty()) {
                BasicText(
                    text = "Last attempt failed: $reason",
                    style = AppTypography.appBodySmall.copy(color = AppTheme.accentPink),
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            Box(modifier = Modifier.fillMaxWidth()) {
                PrimaryGradientButton(
                    title = parkedState.label,
                    isDisabled = parkedState.disabled,
                ) {
                    if (parkedState.disabled) return@PrimaryGradientButton
                    if (!canSubmit) return@PrimaryGradientButton
                    onFocusChange(false)
                    onAmountEntered(amountValue)
                }
                if (parkedState.spinner) {
                    RotatingSpinnerIcon(
                        size = 18.dp,
                        color = Color.White,
                        modifier = Modifier.align(Alignment.Center),
                    )
                }
            }
        } else {
            val ctaTitle = when {
                viewModel.step == "failed" -> "Try again"
                isRequestMode -> "Request money"
                else -> "Send money"
            }
            PrimaryGradientButton(
                title = ctaTitle,
                isDisabled = !(canSubmit || viewModel.step == "failed"),
            ) {
                if (viewModel.step == "failed") {
                    onRetry()
                    return@PrimaryGradientButton
                }
                if (!canSubmit) return@PrimaryGradientButton
                // Overspend: the CTA stays an active gradient per Figma, but
                // tapping doesn't proceed — the helper text explains why.
                if (!isRequestMode && isOverspent) return@PrimaryGradientButton
                onFocusChange(false)
                onAmountEntered(amountValue)
            }
        }

        // The quick-fill chips + numpad are amount-entry companions — they
        // show and collapse together with "focus".
        if (isAmountFocused) {
            AmountChipRow(values = listOf(10, 25, 50, 250), glass = false) { value ->
                onAmountTextChange(value.toString())
                onFocusChange(true)
            }

            // Android stand-in for the system decimal pad the iOS TextField
            // summons: the shared in-app numpad.
            NumpadView(
                amountText = amountText,
                onAmountChange = onAmountTextChange,
            )
        }
    }
}

// MARK: - Error banner

@Composable
private fun ErrorBanner(message: String) {
    BasicText(
        text = message,
        style = AppTypography.appBodySmall.copy(color = AppTheme.accentPink),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(AppTheme.pinkSurface)
            .padding(12.dp),
    )
}

// MARK: - Helpers

private fun senStyle(size: Int, weight: FontWeight) =
    androidx.compose.ui.text.TextStyle(
        fontFamily = AppFonts.sen,
        fontSize = size.sp,
        fontWeight = weight,
    )

/**
 * `$200` whole-dollar / `$1,234.56` with-cents — mirrors the iOS currency
 * NumberFormatter usage shared by the balance row and the confirmation sheet.
 */
internal fun formatUsdAmount(value: Double): String {
    val isWhole = value == Math.floor(value) && !value.isInfinite()
    val format = java.text.DecimalFormat(if (isWhole) "$#,##0" else "$#,##0.00")
    return format.format(value)
}

/**
 * Matches the hook's `parkedSendButtonState` shape one-for-one. Optional
 * `failedReason` carries the parked-prove failure message that renders above
 * the Send button when a prior attempt failed.
 */
data class ParkedSendButtonState(
    val label: String,
    val disabled: Boolean,
    val spinner: Boolean,
    val failedReason: String?,
)

/**
 * Compose state holder mirroring the iOS `ContactAmountFlowViewModel`
 * (colocated with the ContentView, matching the Swift file). Props are pushed
 * from React via the Expo Module Prop closures.
 */
class ContactAmountFlowViewModel {
    var visible by mutableStateOf(false)

    /** "send" | "request" */
    var modeKey by mutableStateOf("send")

    /** amount | confirm | sending | handed-off | success | failed */
    var step by mutableStateOf("amount")

    var contact by mutableStateOf(
        PaymentContact(
            id = "",
            name = "",
            tag = "",
            address = null,
            addressKind = "aztec-l2",
            provenance = null,
            avatarColors = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
        ),
    )
    var currentUserName by mutableStateOf("You")
    var currentUserHandle by mutableStateOf("")
    var currentUserAvatarColors by mutableStateOf(listOf(AppTheme.purpleAccent, AppTheme.cyanAccent))
    var balance by mutableStateOf(0.0)
    var errorMessage by mutableStateOf("")
    var provingStage by mutableStateOf("")
    var provingElapsed by mutableStateOf(0)

    /**
     * True while the native passkey modal is up — freezes the send Sending
     * Cancel-button countdown (the manual signature is user-paced). Send-only.
     */
    var signing by mutableStateOf(false)

    /** Request-only: seconds left in the "Cancel (Ns)" undo window. */
    var cancelCountdown by mutableStateOf(0)

    var successTitle by mutableStateOf("Funds sent!")
    var successSubtitle by mutableStateOf(
        "Transaction complete, the funds should arrive in seconds",
    )

    /**
     * Failure discriminator for the Failed state of ContactConfirmationSheet.
     * "generic" → "Try again"; "submitted-tracking-failed" → "View in
     * Activity"; "cancel-failed" → "Retry cancel".
     */
    var failureKind by mutableStateOf("generic")

    /**
     * Optional override for the Send-button rendering on the user-input view.
     * Null → standard CTA; non-null → parked-prove rendering (held / failed).
     */
    var parkedSendButtonState by mutableStateOf<ParkedSendButtonState?>(null)
}
