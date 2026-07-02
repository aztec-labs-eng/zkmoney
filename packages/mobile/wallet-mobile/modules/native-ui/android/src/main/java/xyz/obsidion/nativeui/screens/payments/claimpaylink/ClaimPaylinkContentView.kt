package xyz.obsidion.nativeui.screens.payments.claimpaylink

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.SheetSurface
import xyz.obsidion.nativeui.components.liquidGlassCapsule
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaylinkLinkReadySheet
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaylinkProvingSheet
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaylinkSpinner
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFontStyles
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Kotlin port of ios/Screens/Payments/ClaimPaylink/ClaimPaylinkContentView.swift.
 *
 * Claim flow: the manual URL-paste screen (`input`, full-screen Aurora), the
 * parsed confirmation / inline error floating sheet (`confirm` / `error`),
 * the proving sheet (`claiming` / `cleaning-up`), and the one-shot "Money
 * received" celebration (`success`).
 */
@Composable
fun ClaimPaylinkContentView(
    viewModel: ClaimPaylinkViewModel,
    onBack: (() -> Unit)? = null,
    onUrlPasted: ((String) -> Unit)? = null,
    onClaimDirect: (() -> Unit)? = null,
    onClaimCached: (() -> Unit)? = null,
    onClaimWithApple: (() -> Unit)? = null,
    onClaimWithGoogle: (() -> Unit)? = null,
    onCancelClaim: (() -> Unit)? = null,
    onDone: (() -> Unit)? = null,
    onRetry: (() -> Unit)? = null,
) {
    // Pattern matching `NewPaymentContentView` / `ContactsView` — gate on
    // `viewModel.visible` with no `ModalContainerView` wrapper so the screen
    // uses the same `AuroraBackground` as the rest of the app.
    if (!viewModel.visible) return

    val keyboard = LocalSoftwareKeyboardController.current
    var urlText by remember { mutableStateOf("") }

    /**
     * Email/ZK links can't be claimed with a single tap (OAuth + proving is
     * required), so the confirm sheet's "Accept" reveals an Apple/Google
     * choice for those flavors instead of claiming immediately.
     */
    var showingProviders by remember { mutableStateOf(false) }

    // Clear focus on any step transition, and reset the provider reveal
    // whenever we leave the confirm step so a fresh confirm starts collapsed.
    LaunchedEffect(viewModel.step) {
        keyboard?.hide()
        if (viewModel.step != "confirm") showingProviders = false
    }

    Box(modifier = Modifier.fillMaxSize()) {
        when (viewModel.step) {
            "confirm", "error" -> {
                // The parsed confirmation (Close/Accept) and an inline claim
                // error both live in the floating bottom sheet over a dimmed
                // scrim (Home shows through), matching Figma 8155-6506.
                ConfirmOverlay(
                    viewModel = viewModel,
                    showingProviders = showingProviders,
                    onShowingProvidersChange = { showingProviders = it },
                    onBack = onBack,
                    onClaimDirect = onClaimDirect,
                    onClaimCached = onClaimCached,
                    onClaimWithApple = onClaimWithApple,
                    onClaimWithGoogle = onClaimWithGoogle,
                    onRetry = onRetry,
                )
            }
            "claiming", "cleaning-up" -> {
                // Claim in flight: reuses the send flow's PaylinkProvingSheet.
                AnimatedVisibility(visible = true, enter = fadeIn(tween(250)), exit = fadeOut(tween(250))) {
                    PaylinkProvingSheet(
                        title = "Claiming...",
                        paused = viewModel.signing,
                        cancelAccessibilityId = "paylink-cancel-during-claiming",
                        onCancel = { onCancelClaim?.invoke() },
                    )
                }
            }
            "success" -> {
                // One-shot "Money received" checkmark (Figma 8233-8023);
                // auto-closes the modal when done.
                PaylinkLinkReadySheet(title = "Money received", onFinished = { onDone?.invoke() })
            }
            else -> {
                // `input` — the manual URL-paste screen (full-screen Aurora).
                InputStep(
                    viewModel = viewModel,
                    urlText = urlText,
                    onUrlTextChange = { newValue ->
                        var trimmed = newValue.trim()
                        // Fix auto-prepending https:// to pasted URLs.
                        while (trimmed.startsWith("https://https://")) {
                            trimmed = trimmed.removePrefix("https://")
                        }
                        // Auto-add https:// if the user pastes without it.
                        if (trimmed.startsWith("claim.zk.money") || trimmed.startsWith("claim.")) {
                            trimmed = "https://$trimmed"
                        }
                        urlText = trimmed
                        if (trimmed.startsWith("https://") && trimmed.length > 30) {
                            onUrlPasted?.invoke(trimmed)
                        }
                    },
                    onBack = {
                        keyboard?.hide()
                        onBack?.invoke()
                    },
                )
            }
        }
    }
}

