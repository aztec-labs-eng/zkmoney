package xyz.obsidion.nativeui.screens.payments.sendfundslink

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.airbnb.lottie.compose.LottieAnimation
import com.airbnb.lottie.compose.LottieCompositionSpec
import com.airbnb.lottie.compose.LottieConstants
import com.airbnb.lottie.compose.animateLottieCompositionAsState
import com.airbnb.lottie.compose.rememberLottieComposition
import kotlinx.coroutines.delay
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.SheetDragHandle
import xyz.obsidion.nativeui.theme.AppFontStyles
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.TitleGradientText
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/SendFundsLink/SendFundsLinkContentView.swift.
 *
 * Routing shell for the redesigned "Send money via link" escrow paylink flow.
 * Switches between the create form ([PaymentLinkAmountView]), the proving
 * states (`sending` / `refunding`), and the result ([PaymentLinkSuccessStep])
 * over a shared AuroraBackground. "Create link" on the form fires [onSendTap]
 * directly (the React layer flips to `sending`).
 */
@Composable
fun SendFundsLinkContentView(
    viewModel: SendFundsLinkViewModel,
    onBack: (() -> Unit)? = null,
    /** (amount, note, expirationDays, protectionEnabled, validationType, validationValue) */
    onSendTap: ((String, String, Int, Boolean, String, String) -> Unit)? = null,
    onCopyLink: (() -> Unit)? = null,
    onShareLink: (() -> Unit)? = null,
    onCancelPaylink: (() -> Unit)? = null,
    onRefundCancel: (() -> Unit)? = null,
    onConfirmRefund: (() -> Unit)? = null,
    onDone: (() -> Unit)? = null,
) {
    // Pattern matching `NewPaymentContentView` / `ContactsView` /
    // `ClaimPaylinkContentView` — gate on `viewModel.visible` with no
    // `ModalContainerView` wrapper so the screen uses the same
    // `AuroraBackground` as the rest of the app. Leaving composition discards
    // the remembered state below, which reproduces the iOS `.onAppear` reset
    // (a fresh appearance never starts mid-celebration).
    if (!viewModel.visible) return

    /**
     * True while the "Link ready" celebration is playing over the dimmed form,
     * before the share-link result is revealed.
     */
    var celebrating by remember { mutableStateOf(false) }

    /**
     * Previous step value, so we only celebrate on a genuine create
     * (`sending → success`) and not when the refund flow returns to `success`.
     */
    var previousStep by remember { mutableStateOf(viewModel.step) }

    /**
     * Gates the share-link **result**. Only an open that lands directly on
     * `success` shows the result immediately; a fresh create keeps it hidden
     * until the celebration completes. Explicit latch (not derived) so the
     * result can never leak for a frame when `step` first becomes "success".
     */
    var resultReady by remember { mutableStateOf(viewModel.step == "success") }

    LaunchedEffect(viewModel.step) {
        val newStep = viewModel.step
        if (newStep == previousStep) return@LaunchedEffect
        when (newStep) {
            "success" -> {
                if (previousStep == "sending") {
                    // Fresh create: play the celebration and keep the result
                    // hidden until the checkmark finishes.
                    celebrating = true
                    resultReady = false
                } else {
                    // Returning to success (e.g. after a refund cancel): show
                    // the result straight away, no celebration replay.
                    celebrating = false
                    resultReady = true
                }
            }
            "refunding" -> {
                // Renders the result behind its own sheet; keep `resultReady`
                // so returning to success can't flash the form.
                celebrating = false
            }
            else -> {
                // amount / sending / refund-confirm: neither result nor
                // celebration on screen.
                celebrating = false
                resultReady = false
            }
        }
        previousStep = newStep
    }

    /** Whether the base layer is the share-link result (vs the create form). */
    val showResult = (viewModel.step == "success" && resultReady) || viewModel.step == "refunding"

    /**
     * True when the refund flow was entered from history via the shared
     * `RefundFlowProvider` overlay (vs the in-create "Cancel link" path, which
     * has a `successDetail` result to sit behind its proving sheet).
     * History-driven steps render only the floating sheets over the dim — no
     * base content — so the screen the user was on shows through, matching the
     * create flow's dim-over-content look.
     */
    val isHistoryRefund = viewModel.step == "refund-confirm" ||
        (viewModel.step == "refunding" && viewModel.successDetail == null)

    Box(modifier = Modifier.fillMaxSize()) {
        // Base content: form or result. Crossfade keeps the one form→result
        // swap animated while amount→sending→celebration stay on the form.
        if (!isHistoryRefund) Crossfade(
            targetState = showResult,
            animationSpec = tween(300),
            label = "sendFundsLinkBase",
        ) { result ->
            if (result) {
                val detail = viewModel.successDetail
                if (detail != null) {
                    PaymentLinkSuccessStep(
                        detail = detail,
                        onDone = { onDone?.invoke() },
                        onCopyLink = { onCopyLink?.invoke() },
                        onShareLink = { onShareLink?.invoke() },
                        onCancelReclaim = { onCancelPaylink?.invoke() },
                    )
                }
                // else: defensive blank while TS populates successDetail — the
                // bridge sets it before step = "success", so a frame at most.
            } else {
                Box(modifier = Modifier.fillMaxSize()) {
                    PaymentLinkAmountView(
                        senderName = viewModel.senderName,
                        senderHandle = viewModel.senderHandle,
                        userAddress = viewModel.userAddress,
                        balance = viewModel.balance,
                        showTestExpiryOption = viewModel.showTestExpiryOption,
                        onBack = { onBack?.invoke() },
                        onHelp = {},
                        onCreateLink = { amount, note, days, protectionEnabled, validationType, validationValue ->
                            onSendTap?.invoke(amount, note, days, protectionEnabled, validationType, validationValue)
                        },
                    )

                    if (viewModel.errorMessage.isNotEmpty()) {
                        BasicText(
                            text = viewModel.errorMessage,
                            style = AppFontStyles.inter(13f).copy(
                                color = Color(0xFFFF6B6B),
                                textAlign = TextAlign.Center,
                            ),
                            modifier = Modifier
                                .align(Alignment.BottomCenter)
                                .padding(horizontal = 24.dp)
                                .padding(bottom = 96.dp),
                        )
                    }

                    // Auto-clear the inline error after 4s (mirrors the iOS
                    // asyncAfter guard: only clears if the message is unchanged).
                    val currentError = viewModel.errorMessage
                    LaunchedEffect(currentError) {
                        if (currentError.isNotEmpty()) {
                            delay(4000)
                            if (viewModel.errorMessage == currentError) {
                                viewModel.errorMessage = ""
                            }
                        }
                    }
                }
            }
        }

        // From-history refund confirmation — floating card over the dim, same
        // chrome as the proving sheets. Close/dim-tap routes to `onBack` (the
        // provider's `cancelConfirm`); Confirm dispatches.
        AnimatedVisibility(
            visible = viewModel.step == "refund-confirm",
            enter = fadeIn(tween(250)),
            exit = fadeOut(tween(250)),
        ) {
            RefundConfirmSheet(
                amount = viewModel.amount,
                onClose = { onBack?.invoke() },
                onConfirm = { onConfirmRefund?.invoke() },
            )
        }

        // Proving sheet over the dimmed form while creating the link.
        AnimatedVisibility(
            visible = viewModel.step == "sending",
            enter = fadeIn(tween(250)),
            exit = fadeOut(tween(250)),
        ) {
            PaylinkProvingSheet(
                paused = viewModel.signing,
                onCancel = { onBack?.invoke() },
            )
        }

        // Refund proving sheet over the dimmed result while cancelling the
        // link — same chrome/animation as create, fires onRefundCancel.
        AnimatedVisibility(
            visible = viewModel.step == "refunding",
            enter = fadeIn(tween(250)),
            exit = fadeOut(tween(250)),
        ) {
            PaylinkProvingSheet(
                title = "Cancelling link...",
                paused = viewModel.signing,
                cancelAccessibilityId = "paylink-cancel-during-refunding",
                onCancel = { onRefundCancel?.invoke() },
            )
        }

        // Link-ready celebration over the dimmed form on a fresh create;
        // when its checkmark finishes it auto-advances to the result.
        AnimatedVisibility(
            visible = celebrating,
            enter = fadeIn(tween(300)),
            exit = fadeOut(tween(300)),
        ) {
            PaylinkLinkReadySheet(onFinished = {
                // Place the result first so it's fully opaque underneath the
                // still-present celebration, then fade the celebration out over
                // it — the form is never exposed as the dim lifts.
                resultReady = true
                celebrating = false
            })
        }
    }
}

