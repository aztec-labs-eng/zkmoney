package xyz.obsidion.nativeui.screens.withdrawals

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.ChevronRight
import xyz.obsidion.nativeui.components.ModalContainerView
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Withdrawals/OnchainWithdrawContentView.swift —
 * recipient picker (frame 02) + address form (03/04).
 *
 * `Recent` (Figma 7458-8318): an intro "Paste or type an address" card →
 * `Form`, the recent NAMED wallets list (tap → straight to amount), an "or"
 * divider, and a "Connect your mobile wallet" card → the wallet picker (frame
 * 05, emitted via onConnectWallet).
 *
 * `Form` (Figma 7585-8932 / 7585-9344): "Paste or type an address" — a
 * "Wallet name" field + an "Address" field (QR + paste affordances) + Back /
 * Continue. NO amount (amount moves to the dedicated WithdrawFunds amount step)
 * and NO network/eta rows. Continue → onSubmit(address, alias, provenance).
 */

data class OnchainWithdrawRecentWallet(
    val id: String,
    val address: String,
    val alias: String,
    val imageUrl: String?,
    val provenance: String,
)

private enum class OnchainWithdrawMode { Recent, Form }

@Composable
fun OnchainWithdrawContentView(
    viewModel: OnchainWithdrawViewModel,
    onBack: (() -> Unit)? = null,
    /** (address, alias/walletName, provenance) — amount is collected on the
     * next (WithdrawFunds) screen. */
    onSubmit: ((address: String, alias: String, provenance: String) -> Unit)? = null,
    /** "Connect your mobile wallet" card tap → opens the wallet picker (frame 05). */
    onConnectWallet: (() -> Unit)? = null,
) {
    var mode by remember { mutableStateOf(OnchainWithdrawMode.Recent) }
    var addressText by remember { mutableStateOf("") }
    var aliasText by remember { mutableStateOf("") }
    var provenance by remember { mutableStateOf("saved-recipient") }

    val keyboard = LocalSoftwareKeyboardController.current
    val addressFocus = remember { FocusRequester() }
    val aliasFocus = remember { FocusRequester() }
    // Which field wants focus once the form is composed (mirrors FocusState).
    var pendingFocus by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    val canSubmit = validateOnchainAddress(addressText) == null

    fun applyFormPrefill(address: String, alias: String, prefillProvenance: String) {
        addressText = address
        aliasText = alias
        provenance = prefillProvenance.ifEmpty { "saved-recipient" }
        mode = OnchainWithdrawMode.Form
        pendingFocus = if (address.isEmpty()) "address" else null
    }

    fun resetToRecent() {
        mode = OnchainWithdrawMode.Recent
        addressText = ""
        aliasText = ""
        provenance = "saved-recipient"
        pendingFocus = null
        keyboard?.hide()
    }

    // Mirrors both the iOS `.onAppear` fallback and `.onChange(visible)` /
    // `.onChange(startMode)`: land in Form (with prefill) whenever the screen
    // is visible and startMode requests the form.
    LaunchedEffect(viewModel.visible, viewModel.startMode) {
        if (viewModel.visible) {
            if (viewModel.startMode == "form") {
                applyFormPrefill(
                    address = viewModel.prefillAddress,
                    alias = viewModel.prefillAlias,
                    prefillProvenance = viewModel.prefillProvenance,
                )
            } else if (mode == OnchainWithdrawMode.Recent) {
                resetToRecent()
            }
        }
    }

    fun dismiss(animateOut: () -> Unit) {
        keyboard?.hide()
        animateOut()
        scope.launch {
            delay(350)
            onBack?.invoke()
        }
    }

    fun handleLeading(animateOut: () -> Unit) {
        // From the form: if we got here via the picker (startMode "recent"),
        // back returns to the picker; otherwise (direct form entry) it pops out.
        if (mode == OnchainWithdrawMode.Form && viewModel.startMode == "recent") {
            mode = OnchainWithdrawMode.Recent
            keyboard?.hide()
        } else {
            dismiss(animateOut)
        }
    }

    ModalContainerView(isVisible = viewModel.visible) { animateOut ->
        Box(modifier = Modifier.fillMaxSize()) {
            AuroraBackground()

            Column(modifier = Modifier.fillMaxSize()) {
                ScreenNavBar(
                    title = if (mode == OnchainWithdrawMode.Form) {
                        "Paste or type\nan address"
                    } else {
                        "Send to an\nEthereum address"
                    },
                    onLeading = { handleLeading(animateOut) },
                    trailing = { HelpButton() },
                    modifier = Modifier.padding(horizontal = 16.dp),
                )

                // The mode flip renders as a nav-style horizontal push —
                // recent exits/enters from the leading edge, form from the
                // trailing edge — matching the iOS paired move transitions.
                AnimatedContent(
                    targetState = mode,
                    transitionSpec = {
                        if (targetState == OnchainWithdrawMode.Form) {
                            (slideInHorizontally { it } + fadeIn())
                                .togetherWith(slideOutHorizontally { -it } + fadeOut())
                        } else {
                            (slideInHorizontally { -it } + fadeIn())
                                .togetherWith(slideOutHorizontally { it } + fadeOut())
                        }
                    },
                    label = "onchainWithdrawMode",
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 24.dp)
                        .padding(top = 32.dp, bottom = 24.dp),
                ) { currentMode ->
                    when (currentMode) {
                        OnchainWithdrawMode.Recent -> RecentView(
                            recentWallets = viewModel.recentWallets,
                            onNewWallet = {
                                addressText = ""
                                aliasText = ""
                                provenance = "saved-recipient"
                                mode = OnchainWithdrawMode.Form
                                pendingFocus = "address"
                            },
                            onSelectRecent = { wallet ->
                                // A recent wallet is fully specified — skip the
                                // form, advance straight to the amount step.
                                keyboard?.hide()
                                onSubmit?.invoke(wallet.address, wallet.alias, wallet.provenance)
                            },
                            onConnectWallet = { onConnectWallet?.invoke() },
                        )
                        OnchainWithdrawMode.Form -> FormView(
                            addressText = addressText,
                            aliasText = aliasText,
                            onAddressChange = { addressText = it },
                            onAliasChange = { value ->
                                aliasText = if (value.length > 32) value.take(32) else value
                            },
                            addressFocus = addressFocus,
                            aliasFocus = aliasFocus,
                            pendingFocus = pendingFocus,
                            onPendingFocusConsumed = { pendingFocus = null },
                            canSubmit = canSubmit,
                            onBackTap = { handleLeading(animateOut) },
                            onSubmitTap = {
                                if (canSubmit) {
                                    keyboard?.hide()
                                    onSubmit?.invoke(
                                        addressText.trim(),
                                        aliasText.trim(),
                                        provenance,
                                    )
                                }
                            },
                        )
                    }
                }
            }
        }
    }
}