// MARK: - Input Step

@Composable
private fun InputStep(
    viewModel: ClaimPaylinkViewModel,
    urlText: String,
    onUrlTextChange: (String) -> Unit,
    onBack: () -> Unit,
) {
    Box(modifier = Modifier.fillMaxSize()) {
        AuroraBackground()

        Column(
            verticalArrangement = Arrangement.spacedBy(20.dp),
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp)
                .padding(top = 100.dp, bottom = 48.dp),
        ) {
            // URL input field
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                BasicText(
                    text = "Payment link",
                    style = AppTypography.appCaptionMedium.copy(color = AppTheme.secondaryText),
                )

                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .liquidGlassCapsule(
                            fallbackColor = Color.White.copy(alpha = 0.03f),
                            shadowColor = Color.Black.copy(alpha = 0.1f),
                            shadowRadius = 5.5.dp,
                        )
                        .height(44.dp)
                        .padding(horizontal = 16.dp),
                ) {
                    IconShape(
                        path = IconShapes::linkIconShapePath,
                        tint = AppTheme.secondaryText,
                        modifier = Modifier.size(14.dp),
                    )

                    // Overlay-style placeholder (same trick as the search bar
                    // on NewPaymentContentView) so it renders legibly in the
                    // dark color scheme.
                    Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                        if (urlText.isEmpty()) {
                            BasicText(
                                text = "Paste payment link here",
                                style = AppTypography.appBodyMedium.copy(color = AppTheme.secondaryText),
                            )
                        }
                        BasicTextField(
                            value = urlText,
                            onValueChange = onUrlTextChange,
                            singleLine = true,
                            textStyle = AppTypography.appBodyMedium.copy(color = Color.White),
                            cursorBrush = SolidColor(AppTheme.purpleAccent),
                            keyboardOptions = KeyboardOptions(
                                capitalization = KeyboardCapitalization.None,
                                autoCorrectEnabled = false,
                            ),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }

                    if (urlText.isNotEmpty()) {
                        SFSymbol(
                            name = "xmark.circle.fill",
                            tint = Color.White.copy(alpha = 0.5f),
                            fontSize = 14.sp,
                            modifier = Modifier.scaleClickable { onUrlTextChange("") },
                        )
                    }
                }
            }

            // Parse error
            if (viewModel.errorMessage.isNotEmpty() && viewModel.parsedAmount.isEmpty()) {
                BasicText(
                    text = viewModel.errorMessage,
                    style = AppTypography.appBodySmall.copy(color = Color.Red.copy(alpha = 0.9f)),
                    modifier = Modifier.padding(horizontal = 4.dp),
                )
            }
        }

        Box(modifier = Modifier.align(Alignment.TopCenter).fillMaxWidth()) {
            AuroraTopBarBackdrop(maskFadeStart = 0.5f, modifier = Modifier.matchParentSize())
            ScreenNavBar(
                title = "Claim Payment Link",
                onLeading = onBack,
                modifier = Modifier.padding(horizontal = 16.dp),
            )
        }
    }
}

// MARK: - Confirm Step (Figma 8155-6506)

/**
 * Floating bottom-sheet confirmation shown once a link is parsed (deeplink or
 * manual paste). The dimmed scrim lets Home show through; the card carries the
 * amount, "Sent from", date + Pending status, and the Close / Accept actions.
 */
