package xyz.obsidion.nativeui.screens.payments.sendfundslink

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.GradientToggle
import xyz.obsidion.nativeui.components.OnchainPrivacyBanner
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFontStyles
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/SendFundsLink/PaymentLinkAmountView.swift.
 *
 * "Send money via link" — create-form step for the redesigned escrow paylink
 * flow (Figma nodes 7585:10551 / 10671). Privacy banner → "Your address /
 * Token / Network" card → Amount chips + Note + Link expiration + **Protect
 * payment** (Require email to claim). Holds its own state for the ephemeral
 * inputs; "Create link" fires [onCreateLink] DIRECTLY — there is no separate
 * confirm sheet in the redesign.
 *
 * [onCreateLink] carries `(amount, note, expirationDays, protectionEnabled,
 * validationType, validationValue)` — the exact tuple `SendFundsLinkContentView`
 * forwards to the bridge `onSendTap` event. Amount is REQUIRED (an escrow
 * can't be $0), so the CTA gates on a positive amount (+ a non-empty email
 * when protection is on).
 */
@Composable
fun PaymentLinkAmountView(
    senderName: String,
    senderHandle: String,
    /** The user's own pay-to identity, e.g. "honktheg00se.zk.money". */
    userAddress: String,
    balance: Double = 0.0,
    /**
     * Dev-only: offer the short-window [PaymentLinkExpiration.TestShort] expiry
     * option. Set from `__DEV__` at the RN layer; false (and absent) in release.
     */
    showTestExpiryOption: Boolean = false,
    onBack: () -> Unit = {},
    onHelp: () -> Unit = {},
    /** (amount, note, expirationDays, protectionEnabled, validationType, validationValue) */
    onCreateLink: (String, String, Int, Boolean, String, String) -> Unit = { _, _, _, _, _, _ -> },
    modifier: Modifier = Modifier,
) {
    val keyboard = LocalSoftwareKeyboardController.current

    var selectedChip by remember { mutableStateOf<Int?>(null) }
    var customAmount by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var expiration by remember { mutableStateOf(PaymentLinkExpiration.SevenDays) }
    var expiryExpanded by remember { mutableStateOf(false) }
    var protectEnabled by remember { mutableStateOf(false) }
    var email by remember { mutableStateOf("") }

    val chipValues = listOf(10, 25, 50)

    /** Effective amount string for the create payload ("" when none chosen). */
    val enteredAmount = selectedChip?.toString() ?: customAmount.trim()
    val amountValue = enteredAmount.replace(",", ".").toDoubleOrNull() ?: 0.0
    val canCreateLink = amountValue > 0 && (!protectEnabled || email.trim().isNotEmpty())

    fun dismissKeyboard() {
        keyboard?.hide()
    }

    Box(modifier = modifier.fillMaxSize()) {
        AuroraBackground()

        Column(
            verticalArrangement = Arrangement.spacedBy(40.dp),
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp)
                .padding(top = 104.dp, bottom = 32.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                OnchainPrivacyBanner()

                // MARK: form card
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
                        text = "Create your payment link",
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
                        // MARK: amount
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            // Required for an escrow link — the "(optional)" Figma
                            // label is dropped (the CTA gates on amount > 0).
                            FieldLabel("Amount")
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                chipValues.forEach { value ->
                                    PaymentLinkAmountChip(
                                        value = value,
                                        isSelected = selectedChip == value,
                                        modifier = Modifier.weight(1f),
                                    ) {
                                        selectedChip = value
                                        customAmount = ""
                                        dismissKeyboard()
                                    }
                                }
                                PaymentLinkCustomAmountChip(
                                    customAmount = customAmount,
                                    isActive = selectedChip == null && customAmount.isNotEmpty(),
                                    testTag = "paylink-amount-input",
                                    onValueChange = { newValue ->
                                        customAmount = newValue
                                        if (newValue.isNotEmpty()) selectedChip = null
                                    },
                                )
                            }
                        }

                        // MARK: note
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            FieldLabel("Add note (optional)")
                            PaymentLinkTextField(
                                value = note,
                                onValueChange = { note = it },
                                placeholder = "e.g. pizza dinner",
                                keyboardType = KeyboardType.Text,
                                onDone = { dismissKeyboard() },
                            )
                        }
                    }

                    // MARK: expiration
                    PaymentLinkExpiryField(
                        expiration = expiration,
                        expanded = expiryExpanded,
                        options = PaymentLinkExpiration.entries.filter {
                            it != PaymentLinkExpiration.TestShort || showTestExpiryOption
                        },
                        onToggleExpanded = {
                            dismissKeyboard()
                            expiryExpanded = !expiryExpanded
                        },
                        onSelect = {
                            expiration = it
                            expiryExpanded = false
                        },
                    )

                    // MARK: protect payment
                    Column(
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        FieldLabel("Protect payment")
                        Column(
                            verticalArrangement = Arrangement.spacedBy(24.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(AppTheme.cardSurface)
                                .padding(12.dp),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                BasicText(
                                    text = "Require email to claim",
                                    style = AppFontStyles.sen(14f, FontWeight.Medium)
                                        .copy(color = AppTheme.primaryText),
                                )
                                Spacer(modifier = Modifier.weight(1f))
                                GradientToggle(
                                    isOn = protectEnabled,
                                    onToggle = { protectEnabled = it },
                                    modifier = Modifier.testTag("protection-toggle"),
                                )
                            }

                            if (protectEnabled) {
                                PaymentLinkTextField(
                                    value = email,
                                    onValueChange = { email = it },
                                    placeholder = "example@email.com",
                                    keyboardType = KeyboardType.Email,
                                    onDone = { dismissKeyboard() },
                                    testTag = "validation-input",
                                )
                            }
                        }
                    }
                }
            }

            // MARK: bottom buttons (Back + Create link)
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
                        .scaleClickable {
                            dismissKeyboard()
                            onBack()
                        },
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
                        .alpha(if (canCreateLink) 1f else 0.5f)
                        .scaleClickable(enabled = canCreateLink) {
                            dismissKeyboard()
                            onCreateLink(
                                enteredAmount,
                                note.trim(),
                                expiration.days,
                                protectEnabled,
                                "email",
                                email.trim(),
                            )
                        }
                        .testTag("paylink-create-cta"),
                ) {
                    BasicText(
                        text = "Create link",
                        style = AppFontStyles.sen(18f, FontWeight.SemiBold).copy(color = Color.White),
                    )
                }
            }
        }

        // MARK: top bar
        Box(modifier = Modifier.align(Alignment.TopCenter).fillMaxWidth()) {
            AuroraTopBarBackdrop(maskFadeStart = 0.5f, modifier = Modifier.matchParentSize())
            ScreenNavBar(
                title = "Send money via link",
                onLeading = {
                    dismissKeyboard()
                    onBack()
                },
                modifier = Modifier.padding(horizontal = 16.dp),
            ) {
                PaylinkHelpButton(onHelp)
            }
        }
    }
}

