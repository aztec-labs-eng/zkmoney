package xyz.obsidion.nativeui.screens.payments.receivefrometh

import androidx.compose.animation.core.animateFloatAsState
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.AmountChipRow
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.FloatingSheet
import xyz.obsidion.nativeui.components.LiquidGlassPill
import xyz.obsidion.nativeui.components.ModalContainerView
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/ReceiveFromEth/ReceiveEthAmountContentView.swift.
 *
 * Amount-entry screen for the Receive-from-an-Ethereum-address flow (Figma
 * nodes 7585-11042 / 7585-11092). Header = the connected wallet (name +
 * address + a gradient wallet badge); a Balance/MAX row; an amount selector
 * (a small "Receive" pill over a large signless amount); a Token/Network
 * card; and a bottom bar with a "Send money" CTA + quick-amount chips.
 * Amount entry uses the platform decimal keyboard (BasicTextField), so the
 * two amount surfaces read identically.
 */
@Composable
fun ReceiveEthAmountContentView(
    viewModel: ReceiveEthAmountViewModel,
    onSendMoney: (String) -> Unit = {},
    onBack: () -> Unit = {},
) {
    var amountText by remember { mutableStateOf("") }
    var isAmountFocused by remember { mutableStateOf(false) }
    var showConfirm by remember { mutableStateOf(false) }
    val focusRequester = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current

    val amountIsValid = amountText.replace(",", ".").toDoubleOrNull()?.let { it > 0 } ?: false
    val isAwaiting = viewModel.txStatus == "awaiting_signature"

    fun dismissKeyboard() {
        focusManager.clearFocus(force = true)
    }

    fun openConfirm() {
        if (!amountIsValid || isAwaiting) return
        // Drop the keyboard so it doesn't sit behind the confirm sheet.
        dismissKeyboard()
        showConfirm = true
    }

    fun confirmSend() {
        // Re-check the guard before firing so a tap after hand-off has begun
        // can't kick off a second send (mirrors WalletDetail.submitDeposit).
        if (!amountIsValid || isAwaiting) return
        showConfirm = false
        dismissKeyboard()
        onSendMoney(amountText.replace(",", "."))
    }

    LaunchedEffect(viewModel.visible) {
        if (viewModel.visible) {
            amountText = ""
            // Wait for the slide-in before summoning the keyboard.
            delay(400)
            runCatching { focusRequester.requestFocus() }
        } else {
            showConfirm = false
            // Force the keyboard down when the screen leaves — the screens stay
            // mounted in the push/pop stack, so a lingering focus would keep the
            // keyboard up over the Receive page.
            dismissKeyboard()
        }
    }

    ModalContainerView(isVisible = viewModel.visible) { _ ->
        Box(modifier = Modifier.fillMaxSize()) {
            AuroraBackground()

            // Form. A tap on the dead space dismisses the keyboard, matching
            // every other text-entry screen.
            Column(
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                    ) { dismissKeyboard() }
                    .padding(horizontal = 24.dp)
                    .padding(top = 100.dp, bottom = 220.dp),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    BalanceRow(
                        balance = viewModel.balance,
                        onMax = {
                            walletBalanceAmount(viewModel.balance)?.let { bal ->
                                if (bal > 0) {
                                    amountText =
                                        if (bal == Math.rint(bal)) bal.toInt().toString()
                                        else bal.toString()
                                    runCatching { focusRequester.requestFocus() }
                                }
                            }
                        },
                    )
                    AmountSelectorCard(
                        amountText = amountText,
                        onAmountChange = { amountText = it },
                        focusRequester = focusRequester,
                        onFocusChanged = { isAmountFocused = it },
                        onTap = { runCatching { focusRequester.requestFocus() } },
                    )
                }
                TokenNetworkCard(currency = viewModel.currency, networkName = viewModel.networkName)
            }

            // Bottom controls (CTA + chips).
            BottomControls(
                isAwaiting = isAwaiting,
                amountIsValid = amountIsValid,
                chipsVisible = isAmountFocused,
                onSend = { openConfirm() },
                onChip = { amount ->
                    amountText = amount.toString()
                    runCatching { focusRequester.requestFocus() }
                },
                modifier = Modifier.align(Alignment.BottomCenter),
            )

            // Nav bar.
            Box(modifier = Modifier.align(Alignment.TopCenter)) {
                Box(modifier = Modifier.matchParentSize()) {
                    AuroraTopBarBackdrop(maskFadeStart = 0.5f)
                }
                ScreenNavBar(
                    title = if (viewModel.walletName.isEmpty()) "Connected wallet" else viewModel.walletName,
                    subtitle = viewModel.walletAddress.ifEmpty { null },
                    onLeading = {
                        dismissKeyboard()
                        onBack()
                    },
                    modifier = Modifier.padding(horizontal = 16.dp),
                ) {
                    WalletBadge()
                }
            }

            FloatingSheet(
                isPresented = showConfirm,
                onDismissRequest = { showConfirm = false },
            ) {
                ReceiveConfirmSheet(
                    fromAddress = viewModel.walletAddress,
                    amountText = "$$amountText",
                    currency = viewModel.currency,
                    networkName = viewModel.networkName,
                    onBack = {
                        showConfirm = false
                        // Backed out to keep editing — restore the keyboard.
                        runCatching { focusRequester.requestFocus() }
                    },
                    onConfirm = { confirmSend() },
                )
            }
        }
    }
}