@Composable
private fun ConfirmOverlay(
    viewModel: ClaimPaylinkViewModel,
    showingProviders: Boolean,
    onShowingProvidersChange: (Boolean) -> Unit,
    onBack: (() -> Unit)?,
    onClaimDirect: (() -> Unit)?,
    onClaimCached: (() -> Unit)?,
    onClaimWithApple: (() -> Unit)?,
    onClaimWithGoogle: (() -> Unit)?,
    onRetry: (() -> Unit)?,
) {
    Box(modifier = Modifier.fillMaxSize()) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.6f))
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                ) { onBack?.invoke() },
        )

        Column(modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth()) {
            SheetSurface(
                modifier = Modifier
                    .padding(horizontal = 24.dp)
                    .padding(bottom = 24.dp),
            ) {
                Column(
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(24.dp),
                ) {
                    ConfirmHeader(
                        showingProviders = showingProviders,
                        onCollapseProviders = { onShowingProvidersChange(false) },
                        onBack = onBack,
                    )

                    if (viewModel.step == "error") {
                        // A claim that failed mid-prove — surface it inline in
                        // the sheet (Retry / Close) instead of a full-screen
                        // error page.
                        ClaimErrorBody(viewModel.errorMessage, onBack, onRetry)
                    } else if (viewModel.errorMessage.isNotEmpty()) {
                        // A deeplink whose parse failed surfaces the error
                        // inline rather than dumping the user back to the
                        // URL-paste field they never used.
                        ConfirmErrorBody(viewModel.errorMessage, onBack)
                    } else if (viewModel.parsedAmount.isEmpty()) {
                        // Deeplink shell while the link parses (fetch + decrypt).
                        ConfirmLoadingBody()
                    } else {
                        ConfirmReadyBody(
                            viewModel = viewModel,
                            showingProviders = showingProviders,
                            onAccept = {
                                if (viewModel.hasCachedProof && viewModel.cachedEmail.isNotEmpty()) {
                                    onClaimCached?.invoke()
                                } else if (viewModel.parsedType == "Direct") {
                                    onClaimDirect?.invoke()
                                } else {
                                    // Email/ZK links need OAuth + proving —
                                    // reveal the provider choice.
                                    onShowingProvidersChange(true)
                                }
                            },
                            onBack = onBack,
                            onClaimWithApple = onClaimWithApple,
                            onClaimWithGoogle = onClaimWithGoogle,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ConfirmHeader(
    showingProviders: Boolean,
    onCollapseProviders: () -> Unit,
    onBack: (() -> Unit)?,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .height(40.dp),
    ) {
        GlassCircleButton(onClick = {
            if (showingProviders) onCollapseProviders() else onBack?.invoke()
        }) {
            IconShape(
                path = IconShapes::backArrowShapePath,
                tint = Color.White,
                modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
            )
        }
        Spacer(modifier = Modifier.weight(1f))
    }
}

@Composable
private fun ConfirmReadyBody(
    viewModel: ClaimPaylinkViewModel,
    showingProviders: Boolean,
    onAccept: () -> Unit,
    onBack: (() -> Unit)?,
    onClaimWithApple: (() -> Unit)?,
    onClaimWithGoogle: (() -> Unit)?,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            GoldStatusPill("Owes you")
            BasicText(
                text = "$${viewModel.parsedAmount}",
                style = AppFontStyles.scaledSen(50f, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
            )

            // Title + subtitle (Figma 8296-8419 / 8296-8607). The subtitle
            // adapts: Close/Accept frames it as accepting money; the provider
            // reveal frames it as identity verification.
            Column(
                verticalArrangement = Arrangement.spacedBy(8.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                BasicText(
                    text = "Claim your payment",
                    style = AppFontStyles.scaledSen(24f, FontWeight.Bold).copy(
                        color = AppTheme.primaryText,
                        textAlign = TextAlign.Center,
                    ),
                )
                BasicText(
                    text = if (showingProviders) {
                        "Verify your identity to receive funds securely to your account."
                    } else {
                        "Accept to receive money in your account"
                    },
                    style = AppFontStyles.scaledSen(15f).copy(
                        color = AppTheme.secondaryText,
                        textAlign = TextAlign.Center,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }

        SentFromCard(viewModel.counterparty)
        DetailsCard()

        if (showingProviders) {
            ProviderSection(onClaimWithApple, onClaimWithGoogle)
        } else {
            ConfirmButtonRow(onBack, onAccept)
        }
    }
}

@Composable
private fun ConfirmLoadingBody() {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 40.dp),
    ) {
        // iOS uses a system ProgressView; the shared paylink spinner (scaled
        // ~1.3x like the iOS scaleEffect) stands in on Android.
        PaylinkSpinner(size = 26.dp, modifier = Modifier.scale(1.0f))
        BasicText(
            text = "Loading payment link…",
            style = AppFontStyles.scaledSen(14f).copy(color = AppTheme.secondaryText),
        )
    }
}

@Composable
private fun ConfirmErrorBody(errorMessage: String, onBack: (() -> Unit)?) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp),
    ) {
        WarningGlyph()
        BasicText(
            text = errorMessage,
            style = AppFontStyles.scaledSen(14f).copy(
                color = AppTheme.secondaryText,
                textAlign = TextAlign.Center,
            ),
        )
        GlassCapsuleButton(
            title = "Close",
            onClick = { onBack?.invoke() },
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** Gold "Owes you" pill — gold@3% capsule + clock glyph. */
@Composable
private fun GoldStatusPill(text: String) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .clip(CircleShape)
            .background(AppTheme.accentGold.copy(alpha = 0.03f))
            .padding(horizontal = 8.dp, vertical = 2.dp),
    ) {
        BasicText(
            text = text,
            style = AppTypography.appMicro.copy(color = AppTheme.accentGold),
        )
        IconShape(
            path = IconShapes::clockIconShapePath,
            tint = AppTheme.accentGold,
            evenOdd = true,
            modifier = Modifier.size(12.dp),
        )
    }
}

@Composable
private fun SentFromCard(counterparty: String) {
    val shape = RoundedCornerShape(16.dp)
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(AppTheme.cardSurface)
            .border(1.5.dp, AppTheme.purpleCyanGradient, shape)
            .padding(24.dp),
    ) {
        BasicText(
            text = "Sent from",
            style = AppFontStyles.scaledSen(14f, FontWeight.Bold).copy(color = AppTheme.primaryText),
        )
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = counterparty.ifEmpty { "Someone" },
            style = AppFontStyles.scaledSen(14f, FontWeight.Medium).copy(color = AppTheme.primaryText),
            maxLines = 1,
            // SwiftUI truncates in the middle; Compose only supports tail ellipsis.
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun DetailsCard() {
    val shape = RoundedCornerShape(16.dp)
    val dateText = "Today, " + SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date())

    Column(
        verticalArrangement = Arrangement.spacedBy(20.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(AppTheme.cardSurface)
            .border(1.dp, Color.White.copy(alpha = 0.1f), shape)
            .padding(24.dp),
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            BasicText(
                text = "Date",
                style = AppFontStyles.scaledSen(14f).copy(color = AppTheme.secondaryText),
            )
            Spacer(modifier = Modifier.weight(1f))
            BasicText(
                text = dateText,
                style = AppFontStyles.scaledSen(14f, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
            )
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(Color.White.copy(alpha = 0.1f)),
        )

        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            BasicText(
                text = "Status",
                style = AppFontStyles.scaledSen(14f).copy(color = AppTheme.secondaryText),
            )
            Spacer(modifier = Modifier.weight(1f))
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(AppTheme.accentGold),
                )
                BasicText(
                    text = "Pending",
                    style = AppFontStyles.scaledSen(14f, FontWeight.SemiBold).copy(color = AppTheme.accentGold),
                )
            }
        }
    }
}

/**
 * Close (glass) + Accept (gradient). Close simply dismisses the sheet via
 * `onBack` — closing a link isn't remembered, so opening the same deeplink
 * again re-presents it.
 */
@Composable
private fun ConfirmButtonRow(onBack: (() -> Unit)?, onAccept: () -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        GlassCapsuleButton(
            title = "Close",
            onClick = { onBack?.invoke() },
            modifier = Modifier.weight(1f),
        )
        GradientCapsuleButton(
            title = "Accept",
            onClick = onAccept,
            modifier = Modifier.weight(1f),
        )
    }
}

