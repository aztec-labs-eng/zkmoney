package xyz.obsidion.nativeui.screens.wallets.walletdetail

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import xyz.obsidion.nativeui.components.AmountChipRow
import xyz.obsidion.nativeui.components.ConfirmationSheetDetailRow
import xyz.obsidion.nativeui.components.ConfirmationSheetHeader
import xyz.obsidion.nativeui.components.ConfirmationSheetPartyCard
import xyz.obsidion.nativeui.components.ConfirmationSheetSectionLabel
import xyz.obsidion.nativeui.components.FloatingSheet
import xyz.obsidion.nativeui.components.GradientInitialAvatar
import xyz.obsidion.nativeui.components.ModalContainerView
import xyz.obsidion.nativeui.components.ModalTopBarBackdrop
import xyz.obsidion.nativeui.components.NumpadView
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.components.SheetDragHandle
import xyz.obsidion.nativeui.components.TransferAmountCard
import xyz.obsidion.nativeui.components.TransferAmountPerson
import xyz.obsidion.nativeui.components.TwoPartyCardCornerStyle
import xyz.obsidion.nativeui.components.formatDisplayAmount
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import java.text.NumberFormat
import java.util.Locale

/**
 * Kotlin port of ios/Screens/Wallets/WalletDetail/WalletDetailContentView.swift.
 *
 * "Onchain Transfer" amount-entry screen for depositing from a connected
 * external wallet: stacked From/To [TransferAmountCard]s, an insufficient-
 * balance warning card, and a bottom tray with the deposit CTA, quick-amount
 * chips and the numpad. Confirmation runs through a floating
 * DepositConfirmationSheet before firing `onAddFundsTap`.
 */