// MARK: - Nav-bar help button

@Composable
private fun HelpButton() {
    // TODO(asset: icon-question-line) — iOS uses the SVG-only imageset
    // `icon-question-line`; no PNG exists to copy, so render a "?" glyph
    // placeholder inside the same glass circle.
    xyz.obsidion.nativeui.components.GlassCircleButton(onClick = {}) {
        BasicText(
            text = "?",
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 18.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color.White,
            ),
        )
    }
}

// MARK: - Recent / picker (frame 02)

@Composable
private fun RecentView(
    recentWallets: List<OnchainWithdrawRecentWallet>,
    onNewWallet: () -> Unit,
    onSelectRecent: (OnchainWithdrawRecentWallet) -> Unit,
    onConnectWallet: () -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
    ) {
        MethodCard(
            icon = { EthLineIconPlaceholder() },
            title = "Paste or type an address",
            subtitle = "From clipboard, QR code, or type manually",
            action = onNewWallet,
        )

        if (recentWallets.isNotEmpty()) {
            RecentWalletsCard(recentWallets, onSelectRecent)
        }

        OrDivider()

        MethodCard(
            icon = { MobileDownloadIconPlaceholder() },
            title = "Connect your mobile wallet",
            subtitle = "Use WalletConnect, Rainbow, or MetaMask",
            action = onConnectWallet,
        )
    }
}