// MARK: - Paylink animation sheets

/** Raw-resource ids for the bundled Lottie files (android/src/main/res/raw/). */
private object PaylinkAnimation {
    /** Looping zk-proof generation animation shown while creating the link. */
    val proving = R.raw.generating_zk_proof

    /** One-shot checkmark celebration shown once the link is ready. */
    val success = R.raw.transaction_sent
}

/** Loop behaviour for [PaymentLinkLottieView]. */
enum class PaylinkLottieLoop {
    Loop,
    PlayOnce,
}

/**
 * Renders a bundled Lottie animation via lottie-compose. `onFinished` fires
 * when a [PaylinkLottieLoop.PlayOnce] animation completes.
 */
@Composable
fun PaymentLinkLottieView(
    rawRes: Int,
    loopMode: PaylinkLottieLoop = PaylinkLottieLoop.Loop,
    onFinished: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val composition by rememberLottieComposition(LottieCompositionSpec.RawRes(rawRes))
    val animationState = animateLottieCompositionAsState(
        composition = composition,
        iterations = if (loopMode == PaylinkLottieLoop.Loop) LottieConstants.IterateForever else 1,
    )

    if (loopMode == PaylinkLottieLoop.PlayOnce && onFinished != null) {
        val finished = animationState.isAtEnd && !animationState.isPlaying && composition != null
        LaunchedEffect(finished) {
            if (finished) onFinished()
        }
    }

    LottieAnimation(
        composition = composition,
        progress = { animationState.progress },
        modifier = modifier,
    )
}