// MARK: - Shared form pieces (also used by the receive-money-link form)

@Composable
internal fun FieldLabel(text: String) {
    BasicText(
        text = text,
        style = AppFontStyles.sen(12f, FontWeight.Medium).copy(color = AppTheme.secondaryText),
    )
}

@Composable
internal fun NetworkDetailCard(userAddress: String) {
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
        NetworkDetailRow(label = "Your address") {
            BasicText(
                text = userAddress,
                style = AppFontStyles.sen(14f, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
                maxLines = 1,
                // SwiftUI truncates in the middle; Compose only supports tail ellipsis.
                overflow = TextOverflow.Ellipsis,
            )
        }
        NetworkDetailRow(label = "Token") {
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
                BasicText(
                    text = "USDC",
                    style = AppFontStyles.sen(14f, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
                )
            }
        }
        NetworkDetailRow(label = "Network") {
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
                BasicText(
                    text = "Ethereum (ERC20)",
                    style = AppFontStyles.sen(14f, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
                )
            }
        }
    }
}

@Composable
private fun NetworkDetailRow(label: String, trailing: @Composable () -> Unit) {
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
        trailing()
    }
}

/**
 * Preset amount chip — 48dp tall, 12dp radius; gradient when selected. Local
 * to the paylink forms (the shared components/AmountChip is the glass capsule
 * variant used on numpad surfaces, a different Figma component).
 */
@Composable
internal fun PaymentLinkAmountChip(
    value: Int,
    isSelected: Boolean,
    modifier: Modifier = Modifier,
    action: () -> Unit,
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .height(48.dp)
            .clip(RoundedCornerShape(12.dp))
            .then(
                if (isSelected) Modifier.background(AppTheme.purpleCyanGradient)
                else Modifier.background(AppTheme.cardSurface),
            )
            .scaleClickable(onClick = action),
    ) {
        BasicText(
            text = "$$value",
            style = AppFontStyles.sen(14f, FontWeight.SemiBold).copy(
                color = if (isSelected) Color.White else AppTheme.secondaryText,
            ),
        )
    }
}