// MARK: - Header badge (connected-wallet indicator)

@Composable
private fun WalletBadge() {
    Box(
        modifier = Modifier
            .size(44.dp)
            .clip(CircleShape)
            .background(AppTheme.purpleCyanGradient),
        contentAlignment = Alignment.Center,
    ) {
        // TODO(svg-asset: icon-wallet-line) — glyph placeholder.
        BasicText(
            text = "▣",
            style = TextStyle(fontSize = 16.sp, color = Color.White),
        )
    }
}

// MARK: - Balance / MAX

@Composable
private fun BalanceRow(balance: String, onMax: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(
                text = "Balance:",
                style = senMedium12(AppTheme.secondaryText),
            )
            BasicText(
                text = balance,
                style = senMedium12(AppTheme.secondaryText),
            )
        }

        Spacer(modifier = Modifier.weight(1f))

        Box(modifier = Modifier.scaleClickable { onMax() }) {
            BasicText(
                text = "MAX",
                style = senMedium12(AppTheme.primaryText),
            )
        }
    }
}

// MARK: - Amount selector

@Composable
private fun AmountSelectorCard(
    amountText: String,
    onAmountChange: (String) -> Unit,
    focusRequester: FocusRequester,
    onFocusChanged: (Boolean) -> Unit,
    onTap: () -> Unit,
) {
    val shape = RoundedCornerShape(12.dp)
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .shadow(
                22.dp,
                shape,
                ambientColor = Color.Black.copy(alpha = 0.05f),
                spotColor = Color.Black.copy(alpha = 0.05f),
            )
            .clip(shape)
            .background(Color.White.copy(alpha = 0.1f))
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
            ) { onTap() }
            .padding(16.dp),
    ) {
        LiquidGlassPill(
            label = "Receive",
            icon = "",
            customIcon = {
                // Mirrored share-forward arrow (iOS scaleEffect(x: -1)).
                IconShape(
                    path = { size ->
                        val p = IconShapes.shareForwardFillIconShapePath(size)
                        val m = androidx.compose.ui.graphics.Matrix()
                        m.scale(-1f, 1f, 1f)
                        m.translate(-size.width, 0f, 0f)
                        p.transform(m)
                        p
                    },
                    tint = Color.White,
                    modifier = Modifier.size(12.dp),
                )
            },
        )

        AmountField(
            amountText = amountText,
            onAmountChange = onAmountChange,
            focusRequester = focusRequester,
            onFocusChanged = onFocusChanged,
        )
    }
}

/**
 * White "$" + the typed value at 50sp Sen semibold; digits are muted at zero
 * (the same pattern as ContactAmountFlow's amount field on iOS).
 */
@Composable
private fun AmountField(
    amountText: String,
    onAmountChange: (String) -> Unit,
    focusRequester: FocusRequester,
    onFocusChanged: (Boolean) -> Unit,
) {
    val amountIsZero = amountText.isEmpty() || amountText == "0"
    val valueColor = if (amountIsZero) AppTheme.secondaryText else AppTheme.primaryText
    val fieldStyle = TextStyle(
        fontFamily = AppFonts.sen,
        fontSize = 50.sp,
        fontWeight = FontWeight.SemiBold,
        color = valueColor,
    )

    Row(verticalAlignment = Alignment.CenterVertically) {
        BasicText(
            text = "$",
            style = fieldStyle.copy(color = AppTheme.primaryText),
        )
        Box {
            if (amountText.isEmpty()) {
                BasicText(text = "0", style = fieldStyle)
            }
            BasicTextField(
                value = amountText,
                onValueChange = { new ->
                    // Keep it decimal-only (the keyboard is decimal, but paste
                    // and some IMEs can sneak other chars in).
                    if (new.all { it.isDigit() || it == '.' || it == ',' }) {
                        onAmountChange(new)
                    }
                },
                textStyle = fieldStyle,
                cursorBrush = SolidColor(AppTheme.purpleAccent),
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                modifier = Modifier
                    .width(kotlin.math.max(1, amountText.length).times(30).dp + 20.dp)
                    .focusRequester(focusRequester)
                    .onFocusChanged { onFocusChanged(it.isFocused) },
            )
        }
    }
}