/**
 * The Figma loading glyph (Remix `loader-4-line`, a 270° open ring), spun
 * continuously to read as a spinner. iOS renders the SVG asset; the Android
 * port draws the equivalent arc directly. Module-internal so the claim flow's
 * inline spinner reuses the same glyph.
 */
@Composable
fun PaylinkSpinner(size: Dp = 20.dp, modifier: Modifier = Modifier) {
    val transition = rememberInfiniteTransition(label = "paylinkSpinner")
    val rotation by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(900, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "paylinkSpinnerRotation",
    )

    Canvas(modifier = modifier.size(size).rotate(rotation)) {
        val stroke = Stroke(width = 2.5.dp.toPx(), cap = StrokeCap.Round)
        val inset = stroke.width / 2f
        drawArc(
            color = Color.White,
            startAngle = -90f,
            sweepAngle = 270f,
            useCenter = false,
            topLeft = Offset(inset, inset),
            size = androidx.compose.ui.geometry.Size(
                this.size.width - stroke.width,
                this.size.height - stroke.width,
            ),
            style = stroke,
        )
    }
}

/**
 * Shared chrome for the two paylink proving sheets: a 75%-dim backdrop and a
 * floating bottom sheet with a gradient title, the Lottie card, and an
 * optional footer (the Cancel button for the proving sheet). Matches Figma
 * 8208-6529 / 8208-6746.
 */