@Composable
private fun MethodCard(
    icon: @Composable () -> Unit,
    title: String,
    subtitle: String,
    action: () -> Unit,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Color.White.copy(alpha = 0.05f))
            .scaleClickable(onClick = action)
            .padding(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(48.dp)
                .clip(CircleShape)
                .background(AppTheme.purpleCyanGradient),
            contentAlignment = Alignment.Center,
        ) {
            icon()
        }

        Column(
            verticalArrangement = Arrangement.spacedBy(2.dp),
            modifier = Modifier.weight(1f),
        ) {
            BasicText(
                text = title,
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = AppTheme.primaryText,
                ),
            )
            BasicText(
                text = subtitle,
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Normal,
                    color = AppTheme.secondaryText,
                ),
            )
        }

        ChevronRight()
    }
}

@Composable
private fun RecentWalletsCard(
    wallets: List<OnchainWithdrawRecentWallet>,
    onSelect: (OnchainWithdrawRecentWallet) -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Color.White.copy(alpha = 0.05f))
            .padding(12.dp),
    ) {
        for (wallet in wallets) {
            RecentRow(wallet, modifier = Modifier.scaleClickable { onSelect(wallet) })
        }
    }
}

@Composable
private fun RecentRow(wallet: OnchainWithdrawRecentWallet, modifier: Modifier = Modifier) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp),
    ) {
        Box(
            modifier = Modifier
                .size(44.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.03f)),
            contentAlignment = Alignment.Center,
        ) {
            WalletLineIconPlaceholder(size = 20.dp)
        }

        Column(
            verticalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.weight(1f),
        ) {
            BasicText(
                text = wallet.alias.ifEmpty { "External Wallet" },
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Medium,
                    color = Color.White,
                ),
                maxLines = 1,
            )
            BasicText(
                text = highlightedAddress(wallet.address),
                style = TextStyle(fontSize = 12.sp),
                maxLines = 1,
            )
        }

        ChevronRight()
    }
}

@Composable
private fun OrDivider() {
    Row(
        horizontalArrangement = Arrangement.spacedBy(24.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(
            modifier = Modifier
                .weight(1f)
                .height(1.dp)
                .background(Color.White.copy(alpha = 0.1f)),
        )
        BasicText(
            text = "or",
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                color = AppTheme.secondaryText,
            ),
        )
        Box(
            modifier = Modifier
                .weight(1f)
                .height(1.dp)
                .background(Color.White.copy(alpha = 0.1f)),
        )
    }
}

// MARK: - Form (frames 03 / 04)

@Composable
private fun FormView(
    addressText: String,
    aliasText: String,
    onAddressChange: (String) -> Unit,
    onAliasChange: (String) -> Unit,
    addressFocus: FocusRequester,
    aliasFocus: FocusRequester,
    pendingFocus: String?,
    onPendingFocusConsumed: () -> Unit,
    canSubmit: Boolean,
    onBackTap: () -> Unit,
    onSubmitTap: () -> Unit,
) {
    val clipboard = LocalClipboardManager.current

    LaunchedEffect(pendingFocus) {
        if (pendingFocus != null) {
            // Let the slide-in play before summoning the keyboard.
            delay(250)
            runCatching {
                when (pendingFocus) {
                    "address" -> addressFocus.requestFocus()
                    "alias" -> aliasFocus.requestFocus()
                }
            }
            onPendingFocusConsumed()
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
            FormField(label = "Wallet name") {
                FormTextField(
                    value = aliasText,
                    onValueChange = onAliasChange,
                    placeholder = "Name the wallet",
                    focusRequester = aliasFocus,
                    modifier = Modifier.weight(1f),
                )
            }

            FormField(label = "Address") {
                FormTextField(
                    value = addressText,
                    onValueChange = onAddressChange,
                    placeholder = "Enter or paste address",
                    focusRequester = addressFocus,
                    keyboardType = KeyboardType.Ascii,
                    modifier = Modifier.weight(1f),
                )

                if (addressText.isNotEmpty()) {
                    SFSymbol(
                        name = "xmark.circle.fill",
                        tint = Color.White.copy(alpha = 0.4f),
                        fontSize = 16.sp,
                        modifier = Modifier.scaleClickable { onAddressChange("") },
                    )
                }

                // QR scan is shown per Figma; an on-device scanner is not
                // wired yet (deferred) — rendered as decoration so it isn't a
                // dead button. TODO(asset: icon-qr-scan-line is SVG-only; the
                // traced scan shape is the closest bundled glyph.)
                IconShape(
                    path = IconShapes::scanIconShapePath,
                    tint = AppTheme.secondaryText,
                    modifier = Modifier.size(24.dp),
                )

                FileCopyIconPlaceholder(
                    modifier = Modifier.scaleClickable {
                        val pasted = clipboard.getText()?.text?.trim().orEmpty()
                        if (pasted.isNotEmpty()) onAddressChange(pasted)
                    },
                )
            }
        }

        Spacer(modifier = Modifier.weight(1f))

        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            // Back — glass capsule.
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(CircleShape)
                    .background(Color.White.copy(alpha = 0.1f))
                    .scaleClickable(onClick = onBackTap)
                    .padding(vertical = 16.dp),
                contentAlignment = Alignment.Center,
            ) {
                BasicText(
                    text = "Back",
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Color.White,
                    ),
                )
            }

            // Continue — gradient capsule, dimmed until the address validates.
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(CircleShape)
                    .background(AppTheme.purpleCyanGradient, alpha = if (canSubmit) 1f else 0.3f)
                    .scaleClickable(enabled = canSubmit, onClick = onSubmitTap)
                    .padding(vertical = 16.dp),
                contentAlignment = Alignment.Center,
            ) {
                BasicText(
                    text = "Continue",
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Color.White.copy(alpha = if (canSubmit) 1f else 0.5f),
                    ),
                )
            }
        }
    }
}

