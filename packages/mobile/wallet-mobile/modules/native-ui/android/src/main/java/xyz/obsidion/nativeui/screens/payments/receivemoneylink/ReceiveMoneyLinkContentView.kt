package xyz.obsidion.nativeui.screens.payments.receivemoneylink

import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.ModalContainerView
import xyz.obsidion.nativeui.components.OnchainPrivacyBanner
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.screens.payments.sendfundslink.FieldLabel
import xyz.obsidion.nativeui.screens.payments.sendfundslink.NetworkDetailCard
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaylinkCopyGlyph
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaylinkHelpButton
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaylinkQrShareCard
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaymentLinkAmountChip
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaymentLinkCustomAmountChip
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaymentLinkExpiration
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaymentLinkExpiryField
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaymentLinkTextField
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFontStyles
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.CopyFeedbackButton
import xyz.obsidion.nativeui.theme.TitleGradientText
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of
 * ios/Screens/Payments/ReceiveMoneyLink/ReceiveMoneyLinkContentView.swift.
 *
 * "Receive money via link" — the requester-side payment-link flow (Figma
 * nodes 7406:7050 form / 7406:7051 result). One screen with an internal
 * `step` switch:
 *
 *   form   — collect an OPTIONAL amount / note / expiry for a link that lets
 *            anyone pay the user's @tag (Token USDC, Network Ethereum ERC20).
 *   result — show the generated link as a QR with Share / Copy.
 *
 * Requester-side UI only: the link string is generated client-side by the
 * React `useReceiveMoneyLink` hook. This is NOT the send-side escrow paylink.
 */
@Composable
fun ReceiveMoneyLinkContentView(
    viewModel: ReceiveMoneyLinkViewModel,
    onBack: (() -> Unit)? = null,
    /** (amount, note, expirationDays) — fired on "Create link". */
    onCreateLink: ((String, String, Int) -> Unit)? = null,
    onCopyLink: (() -> Unit)? = null,
    onShareLink: (() -> Unit)? = null,
) {
    val keyboard = LocalSoftwareKeyboardController.current

    // Form-input state lives here (not in a child composable) so it survives
    // the form↔result step switch: the user can pop Back and keep entries.
    var selectedChip by remember { mutableStateOf<Int?>(null) }
    var customAmount by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var expiration by remember { mutableStateOf(PaymentLinkExpiration.SevenDays) }
    var expiryExpanded by remember { mutableStateOf(false) }

    val chipValues = listOf(10, 25, 50)

    /** Effective amount string for the create payload ("" when none chosen). */
    val enteredAmount = selectedChip?.toString() ?: customAmount.trim()

    // Reset the form for the next entry so a reopen always starts clean.
    LaunchedEffect(viewModel.visible) {
        if (!viewModel.visible) {
            selectedChip = null
            customAmount = ""
            note = ""
            expiration = PaymentLinkExpiration.SevenDays
            expiryExpanded = false
        }
    }

    fun dismissKeyboard() {
        keyboard?.hide()
    }

    ModalContainerView(isVisible = viewModel.visible) { _ ->
        Box(modifier = Modifier.fillMaxSize()) {
            AuroraBackground()

            Column(
                verticalArrangement = Arrangement.spacedBy(40.dp),
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 24.dp)
                    .padding(top = 96.dp, bottom = 32.dp),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    OnchainPrivacyBanner()
                    if (viewModel.step == "result") {
                        ResultCard(viewModel, onCopyLink, onShareLink)
                    } else {
                        FormCard(
                            userAddress = viewModel.userAddress,
                            chipValues = chipValues,
                            selectedChip = selectedChip,
                            customAmount = customAmount,
                            note = note,
                            expiration = expiration,
                            expiryExpanded = expiryExpanded,
                            onChipSelect = { value ->
                                selectedChip = value
                                customAmount = ""
                                dismissKeyboard()
                            },
                            onCustomAmountChange = { newValue ->
                                customAmount = newValue
                                if (newValue.isNotEmpty()) selectedChip = null
                            },
                            onNoteChange = { note = it },
                            onToggleExpiry = {
                                dismissKeyboard()
                                expiryExpanded = !expiryExpanded
                            },
                            onSelectExpiry = {
                                expiration = it
                                expiryExpanded = false
                            },
                            onDismissKeyboard = { dismissKeyboard() },
                        )
                    }
                }

                if (viewModel.step == "result") {
                    AdditionalInfoSection()
                } else {
                    FormButtonsRow(
                        onBack = { onBack?.invoke() },
                        onCreate = {
                            dismissKeyboard()
                            onCreateLink?.invoke(enteredAmount, note.trim(), expiration.days)
                        },
                    )
                }
            }

            Box(modifier = Modifier.align(Alignment.TopCenter).fillMaxWidth()) {
                AuroraTopBarBackdrop(maskFadeStart = 0.5f, modifier = Modifier.matchParentSize())
                ScreenNavBar(
                    title = "Receive money via link",
                    onLeading = { onBack?.invoke() },
                    modifier = Modifier.padding(horizontal = 16.dp),
                ) {
                    PaylinkHelpButton(onHelp = {})
                }
            }
        }
    }
}