@Composable
fun WalletDetailContentView(
    viewModel: WalletDetailViewModel,
    onAddFundsTap: (String) -> Unit = {},
    onAmountChipTap: (String) -> Unit = {},
    onBack: () -> Unit = {},
) {
    var amountText by remember { mutableStateOf("0") }
    var showDepositConfirmation by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    val enteredAmount = amountText.replace(",", ".").toDoubleOrNull()
    val amountIsValid = (enteredAmount ?: 0.0) > 0.0
    val walletBalanceAmount = walletBalanceAmount(viewModel.balance)
    val hasInsufficientBalance =
        amountIsValid &&
            !viewModel.balanceLoading &&
            enteredAmount != null &&
            walletBalanceAmount != null &&
            walletBalanceAmount < enteredAmount
    val isAwaiting = viewModel.txStatus == "awaiting_signature"

    val displayAmount = formatDisplayAmount(amountText)
    val receiveDisplayAmount = if (hasInsufficientBalance) "0.00" else displayAmount
    val recipientAmountColor =
        if (amountIsValid && !hasInsufficientBalance) AppTheme.accentGreen else AppTheme.primaryText

    val fromPerson = TransferAmountPerson(
        name = viewModel.walletName.ifEmpty { "Wallet" },
        handle = viewModel.walletAddress.ifEmpty { "Connected wallet" },
        imageUrl = viewModel.walletImageUrl,
        avatarColors = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
    )
    val toPerson = TransferAmountPerson(
        name = viewModel.recipientName.ifEmpty { "You" },
        handle = viewModel.recipientHandle,
        avatarColors = listOf(AppTheme.cyanAccent, AppTheme.purpleAccent),
    )

    fun openDepositConfirmation() {
        if (!amountIsValid || isAwaiting || hasInsufficientBalance) return
        showDepositConfirmation = true
    }

    fun submitDeposit() {
        if (!amountIsValid || isAwaiting || hasInsufficientBalance) return
        showDepositConfirmation = false
        onAddFundsTap(amountText.replace(",", "."))
    }

    LaunchedEffect(viewModel.visible) {
        if (viewModel.visible) {
            amountText = "0"
        } else {
            showDepositConfirmation = false
        }
    }

    ModalContainerView(isVisible = viewModel.visible) { animateOut ->
        val dismissBack: () -> Unit = {
            showDepositConfirmation = false
            animateOut()
            scope.launch {
                delay(350)
                onBack()
            }
        }

        Box(modifier = Modifier.fillMaxSize()) {
            Column(
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 24.dp)
                    .padding(top = 100.dp, bottom = 420.dp),
            ) {
                // Amount cards (stacked with a 4dp seam).
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    TransferAmountCard(
                        roleLabel = "From:",
                        person = fromPerson,
                        balanceText = viewModel.balance,
                        balanceLoading = viewModel.balanceLoading,
                        showsBalanceTokenIcon = true,
                        amountColor = if (hasInsufficientBalance) AppTheme.accentPink else AppTheme.primaryText,
                        amountCaption = if (hasInsufficientBalance) "Not enough funds" else null,
                        cornerStyle = TwoPartyCardCornerStyle.RoundedTop,
                    ) {
                        BasicText(
                            text = "-$displayAmount",
                            style = AppTypography.appDisplay.copy(
                                color = if (hasInsufficientBalance) AppTheme.accentPink else AppTheme.primaryText,
                            ),
                            maxLines = 1,
                        )
                    }

                    TransferAmountCard(
                        roleLabel = "To:",
                        person = toPerson,
                        balanceText = "$0",
                        cornerStyle = TwoPartyCardCornerStyle.RoundedBottom,
                    ) {
                        BasicText(
                            text = "+$receiveDisplayAmount",
                            style = AppTypography.appDisplay.copy(color = recipientAmountColor),
                            maxLines = 1,
                        )
                    }
                }

                if (hasInsufficientBalance) {
                    InsufficientBalanceCard(
                        walletName = fromPerson.name,
                        currency = viewModel.currency,
                    )
                }
            }

            // Bottom tray: CTA + chips + numpad on an uneven-top-rounded panel.
            Column(
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(topStart = 27.dp, topEnd = 27.dp))
                    .background(AppTheme.surfaceDark.copy(alpha = 0.96f))
                    .padding(horizontal = 24.dp)
                    .padding(top = 24.dp, bottom = 24.dp),
            ) {
                Box(
                    modifier = Modifier.alpha(
                        if (amountIsValid && !isAwaiting && !hasInsufficientBalance) 1f else 0.3f,
                    ),
                ) {
                    PrimaryGradientButton(
                        title = if (isAwaiting) "Awaiting signature..." else "Deposit funds",
                        isDisabled = !amountIsValid || isAwaiting || hasInsufficientBalance,
                        onClick = { openDepositConfirmation() },
                    )
                }

                AmountChipRow(values = listOf(10, 25, 50, 250)) { amount ->
                    amountText = amount.toString()
                    onAmountChipTap(amount.toString())
                }

                NumpadView(
                    amountText = amountText,
                    onAmountChange = { amountText = it },
                    modifier = Modifier.padding(top = 2.dp),
                )
            }

            // Nav bar over the modal-blob backdrop.
            Box(modifier = Modifier.align(Alignment.TopCenter)) {
                Box(modifier = Modifier.matchParentSize()) {
                    ModalTopBarBackdrop(maskFadeStart = 0.5f)
                }
                ScreenNavBar(
                    title = "Onchain Transfer",
                    onLeading = dismissBack,
                    modifier = Modifier.padding(horizontal = 16.dp),
                ) {
                    HelpButton()
                }
            }

            FloatingSheet(
                isPresented = showDepositConfirmation,
                onDismissRequest = { showDepositConfirmation = false },
            ) {
                DepositConfirmationSheet(
                    fromPerson = fromPerson,
                    toPerson = toPerson,
                    amountText = confirmationAmountText(enteredAmount),
                    currency = viewModel.currency,
                    onClose = { showDepositConfirmation = false },
                    onConfirm = { submitDeposit() },
                )
            }
        }
    }
}

// MARK: - Navigation

@Composable
private fun HelpButton() {
    Box(
        modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .background(
                Brush.horizontalGradient(
                    colors = listOf(
                        AppTheme.purpleAccent.copy(alpha = 0.15f),
                        AppTheme.cyanAccent.copy(alpha = 0.15f),
                    ),
                ),
            ),
        contentAlignment = Alignment.Center,
    ) {
        // TODO(sf-symbol: questionmark.circle) — glyph placeholder.
        BasicText(
            text = "?",
            style = TextStyle(
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color.White,
            ),
        )
    }
}

// MARK: - Insufficient balance

