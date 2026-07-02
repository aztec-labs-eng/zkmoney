package xyz.obsidion.nativeui.screens.payments.receivefrometh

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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.FloatingSheet
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.ModalContainerView
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/ReceiveFromEth/ReceiveEthAddressContentView.swift.
 *
 * "Receive from an Ethereum address" — Screen A of the From-an-Ethereum-address
 * receive flow. Matches Figma node 7406:7052.
 *
 * Shows a one-time CREATE2 stealth deposit address (USDC / Ethereum ERC20) the
 * user can Copy, Share, or fund by connecting a mobile wallet. The first
 * Copy/Share/Connect tap shows the one-time-address warning sheet (frame
 * 7458-8078); once acknowledged (per screen session) the actions fire directly.
 */
private enum class WarningGatedAction { Copy, Share, Connect }

@Composable
fun ReceiveEthAddressContentView(
    viewModel: ReceiveEthAddressViewModel,
    onCopyTap: () -> Unit = {},
    onShareTap: () -> Unit = {},
    onConnectWalletTap: () -> Unit = {},
    onHelpTap: () -> Unit = {},
    onBack: () -> Unit = {},
) {
    var warningVisible by remember { mutableStateOf(false) }
    var warningAcknowledged by remember { mutableStateOf(false) }
    var pendingAction by remember { mutableStateOf<WarningGatedAction?>(null) }

    // Copy-button "Copied!" feedback. Driven by the real copy event — NOT the
    // button tap — because the first tap pops the warning instead of copying.
    // Mirrors the shared CopyFeedbackButton timing (cancelable 2s reset).
    var copyConfirmed by remember { mutableStateOf(false) }
    var copyGeneration by remember { mutableIntStateOf(0) }

    LaunchedEffect(copyGeneration) {
        if (copyGeneration > 0) {
            copyConfirmed = true
            delay(2000)
            copyConfirmed = false
        }
    }

    fun runAction(action: WarningGatedAction) {
        when (action) {
            WarningGatedAction.Copy -> {
                onCopyTap()
                copyGeneration += 1
            }
            WarningGatedAction.Share -> onShareTap()
            WarningGatedAction.Connect -> onConnectWalletTap()
        }
    }

    fun requestAction(action: WarningGatedAction) {
        if (warningAcknowledged) {
            runAction(action)
        } else {
            pendingAction = action
            warningVisible = true
        }
    }

    fun acknowledgeWarning() {
        warningAcknowledged = true
        warningVisible = false
        pendingAction?.let {
            pendingAction = null
            runAction(it)
        }
    }

    // Re-arm the one-time-address warning for the next entry — each entry
    // shows a fresh single-use address, so the warning must reappear.
    LaunchedEffect(viewModel.visible) {
        if (!viewModel.visible) {
            warningAcknowledged = false
            warningVisible = false
            pendingAction = null
            copyGeneration = 0
            copyConfirmed = false
        }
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
                NetworkSection(
                    viewModel = viewModel,
                    copyConfirmed = copyConfirmed,
                    onShare = { requestAction(WarningGatedAction.Share) },
                    onCopy = { requestAction(WarningGatedAction.Copy) },
                    onConnect = { requestAction(WarningGatedAction.Connect) },
                )
                InfoSection()
            }

            Box(modifier = Modifier.align(Alignment.TopCenter)) {
                Box(modifier = Modifier.matchParentSize()) {
                    AuroraTopBarBackdrop(maskFadeStart = 0.5f)
                }
                ScreenNavBar(
                    title = "Receive from an\nEthereum address",
                    onLeading = onBack,
                    modifier = Modifier.padding(horizontal = 16.dp),
                ) {
                    GlassCircleButton(onClick = onHelpTap) {
                        // TODO(svg-asset: icon-question-line) — glyph placeholder.
                        BasicText(
                            text = "?",
                            style = TextStyle(
                                fontSize = 18.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = Color.White,
                            ),
                        )
                    }
                }
            }

            FloatingSheet(
                isPresented = warningVisible,
                onDismissRequest = { warningVisible = false },
            ) {
                OneTimeAddressWarningSheet(onGotIt = { acknowledgeWarning() })
            }
        }
    }
}

// MARK: - Network section (privacy card + address card + "or" + connect card)

@Composable
private fun NetworkSection(
    viewModel: ReceiveEthAddressViewModel,
    copyConfirmed: Boolean,
    onShare: () -> Unit,
    onCopy: () -> Unit,
    onConnect: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        PrivacyCard()
        StealthCard(viewModel, copyConfirmed, onShare, onCopy)
        OrDivisor()
        ConnectWalletCard(onConnect)
    }
}

@Composable
private fun PrivacyCard() {
    val shape = RoundedCornerShape(12.dp)
    Row(
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(
                Brush.horizontalGradient(
                    colors = listOf(
                        AppTheme.cardGradientStart.copy(alpha = 0.82f),
                        AppTheme.cardGradientEnd.copy(alpha = 0.82f),
                    ),
                ),
            )
            .border(1.dp, AppTheme.cardGradientStart, shape)
            .padding(24.dp),
    ) {
        Image(
            painter = painterResource(R.drawable.privacy_shield_eye),
            contentDescription = null,
            contentScale = ContentScale.Fit,
            modifier = Modifier.size(84.dp),
        )

        Column(
            verticalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.weight(1f),
        ) {
            BasicText(
                text = "Privacy by default",
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = (-0.22).sp,
                    color = AppTheme.primaryText,
                ),
            )
            BasicText(
                text = "This is a one-time unique address. It can't be linked to your zk.money @tag.",
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 12.sp,
                    color = AppTheme.primaryText,
                ),
            )
        }
    }
}

