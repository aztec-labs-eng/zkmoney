package xyz.obsidion.nativeui.screens.payments.receivefrometh

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.ModalContainerView
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.components.cardContainer
import xyz.obsidion.nativeui.screens.onboarding.connectwallet.WalletItem
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/ReceiveFromEth/ReceiveWalletPickerContentView.swift.
 *
 * "Connect your mobile wallet" — Screen B of the Receive-from-an-Ethereum-address
 * flow (Figma node 7522-5521). A wallet picker: the user chooses Rainbow /
 * MetaMask / Coinbase / WalletConnect, which the React side connects through
 * the real WalletConnect / EIP-681 backend. Unlike the deposit-flow
 * ConnectWallet screen this has no "Transfer manually" button and lists
 * WalletConnect as a normal row.
 */
@Composable
fun ReceiveWalletPickerContentView(
    viewModel: ReceiveWalletPickerViewModel,
    onWalletTap: (String) -> Unit = {},
    onHelpTap: () -> Unit = {},
    onBack: () -> Unit = {},
) {
    ModalContainerView(isVisible = viewModel.visible) { _ ->
        Box(modifier = Modifier.fillMaxSize()) {
            AuroraBackground()

            Column(
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 24.dp)
                    .padding(top = 100.dp, bottom = 24.dp),
            ) {
                BasicText(
                    text = "Select a wallet",
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        color = AppTheme.secondaryText,
                    ),
                )

                viewModel.wallets.forEach { wallet ->
                    WalletRow(wallet = wallet, onTap = { onWalletTap(wallet.id) })
                }
            }

            Box(modifier = Modifier.align(Alignment.TopCenter)) {
                Box(modifier = Modifier.matchParentSize()) {
                    AuroraTopBarBackdrop(maskFadeStart = 0.5f)
                }
                ScreenNavBar(
                    title = "Connect your\nmobile wallet",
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
        }
    }
}

// MARK: - Wallet row

@Composable
private fun WalletRow(wallet: WalletItem, onTap: () -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .cardContainer()
            .scaleClickable { onTap() }
            .padding(12.dp),
    ) {
        WalletLogo(wallet)

        BasicText(
            text = wallet.name,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 16.sp,
                fontWeight = FontWeight.Bold,
                brush = AppTheme.titleTextGradient,
            ),
        )

        Spacer(modifier = Modifier.weight(1f))

        if (wallet.isRecent) {
            BasicText(
                text = "Recent",
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    color = AppTheme.accentGold,
                ),
            )
        }
    }
}

@Composable
private fun WalletLogo(wallet: WalletItem) {
    val logoRes = when (wallet.logoName) {
        // Bundled asset logos — used when the remote `imageUrl` is missing or a
        // placeholder and for the synthetic "Wallet Connect" row.
        "wallet-coinbase" -> R.drawable.wallet_coinbase
        "wallet-walletconnect" -> R.drawable.wallet_walletconnect
        else -> null
    }

    if (logoRes != null) {
        Image(
            painter = painterResource(logoRes),
            contentDescription = null,
            contentScale = ContentScale.Fit,
            modifier = Modifier.size(40.dp).clip(CircleShape),
        )
    } else {
        // TODO(remote-image): iOS renders wallet.imageUrl via AsyncImage; the
        // module has no image-loading dependency on Android yet, so rows
        // without a bundled logo show the placeholder circle.
        WalletLogoPlaceholder()
    }
}

@Composable
private fun WalletLogoPlaceholder() {
    Box(
        modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .background(Color.White.copy(alpha = 0.1f)),
    )
}