/** The "$ ___" custom-amount entry chip beside the presets. */
@Composable
internal fun PaymentLinkCustomAmountChip(
    customAmount: String,
    isActive: Boolean,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    testTag: String? = null,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .width(120.dp)
            .height(48.dp)
            .clip(RoundedCornerShape(12.dp))
            .then(
                if (isActive) Modifier.background(AppTheme.purpleCyanGradient)
                else Modifier.background(AppTheme.cardSurface),
            )
            .padding(horizontal = 12.dp),
    ) {
        BasicText(
            text = "$",
            style = AppFontStyles.sen(14f, FontWeight.Medium).copy(
                color = if (customAmount.isEmpty()) AppTheme.secondaryText else AppTheme.primaryText,
            ),
        )
        BasicTextField(
            value = customAmount,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = AppFontStyles.sen(14f, FontWeight.Medium).copy(color = AppTheme.primaryText),
            cursorBrush = SolidColor(AppTheme.purpleAccent),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            modifier = Modifier
                .weight(1f)
                .then(if (testTag != null) Modifier.testTag(testTag) else Modifier),
        )
    }
}

/** 48dp rounded text field with an overlay-style placeholder (dark scheme). */
@Composable
internal fun PaymentLinkTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    keyboardType: KeyboardType,
    onDone: () -> Unit,
    modifier: Modifier = Modifier,
    testTag: String? = null,
) {
    val fieldStyle = AppFontStyles.sen(14f, FontWeight.Medium).copy(color = AppTheme.primaryText)

    Box(
        contentAlignment = Alignment.CenterStart,
        modifier = modifier
            .fillMaxWidth()
            .height(48.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(AppTheme.cardSurface)
            .padding(horizontal = 12.dp),
    ) {
        if (value.isEmpty()) {
            BasicText(
                text = placeholder,
                style = fieldStyle.copy(color = AppTheme.secondaryText),
            )
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = fieldStyle,
            cursorBrush = SolidColor(AppTheme.purpleAccent),
            keyboardOptions = KeyboardOptions(
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
                keyboardType = keyboardType,
                imeAction = ImeAction.Done,
            ),
            keyboardActions = KeyboardActions(onDone = { onDone() }),
            modifier = Modifier
                .fillMaxWidth()
                .then(if (testTag != null) Modifier.testTag(testTag) else Modifier),
        )
    }
}

/** Link-expiration dropdown (collapsed row + expanded option list). */
@Composable
internal fun PaymentLinkExpiryField(
    expiration: PaymentLinkExpiration,
    expanded: Boolean,
    onToggleExpanded: () -> Unit,
    onSelect: (PaymentLinkExpiration) -> Unit,
    /**
     * Options offered in the expanded list. The send-link form filters
     * [PaymentLinkExpiration.TestShort] behind its dev-only prop; the
     * receive-money-link form keeps the unfiltered default (mirrors the iOS
     * `ForEach(PaymentLinkExpiration.allCases)` there).
     */
    options: List<PaymentLinkExpiration> = PaymentLinkExpiration.entries,
    modifier: Modifier = Modifier,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(4.dp),
        modifier = modifier.fillMaxWidth(),
    ) {
        FieldLabel("Link expiration")
        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            val chevronRotation by animateFloatAsState(
                targetValue = if (expanded) 180f else 0f,
                animationSpec = tween(200),
                label = "expiryChevron",
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(AppTheme.cardSurface)
                    .scaleClickable(onClick = onToggleExpanded)
                    .padding(12.dp)
                    .testTag("expiry-dropdown"),
            ) {
                BasicText(
                    text = expiration.label,
                    style = AppFontStyles.sen(14f, FontWeight.Medium).copy(color = Color.White),
                )
                Spacer(modifier = Modifier.weight(1f))
                // TODO(asset: icon-arrow-down-s-line) — SVG-only imageset; the
                // traced chevron-right shape rotated 90° reads identically.
                IconShape(
                    path = IconShapes::chevronRightIconShapePath,
                    tint = Color.White,
                    modifier = Modifier
                        .size(16.dp)
                        .rotate(90f + chevronRotation),
                )
            }

            AnimatedVisibility(visible = expanded) {
                Column(
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(AppTheme.cardSurface)
                        .padding(12.dp),
                ) {
                    options.forEach { option ->
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .then(
                                    if (option == expiration) {
                                        Modifier.background(Color.White.copy(alpha = 0.05f))
                                    } else {
                                        Modifier
                                    },
                                )
                                .scaleClickable { onSelect(option) }
                                .padding(vertical = 12.dp)
                                .testTag("expiry-option-${option.days}"),
                        ) {
                            BasicText(
                                text = option.label,
                                style = AppFontStyles.sen(14f, FontWeight.Medium).copy(
                                    color = if (option == expiration) AppTheme.primaryText else AppTheme.secondaryText,
                                    textAlign = TextAlign.Center,
                                ),
                            )
                        }
                    }
                }
            }
        }
    }
}