@Composable
private fun StealthCard(
    viewModel: ReceiveEthAddressViewModel,
    copyConfirmed: Boolean,
    onShare: () -> Unit,
    onCopy: () -> Unit,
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
            text = "Receive to this unique one-time address",
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 20.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = (-0.22).sp,
                color = AppTheme.primaryText,
                textAlign = TextAlign.Center,
            ),
        )

        AddressDetailCard(viewModel)
        ButtonRow(
            enabled = viewModel.depositAddress.isNotEmpty(),
            copyConfirmed = copyConfirmed,
            onShare = onShare,
            onCopy = onCopy,
        )
    }
}

@Composable
private fun AddressDetailCard(viewModel: ReceiveEthAddressViewModel) {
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
        DetailRow(label = "Address") {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(
                    text = truncatedAddress(viewModel.depositAddress),
                    style = senSemibold14(AppTheme.primaryText),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                // TODO(svg-asset: icon-file-copy-line) — glyph placeholder.
                BasicText(
                    text = "❐",
                    style = TextStyle(fontSize = 14.sp, color = AppTheme.primaryText),
                )
            }
        }
        DetailRow(label = "Token") {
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
                    text = viewModel.tokenSymbol,
                    style = senSemibold14(AppTheme.primaryText),
                )
            }
        }
        DetailRow(label = "Network") {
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
                    text = viewModel.networkName,
                    style = senSemibold14(AppTheme.primaryText),
                )
            }
        }
    }
}

@Composable
private fun DetailRow(label: String, trailing: @Composable () -> Unit) {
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

@Composable
private fun ButtonRow(
    enabled: Boolean,
    copyConfirmed: Boolean,
    onShare: () -> Unit,
    onCopy: () -> Unit,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (enabled) 1f else 0.5f),
    ) {
        // Share
        Row(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .weight(1f)
                .height(56.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.1f))
                .border(1.dp, Color.White.copy(alpha = 0.1f), CircleShape)
                .scaleClickable(enabled = enabled) { onShare() },
        ) {
            Spacer(modifier = Modifier.weight(1f))
            IconShape(
                path = IconShapes::shareForwardFillIconShapePath,
                tint = Color.White,
                modifier = Modifier.size(20.dp),
            )
            BasicText(text = "Share", style = senSemibold18())
            Spacer(modifier = Modifier.weight(1f))
        }

        // Copy
        Row(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .weight(1f)
                .height(56.dp)
                .clip(CircleShape)
                .background(AppTheme.purpleCyanGradient)
                .scaleClickable(enabled = enabled) { onCopy() },
        ) {
            Spacer(modifier = Modifier.weight(1f))
            if (copyConfirmed) {
                BasicText(
                    text = "✓",
                    style = TextStyle(
                        fontSize = 18.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Color.White,
                    ),
                )
            } else {
                // TODO(svg-asset: icon-file-copy-line) — glyph placeholder.
                BasicText(
                    text = "❐",
                    style = TextStyle(fontSize = 18.sp, color = Color.White),
                )
            }
            BasicText(text = if (copyConfirmed) "Copied!" else "Copy", style = senSemibold18())
            Spacer(modifier = Modifier.weight(1f))
        }
    }
}

@Composable
private fun OrDivisor() {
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

@Composable
private fun ConnectWalletCard(onConnect: () -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(AppTheme.cardSurface)
            .scaleClickable { onConnect() }
            .padding(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(48.dp)
                .clip(CircleShape)
                .background(AppTheme.purpleCyanGradient),
            contentAlignment = Alignment.Center,
        ) {
            // TODO(svg-asset: icon-wallet-line) — glyph placeholder.
            BasicText(
                text = "▣",
                style = TextStyle(fontSize = 18.sp, color = Color.White),
            )
        }

        Column(
            verticalArrangement = Arrangement.spacedBy(2.dp),
            modifier = Modifier.weight(1f),
        ) {
            BasicText(
                text = "Connect your mobile wallet",
                style = senSemibold14(AppTheme.primaryText),
            )
            BasicText(
                text = "Use WalletConnect, Rainbow, or MetaMask",
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 12.sp,
                    color = AppTheme.secondaryText,
                ),
            )
        }

        IconShape(
            path = IconShapes::chevronRightIconShapePath,
            tint = AppTheme.secondaryText,
            modifier = Modifier.size(width = 7.dp, height = 12.dp),
        )
    }
}

// MARK: - Additional information section

@Composable
private fun InfoSection() {
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = "Additional information",
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 16.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = 0.3.sp,
                brush = AppTheme.titleTextGradient,
            ),
        )
        OneTimeAddressInfoCard()
    }
}

// MARK: - Helpers

/** `0x4a88F2(...)3d6A9f` — first 8 + "(...)" + last 6, matching Figma. */
private fun truncatedAddress(address: String): String {
    if (address.isEmpty()) return "Generating…"
    if (address.length <= 14) return address
    return "${address.take(8)}(...)${address.takeLast(6)}"
}

private fun senSemibold14(color: Color) = TextStyle(
    fontFamily = AppFonts.sen,
    fontSize = 14.sp,
    fontWeight = FontWeight.SemiBold,
    color = color,
)

private fun senSemibold18() = TextStyle(
    fontFamily = AppFonts.sen,
    fontSize = 18.sp,
    fontWeight = FontWeight.SemiBold,
    color = Color.White,
)
