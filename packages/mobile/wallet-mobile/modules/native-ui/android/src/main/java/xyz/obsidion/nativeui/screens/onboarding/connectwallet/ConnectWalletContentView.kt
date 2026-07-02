package xyz.obsidion.nativeui.screens.onboarding.connectwallet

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
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import xyz.obsidion.nativeui.components.ModalContainerView
import xyz.obsidion.nativeui.components.ModalTopBarBackdrop
import xyz.obsidion.nativeui.components.PrimaryButtonStyle
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.components.cardContainer
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.TitleGradientText
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of
 * ios/Screens/Onboarding/ConnectWallet/ConnectWalletContentView.swift.
 *
 * "Connect a Wallet" modal: a scrollable wallet list inside a
 * [ModalContainerView], a synthetic Wallet Connect row, a dark "Transfer
 * manually" bottom CTA, and a sticky nav bar over a [ModalTopBarBackdrop].
 */
@Composable
fun ConnectWalletContentView(
    viewModel: ConnectWalletViewModel,
    onWalletTap: (String) -> Unit = {},
    onOtherWalletsTap: () -> Unit = {},
    onTransferManuallyTap: () -> Unit = {},
    onBack: () -> Unit = {},
) {
    val scope = rememberCoroutineScope()

    ModalContainerView(isVisible = viewModel.visible) { animateOut ->
        // Play the exit animation, then fire onBack once it has finished —
        // mirrors iOS's `dismissBack(animateOut:)`.
        val dismissBack: () -> Unit = {
            animateOut()
            scope.launch {
                delay(350)
                onBack()
            }
        }

        Box(modifier = Modifier.fillMaxSize()) {
            // Content
            Column(
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 24.dp)
                    .padding(top = 100.dp, bottom = 120.dp),
            ) {
                BasicText(
                    text = "Select a wallet",
                    style = AppTypography.appCaptionMedium.copy(brush = AppTheme.titleTextGradient),
                )

                viewModel.wallets.forEach { wallet ->
                    WalletRow(wallet = wallet, onTap = { onWalletTap(wallet.id) })
                }

                // WalletConnect / Other wallets row.
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .cardContainer()
                        .scaleClickable { onOtherWalletsTap() }
                        .padding(12.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(CircleShape)
                            .background(Color.White.copy(alpha = 0.1f)),
                        contentAlignment = Alignment.Center,
                    ) {
                        BasicText(
                            text = "...",
                            style = AppTypography.appSectionHead.copy(color = AppTheme.secondaryText),
                            modifier = Modifier.offset(y = (-2).dp),
                        )
                    }

                    TitleGradientText(text = "Wallet Connect", style = AppTypography.appCardTitle)
                }
            }

            // Bottom CTA (iOS: safeAreaInset bottom).
            PrimaryGradientButton(
                title = "Transfer manually",
                style = PrimaryButtonStyle.Dark,
                onClick = onTransferManuallyTap,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(horizontal = 24.dp)
                    .padding(bottom = 24.dp),
            )

            // Nav bar over the modal-blob backdrop.
            Box(modifier = Modifier.align(Alignment.TopCenter)) {
                Box(modifier = Modifier.matchParentSize()) {
                    ModalTopBarBackdrop(maskFadeStart = 0.5f)
                }
                ScreenNavBar(
                    title = "Connect a Wallet",
                    onLeading = dismissBack,
                    modifier = Modifier.padding(horizontal = 16.dp),
                )
            }
        }
    }
}

@Composable
private fun WalletRow(wallet: WalletItem, onTap: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier
            .fillMaxWidth()
            .cardContainer()
            .scaleClickable { onTap() }
            .padding(12.dp),
    ) {
        // Wallet icon.
        // TODO(remote-image): iOS renders wallet.imageUrl via AsyncImage; the
        // module has no image-loading dependency on Android yet, so every row
        // shows the placeholder circle until one is added (e.g. coil-compose).
        Box(
            modifier = Modifier
                .size(40.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.1f)),
        )

        TitleGradientText(text = wallet.name, style = AppTypography.appCardTitle)

        Spacer(modifier = Modifier.weight(1f))

        // Badges.
        if (wallet.isConnected) {
            Box(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(AppTheme.purpleCyanGradient)
                    .padding(horizontal = 8.dp, vertical = 2.dp),
            ) {
                BasicText(
                    text = "Connected",
                    style = AppTypography.appCaptionMedium.copy(color = Color.White),
                )
            }
        } else if (wallet.isRecent) {
            Box(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(Color(0xFF1A1A1A))
                    .border(1.dp, Color(0xFF2A2A2A), CircleShape)
                    .padding(horizontal = 8.dp, vertical = 2.dp),
            ) {
                BasicText(
                    text = "Recent",
                    style = AppTypography.appCaptionMedium.copy(color = Color.White),
                )
            }
        }
    }
}