@Composable
private fun InsufficientBalanceCard(walletName: String, currency: String) {
    val shape = RoundedCornerShape(8.dp)
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(AppTheme.accentPink.copy(alpha = 0.1f))
            .border(1.dp, AppTheme.accentPink.copy(alpha = 0.1f), shape)
            .padding(10.dp),
    ) {
        BasicText(
            text = "!",
            style = TextStyle(
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = AppTheme.accentPink,
            ),
            modifier = Modifier.padding(top = 2.dp),
        )

        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.weight(1f),
        ) {
            BasicText(
                text = "You don't have enough balance. Go back and select another wallet, or add funds to your $walletName wallet first to continue.",
                style = AppTypography.appBodyMedium.copy(
                    color = AppTheme.accentPink,
                    lineHeight = 18.sp,
                ),
            )

            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                InstructionRow(number = 1, text = instructionText("Buy/Deposit ", currency, ""))
                InstructionRow(number = 2, text = instructionText("Select ", "Ethereum", " chain"))
                InstructionRow(
                    number = 3,
                    text = AnnotatedString("Go back to zk.money and add funds"),
                )
            }
        }
    }
}

private fun instructionText(prefix: String, emphasized: String, suffix: String): AnnotatedString =
    buildAnnotatedString {
        append(prefix)
        withStyle(SpanStyle(fontWeight = FontWeight.Medium)) { append(emphasized) }
        append(suffix)
    }

@Composable
private fun InstructionRow(number: Int, text: AnnotatedString) {
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        BasicText(
            text = "$number.",
            style = AppTypography.appCaption.copy(color = AppTheme.accentPink),
        )
        BasicText(
            text = text,
            style = AppTypography.appCaption.copy(color = AppTheme.accentPink),
        )
    }
}

// MARK: - Deposit confirmation sheet

@Composable
private fun DepositConfirmationSheet(
    fromPerson: TransferAmountPerson,
    toPerson: TransferAmountPerson,
    amountText: String,
    currency: String,
    onClose: () -> Unit = {},
    onConfirm: () -> Unit = {},
) {
    Box(modifier = Modifier.fillMaxWidth()) {
        Column(
            verticalArrangement = Arrangement.spacedBy(32.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 24.dp, vertical = 48.dp),
        ) {
            ConfirmationSheetHeader(title = "Deposit confirmation", onClose = onClose)

            Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    ConfirmationSheetSectionLabel("From")
                    ConfirmationSheetPartyCard(
                        name = fromPerson.name,
                        handle = fromPerson.handle,
                        trailingText = "-$amountText",
                        nameBadge = "Linked",
                        trailingSubtitle = currency,
                        showsTrailingTokenIcon = true,
                    ) {
                        DepositWalletAvatar(person = fromPerson)
                    }

                    ConfirmationSheetSectionLabel("To")
                    ConfirmationSheetPartyCard(
                        name = toPerson.name,
                        handle = toPerson.handle,
                        trailingText = "+$amountText",
                        trailingColor = AppTheme.accentGreen,
                    ) {
                        GradientInitialAvatar(
                            name = toPerson.name,
                            colors = toPerson.avatarColors,
                            size = 44.dp,
                            ringed = true,
                        )
                    }
                }

                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(1.dp)
                        .background(AppTheme.divider),
                )

                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    ConfirmationSheetDetailRow(label = "Estimated time", value = "~5 minutes")
                    ConfirmationSheetDetailRow(label = "Fees", value = "0 $currency")
                }
            }

            PrimaryGradientButton(title = "Confirm deposit", onClick = onConfirm)
        }

        // Floating drag handle — the FloatingSheet presenter draws none of its
        // own, so add the shared SheetSurface handle (64×4, opacity 0.3) as a
        // top overlay.
        SheetDragHandle(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .padding(top = 8.dp),
        )
    }
}

@Composable
private fun DepositWalletAvatar(person: TransferAmountPerson) {
    // TODO(remote-image): iOS renders person.imageUrl via AsyncImage; the
    // module has no image-loading dependency on Android yet, so the
    // gradient-initial fallback always renders.
    GradientInitialAvatar(
        name = person.name,
        colors = person.avatarColors,
        size = 44.dp,
    )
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

/** "$0.00"-style confirmation amount (mirrors the iOS NumberFormatter). */
private fun confirmationAmountText(value: Double?): String {
    if (value == null) return "$0.00"
    val formatter = NumberFormat.getCurrencyInstance(Locale.US)
    formatter.minimumFractionDigits = 2
    formatter.maximumFractionDigits = 2
    return formatter.format(value)
}