// MARK: - Form (step "form")

@Composable
private fun FormCard(
    userAddress: String,
    chipValues: List<Int>,
    selectedChip: Int?,
    customAmount: String,
    note: String,
    expiration: PaymentLinkExpiration,
    expiryExpanded: Boolean,
    onChipSelect: (Int) -> Unit,
    onCustomAmountChange: (String) -> Unit,
    onNoteChange: (String) -> Unit,
    onToggleExpiry: () -> Unit,
    onSelectExpiry: (PaymentLinkExpiration) -> Unit,
    onDismissKeyboard: () -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(AppTheme.cardSurface)
            .padding(horizontal = 24.dp, vertical = 32.dp),
    ) {
        BasicText(
            text = "New payment link",
            style = AppFontStyles.sen(20f, FontWeight.Bold).copy(
                letterSpacing = (-0.22).sp,
                color = AppTheme.primaryText,
                textAlign = TextAlign.Center,
            ),
        )

        NetworkDetailCard(userAddress)

        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                FieldLabel("Amount (optional)")
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    chipValues.forEach { value ->
                        PaymentLinkAmountChip(
                            value = value,
                            isSelected = selectedChip == value,
                            modifier = Modifier.weight(1f),
                        ) { onChipSelect(value) }
                    }
                    PaymentLinkCustomAmountChip(
                        customAmount = customAmount,
                        isActive = selectedChip == null && customAmount.isNotEmpty(),
                        onValueChange = onCustomAmountChange,
                    )
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                FieldLabel("Add note (optional)")
                PaymentLinkTextField(
                    value = note,
                    onValueChange = onNoteChange,
                    placeholder = "e.g. pizza dinner",
                    keyboardType = KeyboardType.Text,
                    onDone = onDismissKeyboard,
                )
            }
        }

        PaymentLinkExpiryField(
            expiration = expiration,
            expanded = expiryExpanded,
            onToggleExpanded = onToggleExpiry,
            onSelect = onSelectExpiry,
        )
    }
}

@Composable
private fun FormButtonsRow(onBack: () -> Unit, onCreate: () -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .weight(1f)
                .height(56.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.1f))
                .border(1.dp, Color.White.copy(alpha = 0.1f), CircleShape)
                .scaleClickable(onClick = onBack),
        ) {
            BasicText(
                text = "Back",
                style = AppFontStyles.sen(18f, FontWeight.SemiBold).copy(color = Color.White),
            )
        }

        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .weight(1f)
                .height(56.dp)
                .clip(CircleShape)
                .background(AppTheme.purpleCyanGradient)
                .scaleClickable(onClick = onCreate),
        ) {
            BasicText(
                text = "Create link",
                style = AppFontStyles.sen(18f, FontWeight.SemiBold).copy(color = Color.White),
            )
        }
    }
}

// MARK: - Result (step "result")