// MARK: - Token / Network

@Composable
private fun TokenNetworkCard(currency: String, networkName: String) {
    val shape = RoundedCornerShape(16.dp)
    Column(
        verticalArrangement = Arrangement.spacedBy(20.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(AppTheme.cardSurface)
            .border(1.dp, Color.White.copy(alpha = 0.1f), shape)
            .padding(24.dp),
    ) {
        AmountDetailRow(label = "Token") {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Image(
                    painter = painterResource(R.drawable.usdc_logo),
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(16.dp),
                )
                BasicText(text = currency, style = senSemibold14Value())
            }
        }
        AmountDetailRow(label = "Network") {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Image(
                    painter = painterResource(R.drawable.eth_network_icon),
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(16.dp).clip(CircleShape),
                )
                BasicText(text = networkName, style = senSemibold14Value())
            }
        }
    }
}

@Composable
private fun AmountDetailRow(label: String, trailing: @Composable () -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = label,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 14.sp,
                color = AppTheme.secondaryText,
            ),
        )
        Spacer(modifier = Modifier.weight(1f))
        trailing()
    }
}

// MARK: - Bottom controls (CTA + chips)

@Composable
private fun BottomControls(
    isAwaiting: Boolean,
    amountIsValid: Boolean,
    chipsVisible: Boolean,
    onSend: () -> Unit,
    onChip: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val panelAlpha by animateFloatAsState(
        targetValue = if (chipsVisible) 1f else 0f,
        animationSpec = tween(200),
        label = "receiveAmountPanelAlpha",
    )

    Box(modifier = modifier.fillMaxWidth()) {
        // While the keyboard is up the CTA + chips ride a rounded-top panel;
        // when unfocused the panel fades so the CTA floats freely.
        Box(
            modifier = Modifier
                .matchParentSize()
                .alpha(panelAlpha)
                .clip(RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp))
                .background(AppTheme.background),
        )

        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 24.dp)
                .padding(top = 12.dp, bottom = if (chipsVisible) 16.dp else 12.dp),
        ) {
            Box(modifier = Modifier.alpha(if (amountIsValid && !isAwaiting) 1f else 0.3f)) {
                PrimaryGradientButton(
                    title = if (isAwaiting) "Awaiting signature..." else "Send money",
                    isDisabled = !amountIsValid || isAwaiting,
                    onClick = onSend,
                )
            }

            // Quick-fill chips are a keyboard companion: they show and collapse
            // with the keyboard. Hidden via alpha/height (not removal) so a chip
            // tap racing the tap-outside gesture isn't cancelled mid-touch.
            Box(
                modifier = Modifier
                    .alpha(if (chipsVisible) 1f else 0f)
                    .then(if (chipsVisible) Modifier else Modifier.height(0.dp))
                    .clipToBounds(),
            ) {
                AmountChipRow(values = listOf(10, 25, 50, 250), glass = false) { amount ->
                    if (chipsVisible) onChip(amount)
                }
            }
        }
    }
}

// MARK: - Helpers

/** Extract the numeric wallet balance from a display string like "$1,234.56". */
private fun walletBalanceAmount(balance: String): Double? {
    val sanitized = balance
        .filter { it.isDigit() || it == '.' || it == ',' }
        .replace(",", ".")
    if (sanitized.isEmpty()) return null
    return sanitized.toDoubleOrNull()
}

private fun senMedium12(color: Color) = TextStyle(
    fontFamily = AppFonts.sen,
    fontSize = 12.sp,
    fontWeight = FontWeight.Medium,
    color = color,
)

private fun senSemibold14Value() = TextStyle(
    fontFamily = AppFonts.sen,
    fontSize = 14.sp,
    fontWeight = FontWeight.SemiBold,
    color = AppTheme.primaryText,
)