/**
 * Apple/Google choice for email/ZK links, revealed when Accept is tapped
 * (Figma 8296-8607). Both are gradient capsules: Google on top (with the
 * multicolor Google mark), an "or" divider, then Apple.
 */
@Composable
private fun ProviderSection(
    onClaimWithApple: (() -> Unit)?,
    onClaimWithGoogle: (() -> Unit)?,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 22.dp),
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .height(56.dp)
                .clip(CircleShape)
                .background(AppTheme.purpleCyanGradient)
                .border(1.dp, Color(0xFF2A2A2A), CircleShape)
                .scaleClickable { onClaimWithGoogle?.invoke() }
                .padding(horizontal = 16.dp),
        ) {
            Spacer(modifier = Modifier.weight(1f))
            Image(
                painter = painterResource(R.drawable.google_logo),
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier.size(20.dp),
            )
            BasicText(
                text = "Claim with Google",
                style = AppFontStyles.scaledSen(18f, FontWeight.SemiBold).copy(color = Color.White),
            )
            Spacer(modifier = Modifier.weight(1f))
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(24.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .height(1.dp)
                    .background(Color(0xFF2A2A2A)),
            )
            BasicText(
                text = "or",
                style = AppFontStyles.scaledSen(14f, FontWeight.Medium).copy(color = AppTheme.secondaryText),
            )
            Box(
                modifier = Modifier
                    .weight(1f)
                    .height(1.dp)
                    .background(Color(0xFF2A2A2A)),
            )
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .height(56.dp)
                .clip(CircleShape)
                .background(AppTheme.purpleCyanGradient)
                .border(1.dp, Color(0xFF2A2A2A), CircleShape)
                .scaleClickable { onClaimWithApple?.invoke() }
                .padding(horizontal = 16.dp),
        ) {
            Spacer(modifier = Modifier.weight(1f))
            // TODO(asset: apple-logo) — iOS uses the SF Symbol "apple.logo",
            // which has no Android counterpart; text-only label for now.
            BasicText(
                text = "Claim with Apple",
                style = AppFontStyles.scaledSen(18f, FontWeight.SemiBold).copy(color = Color.White),
            )
            Spacer(modifier = Modifier.weight(1f))
        }
    }
}