@Composable
private fun ResultCard(
    viewModel: ReceiveMoneyLinkViewModel,
    onCopyLink: (() -> Unit)?,
    onShareLink: (() -> Unit)?,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(AppTheme.cardSurface)
            .padding(horizontal = 24.dp, vertical = 32.dp),
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(4.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            BasicText(
                text = "Share link to get paid",
                style = AppFontStyles.sen(20f, FontWeight.Bold).copy(
                    letterSpacing = (-0.22).sp,
                    color = AppTheme.primaryText,
                    textAlign = TextAlign.Center,
                ),
            )

            Row(
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconShape(
                    path = IconShapes::chainLinkIconShapePath,
                    tint = AppTheme.primaryText,
                    modifier = Modifier.size(16.dp),
                )
                BasicText(
                    text = viewModel.linkDisplay,
                    style = AppFontStyles.sen(16f, FontWeight.Medium).copy(
                        letterSpacing = (-0.176).sp,
                        color = AppTheme.primaryText,
                        textDecoration = TextDecoration.Underline,
                    ),
                    maxLines = 1,
                    // SwiftUI truncates in the middle; Compose only supports tail ellipsis.
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
            }
        }

        PaylinkQrShareCard(payload = viewModel.linkUrl)

        ResultDetailsCard(viewModel)

        ResultButtonsRow(onCopyLink, onShareLink)
    }
}

@Composable
private fun ResultDetailsCard(viewModel: ReceiveMoneyLinkViewModel) {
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
        DetailRow(label = "Amount", value = viewModel.amountLabel)
        if (viewModel.note.isNotEmpty()) {
            DetailRow(label = "Note", value = viewModel.note)
        }
        DetailRow(label = "Expiry duration", value = viewModel.expiryLabel)
    }
}

@Composable
private fun DetailRow(label: String, value: String) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = label,
            style = AppFontStyles.sen(14f).copy(color = AppTheme.secondaryText),
        )
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = value,
            style = AppFontStyles.sen(14f, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun ResultButtonsRow(onCopyLink: (() -> Unit)?, onShareLink: (() -> Unit)?) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .weight(1f)
                .height(56.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.1f))
                .border(1.dp, Color.White.copy(alpha = 0.1f), CircleShape)
                .scaleClickable { onShareLink?.invoke() },
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // TODO(asset: icon-share-forward-2-line) — SVG-only; traced
                // share-forward fill shape used instead.
                IconShape(
                    path = IconShapes::shareForwardFillIconShapePath,
                    tint = Color.White,
                    modifier = Modifier.size(24.dp),
                )
                BasicText(
                    text = "Share",
                    style = AppFontStyles.sen(18f, FontWeight.SemiBold).copy(color = Color.White),
                )
            }
        }

        CopyFeedbackButton(action = { onCopyLink?.invoke() }, modifier = Modifier.weight(1f)) { copied ->
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(56.dp)
                    .clip(CircleShape)
                    .background(AppTheme.purpleCyanGradient),
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (copied) {
                        SFSymbol(name = "checkmark", tint = Color.White, fontSize = 20.sp)
                    } else {
                        PaylinkCopyGlyph(size = 24.dp)
                    }
                    BasicText(
                        text = if (copied) "Copied!" else "Copy link",
                        style = AppFontStyles.sen(18f, FontWeight.SemiBold).copy(color = Color.White),
                    )
                }
            }
        }
    }
}

// MARK: - Additional information

@Composable
private fun AdditionalInfoSection() {
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        TitleGradientText(
            text = "Additional information",
            style = AppFontStyles.sen(16f, FontWeight.Bold).copy(letterSpacing = 0.3.sp),
        )

        Column(
            verticalArrangement = Arrangement.spacedBy(32.dp),
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(AppTheme.cardSurface)
                .padding(horizontal = 12.dp, vertical = 16.dp),
        ) {
            InfoPoint(
                title = "Link expiry",
                body = "After expiry, this link can no longer be used. To receive again, generate a new link.",
            )
        }
    }
}

@Composable
private fun InfoPoint(title: String, body: String) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(48.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.1f)),
        ) {
            // TODO(asset: icon-calendar-close-line) — SVG-only imageset; text placeholder.
            BasicText(
                text = "▦",
                style = AppFontStyles.sen(18f, FontWeight.Medium).copy(color = Color.White),
            )
        }

        Column(
            verticalArrangement = Arrangement.spacedBy(2.dp),
            modifier = Modifier.weight(1f),
        ) {
            BasicText(
                text = title,
                style = AppFontStyles.sen(14f, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
            )
            BasicText(
                text = body,
                style = AppFontStyles.sen(12f).copy(color = AppTheme.secondaryText),
            )
        }
    }
}