@Composable
fun PaylinkAnimationSheet(
    title: String,
    animationRes: Int,
    loopMode: PaylinkLottieLoop = PaylinkLottieLoop.Loop,
    onFinished: (() -> Unit)? = null,
    /**
     * When the Lottie already bakes in its own rounded `white@10%` card and is
     * canvas-trimmed to it (both current animations do), it fills the frame on
     * its own — so the redundant card + inset are dropped.
     */
    contentFillsFrame: Boolean = false,
    modifier: Modifier = Modifier,
    footer: @Composable () -> Unit,
) {
    Box(modifier = modifier.fillMaxSize()) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xFF030303).copy(alpha = 0.75f)),
        )

        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .padding(horizontal = 24.dp)
                .padding(bottom = 24.dp)
                .clip(RoundedCornerShape(24.dp))
                .background(AppTheme.sheetSurface),
        ) {
            Column(
                verticalArrangement = Arrangement.spacedBy(16.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(24.dp),
            ) {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier.height(40.dp),
                ) {
                    TitleGradientText(
                        text = title,
                        style = AppFontStyles.scaledSen(24f, FontWeight.SemiBold),
                    )
                }

                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size(width = 160.dp, height = 164.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .then(
                            if (contentFillsFrame) Modifier
                            else Modifier.background(Color.White.copy(alpha = 0.1f)),
                        ),
                ) {
                    PaymentLinkLottieView(
                        rawRes = animationRes,
                        loopMode = loopMode,
                        onFinished = onFinished,
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(if (contentFillsFrame) 0.dp else 10.dp),
                    )
                }

                footer()
            }

            Box(modifier = Modifier.align(Alignment.TopCenter).padding(top = 8.dp)) {
                SheetDragHandle(opacity = 0.3f)
            }
        }
    }
}

/**
 * Proving sheet shared by link **creation** ("Creating link…"), **refund**
 * ("Cancelling link…") and the claim flow ("Claiming…"): the looping zk-proof
 * animation + a gradient Cancel button showing the elapsed proving time
 * (count-down from the fixed estimate; drops the parenthetical at 0).
 */
@Composable
fun PaylinkProvingSheet(
    title: String = "Creating link...",
    /**
     * Freezes the countdown while a native passkey/WebAuthn modal is up — the
     * manual signature is user-paced and shouldn't count against the estimate.
     */
    paused: Boolean = false,
    cancelAccessibilityId: String = "paylink-cancel-during-sending",
    onCancel: () -> Unit,
) {
    /** Seconds left in the fixed proving estimate (~how long a prove takes). */
    var remaining by remember { mutableStateOf(40) }
    val pausedState by rememberUpdatedState(paused)

    LaunchedEffect(Unit) {
        while (true) {
            delay(1000)
            if (!pausedState && remaining > 0) remaining -= 1
        }
    }

    PaylinkAnimationSheet(
        title = title,
        animationRes = PaylinkAnimation.proving,
        loopMode = PaylinkLottieLoop.Loop,
        contentFillsFrame = true,
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .clip(CircleShape)
                .background(AppTheme.purpleCyanGradient)
                .scaleClickable(onClick = onCancel)
                .padding(horizontal = 24.dp, vertical = 16.dp)
                .testTag(cancelAccessibilityId),
        ) {
            BasicText(
                text = if (remaining > 0) "Cancel (${remaining}s)" else "Cancel",
                style = AppFontStyles.scaledSen(18f, FontWeight.SemiBold).copy(
                    color = Color.White,
                    textAlign = TextAlign.Center,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.align(Alignment.CenterStart),
            ) {
                PaylinkSpinner()
                Spacer(modifier = Modifier.weight(1f, fill = false))
            }
        }
    }
}

/**
 * One-shot checkmark celebration sheet: plays the success Lottie once, no
 * button, then fires [onFinished]. Shared by link **creation** ("Link ready",
 * auto-advancing to the share result) and the paylink **claim** ("Money
 * received", closing the modal). A 3.5s fallback covers the case where the
 * Lottie completion never fires (e.g. a missing asset).
 */
@Composable
fun PaylinkLinkReadySheet(
    /** Sheet caption. The claim flow passes "Money received". */
    title: String = "Link ready",
    onFinished: () -> Unit,
) {
    // One-shot guard so onFinished fires at most once — the Lottie completion
    // and the 3.5s fallback race to call it.
    var didFinish by remember { mutableStateOf(false) }

    fun finishOnce() {
        if (didFinish) return
        didFinish = true
        onFinished()
    }

    LaunchedEffect(Unit) {
        delay(3500)
        finishOnce()
    }

    PaylinkAnimationSheet(
        title = title,
        animationRes = PaylinkAnimation.success,
        loopMode = PaylinkLottieLoop.PlayOnce,
        onFinished = { finishOnce() },
        // The success Lottie bakes in its own rounded card and is canvas-
        // trimmed to it, so it fills the frame like the proving one.
        contentFillsFrame = true,
    ) {
        // No footer.
    }
}