@Composable
private fun FormField(
    label: String,
    content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        BasicText(
            text = label,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                color = AppTheme.secondaryText,
            ),
        )
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(Color.White.copy(alpha = 0.05f))
                .padding(12.dp),
            content = content,
        )
    }
}

@Composable
private fun FormTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    focusRequester: FocusRequester,
    keyboardType: KeyboardType = KeyboardType.Text,
    modifier: Modifier = Modifier,
) {
    val textStyle = TextStyle(
        fontFamily = AppFonts.sen,
        fontSize = 14.sp,
        fontWeight = FontWeight.Medium,
        color = Color.White,
    )
    Box(modifier = modifier, contentAlignment = Alignment.CenterStart) {
        if (value.isEmpty()) {
            BasicText(
                text = placeholder,
                style = textStyle.copy(color = AppTheme.secondaryText),
            )
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = textStyle,
            cursorBrush = SolidColor(AppTheme.purpleAccent),
            keyboardOptions = KeyboardOptions(
                keyboardType = keyboardType,
                autoCorrectEnabled = false,
            ),
            modifier = Modifier
                .fillMaxWidth()
                .focusRequester(focusRequester),
        )
    }
}

// MARK: - SVG-only icon placeholders
//
// The iOS imagesets `icon-eth-line`, `icon-mobile-download-line`,
// `icon-wallet-line`, and `icon-file-copy-fill` ship only SVGs (no PNG to copy
// into drawable-*). Each placeholder below approximates the glyph in Canvas.
// TODO(assets): replace with traced IconShapes paths when the SVGs get ported.

@Composable
private fun EthLineIconPlaceholder(size: androidx.compose.ui.unit.Dp = 24.dp) {
    androidx.compose.foundation.Canvas(modifier = Modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        // Classic ETH diamond: upper + lower triangles with a small gap.
        val upper = Path().apply {
            moveTo(w * 0.5f, h * 0.05f)
            lineTo(w * 0.88f, h * 0.55f)
            lineTo(w * 0.5f, h * 0.72f)
            lineTo(w * 0.12f, h * 0.55f)
            close()
        }
        val lower = Path().apply {
            moveTo(w * 0.5f, h * 0.80f)
            lineTo(w * 0.85f, h * 0.62f)
            lineTo(w * 0.5f, h * 0.98f)
            lineTo(w * 0.15f, h * 0.62f)
            close()
        }
        drawPath(upper, Color.White, style = Stroke(width = w * 0.07f))
        drawPath(lower, Color.White, style = Stroke(width = w * 0.07f))
    }
}