// MARK: - Claim-error body

/**
 * Inline claim-failure body for the `error` step: the message plus Retry
 * (gradient) / Close (glass), so a failed claim stays in this floating sheet
 * instead of a full-screen error page.
 */
@Composable
private fun ClaimErrorBody(
    errorMessage: String,
    onBack: (() -> Unit)?,
    onRetry: (() -> Unit)?,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp),
    ) {
        WarningGlyph()
        BasicText(
            text = errorMessage.ifEmpty { "Claim failed" },
            style = AppFontStyles.scaledSen(14f).copy(
                color = AppTheme.secondaryText,
                textAlign = TextAlign.Center,
            ),
        )
        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            GlassCapsuleButton(
                title = "Close",
                onClick = { onBack?.invoke() },
                modifier = Modifier.weight(1f),
            )
            GradientCapsuleButton(
                title = "Retry",
                onClick = { onRetry?.invoke() },
                modifier = Modifier.weight(1f),
            )
        }
    }
}

/** iOS `exclamationmark.triangle.fill` (orange, 40pt) placeholder glyph. */
@Composable
private fun WarningGlyph() {
    // TODO(sf-symbol: exclamationmark.triangle.fill) — text placeholder per
    // the SFSymbols mapping precedent.
    SFSymbol(
        name = "exclamationmark.triangle.fill",
        tint = Color(0xFFFF9500),
        fontSize = 40.sp,
    )
}

// MARK: - Capsule buttons

@Composable
private fun GlassCapsuleButton(title: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .height(56.dp)
            .clip(CircleShape)
            .background(Color.White.copy(alpha = 0.1f))
            .border(1.dp, Color.White.copy(alpha = 0.1f), CircleShape)
            .scaleClickable(onClick = onClick),
    ) {
        BasicText(
            text = title,
            style = AppFontStyles.scaledSen(18f, FontWeight.SemiBold).copy(color = Color.White),
        )
    }
}

@Composable
private fun GradientCapsuleButton(title: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .height(56.dp)
            .clip(CircleShape)
            .background(AppTheme.purpleCyanGradient)
            .scaleClickable(onClick = onClick),
    ) {
        BasicText(
            text = title,
            style = AppFontStyles.scaledSen(18f, FontWeight.SemiBold).copy(color = Color.White),
        )
    }
}