@Composable
private fun MobileDownloadIconPlaceholder(size: androidx.compose.ui.unit.Dp = 24.dp) {
    androidx.compose.foundation.Canvas(modifier = Modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val stroke = Stroke(width = w * 0.07f)
        // Phone outline.
        drawRoundRect(
            color = Color.White,
            topLeft = Offset(w * 0.22f, h * 0.05f),
            size = Size(w * 0.56f, h * 0.9f),
            cornerRadius = CornerRadius(w * 0.1f, w * 0.1f),
            style = stroke,
        )
        // Down arrow inside the screen.
        drawLine(
            color = Color.White,
            start = Offset(w * 0.5f, h * 0.3f),
            end = Offset(w * 0.5f, h * 0.62f),
            strokeWidth = stroke.width,
        )
        drawLine(
            color = Color.White,
            start = Offset(w * 0.36f, h * 0.5f),
            end = Offset(w * 0.5f, h * 0.62f),
            strokeWidth = stroke.width,
        )
        drawLine(
            color = Color.White,
            start = Offset(w * 0.64f, h * 0.5f),
            end = Offset(w * 0.5f, h * 0.62f),
            strokeWidth = stroke.width,
        )
    }
}

@Composable
internal fun WalletLineIconPlaceholder(size: androidx.compose.ui.unit.Dp = 20.dp) {
    androidx.compose.foundation.Canvas(modifier = Modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val stroke = Stroke(width = w * 0.08f)
        // Wallet body.
        drawRoundRect(
            color = Color.White,
            topLeft = Offset(w * 0.05f, h * 0.2f),
            size = Size(w * 0.9f, h * 0.62f),
            cornerRadius = CornerRadius(w * 0.12f, w * 0.12f),
            style = stroke,
        )
        // Card-slot notch on the trailing edge.
        drawCircle(
            color = Color.White,
            radius = w * 0.06f,
            center = Offset(w * 0.72f, h * 0.51f),
        )
    }
}

@Composable
private fun FileCopyIconPlaceholder(modifier: Modifier = Modifier) {
    androidx.compose.foundation.Canvas(modifier = modifier.size(24.dp)) {
        val w = this.size.width
        val h = this.size.height
        // Back sheet (outline) + front sheet (filled) — copy/paste glyph.
        drawRoundRect(
            color = AppTheme.secondaryText,
            topLeft = Offset(w * 0.14f, h * 0.1f),
            size = Size(w * 0.55f, h * 0.65f),
            cornerRadius = CornerRadius(w * 0.08f, w * 0.08f),
            style = Stroke(width = w * 0.07f),
        )
        drawRoundRect(
            color = AppTheme.secondaryText,
            topLeft = Offset(w * 0.32f, h * 0.28f),
            size = Size(w * 0.55f, h * 0.65f),
            cornerRadius = CornerRadius(w * 0.08f, w * 0.08f),
        )
    }
}

// MARK: - Shared address helpers (ported from the bottom of the Swift file)

/**
 * Prefix/suffix-emphasised compact address as an [AnnotatedString] —
 * monospaced, bold white ends, dim middle.
 */
internal fun highlightedAddress(address: String): AnnotatedString {
    val display = compactAddress(address)
    return buildAnnotatedString {
        if (display.length > 8) {
            withStyle(
                SpanStyle(
                    fontFamily = FontFamily.Monospace,
                    fontWeight = FontWeight.Bold,
                    color = Color.White,
                ),
            ) { append(display.take(4)) }
            withStyle(
                SpanStyle(
                    fontFamily = FontFamily.Monospace,
                    color = AppTheme.secondaryText,
                ),
            ) { append(display.substring(4, display.length - 4)) }
            withStyle(
                SpanStyle(
                    fontFamily = FontFamily.Monospace,
                    fontWeight = FontWeight.Bold,
                    color = Color.White,
                ),
            ) { append(display.takeLast(4)) }
        } else {
            withStyle(
                SpanStyle(
                    fontFamily = FontFamily.Monospace,
                    color = AppTheme.secondaryText,
                ),
            ) { append(display) }
        }
    }
}

internal fun compactAddress(address: String): String {
    if (address.length <= 14) return address
    return "${address.take(6)}(…)${address.takeLast(6)}"
}

/** Structural 0x + 40-hex gate; null means valid (mirrors iOS validateAddress). */
internal fun validateOnchainAddress(input: String): String? {
    val trimmed = input.trim()
    if (!trimmed.startsWith("0x") || trimmed.length != 42) return "Invalid address"
    if (!trimmed.drop(2).all { it.isDigit() || it in 'a'..'f' || it in 'A'..'F' }) {
        return "Invalid address"
    }
    return null
}
