package xyz.obsidion.nativeui.screens.deposits.addfundssheet

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import xyz.obsidion.nativeui.components.SheetSurface
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Deposits/AddFundsSheet/AddFundsSheetContentView.swift.
 *
 * Frame-2 "Receive funds" sheet. A floating rounded card that animates up from
 * the bottom and floats above the tab bar over a dark scrim; drag down to
 * dismiss. Despite the legacy "AddFundsSheet" name, this is the
 * Receive-options modal (Figma frame 7302:7255).
 */

// MARK: - Wrapper view that observes the ViewModel

@Composable
fun AddFundsSheetWrapperView(
    viewModel: AddFundsSheetViewModel,
    onDismiss: () -> Unit = {},
    onSelectZkUser: () -> Unit = {},
    onConnectWalletTap: () -> Unit = {},
    onSelectPaymentLink: () -> Unit = {},
) {
    val configuration = LocalConfiguration.current
    val density = LocalDensity.current
    val screenHeightPx = with(density) { configuration.screenHeightDp.dp.toPx() }

    val scrimOpacity = remember { Animatable(0f) }
    val sheetOffset = remember { Animatable(screenHeightPx) }
    val dragOffset = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()

    fun animateDismiss() {
        scope.launch { scrimOpacity.animateTo(0f, tween(durationMillis = 200)) }
        scope.launch {
            dragOffset.snapTo(0f)
            sheetOffset.animateTo(
                screenHeightPx,
                spring(dampingRatio = 0.95f, stiffness = 380f),
            )
        }
        // Mirrors the iOS 0.35s asyncAfter before firing onDismiss. New
        // animate-ins cancel this coroutine via the Animatable interruption in
        // LaunchedEffect below (the visible flag flips first on re-entry).
        scope.launch {
            delay(350)
            onDismiss()
        }
    }

    androidx.compose.runtime.LaunchedEffect(viewModel.visible) {
        if (viewModel.visible) {
            launch { scrimOpacity.animateTo(0.75f, tween(durationMillis = 300)) }
            launch { sheetOffset.animateTo(0f, spring(dampingRatio = 0.92f, stiffness = 300f)) }
        } else if (scrimOpacity.value > 0f) {
            launch { scrimOpacity.animateTo(0f, tween(durationMillis = 200)) }
            launch { sheetOffset.animateTo(screenHeightPx, spring(dampingRatio = 0.95f, stiffness = 380f)) }
        }
    }

    val hitTestable = scrimOpacity.value > 0f

    Box(modifier = Modifier.fillMaxSize()) {
        // Dark scrim (frame-2 overlay: #030303 @ 75%).
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xFF030303).copy(alpha = scrimOpacity.value))
                .then(
                    if (hitTestable) {
                        Modifier.clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                        ) { animateDismiss() }
                    } else Modifier,
                ),
        )

        if (hitTestable) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(horizontal = 24.dp)
                    // Float the card above the bottom tab bar (pill + margin +
                    // safe area — iOS: safeAreaBottom + 96).
                    .padding(bottom = 130.dp)
                    .graphicsLayer {
                        translationY = sheetOffset.value + maxOf(dragOffset.value, 0f)
                    }
                    .pointerInput(Unit) {
                        var total = 0f
                        detectVerticalDragGestures(
                            onDragStart = { total = 0f },
                            onVerticalDrag = { _, dragAmount ->
                                total += dragAmount
                                if (total > 0f) scope.launch { dragOffset.snapTo(total) }
                            },
                            onDragEnd = {
                                if (dragOffset.value > 100.dp.toPx()) {
                                    animateDismiss()
                                } else {
                                    scope.launch {
                                        dragOffset.animateTo(
                                            0f,
                                            spring(dampingRatio = 0.9f, stiffness = 380f),
                                        )
                                    }
                                }
                            },
                            onDragCancel = {
                                scope.launch { dragOffset.animateTo(0f) }
                            },
                        )
                    },
            ) {
                AddFundsSheetContentView(
                    onSelectZkUser = { onSelectZkUser(); animateDismiss() },
                    onConnectWalletTap = { onConnectWalletTap(); animateDismiss() },
                    onSelectPaymentLink = { onSelectPaymentLink(); animateDismiss() },
                )
            }
        }
    }
}

// MARK: - Sheet Content

@Composable
fun AddFundsSheetContentView(
    onSelectZkUser: () -> Unit = {},
    onConnectWalletTap: () -> Unit = {},
    onSelectPaymentLink: () -> Unit = {},
) {
    SheetSurface {
        Column(
            verticalArrangement = Arrangement.spacedBy(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.padding(24.dp),
        ) {
            // Frame-2 title: white→#DEDEDE near-horizontal gradient + 0.3
            // tracking. Kept local rather than via the shared TitleGradientText
            // (white→#CACACA, diagonal, no tracking) so the shared token stays
            // untouched — mirrors the iOS comment.
            BasicText(
                text = "Receive funds",
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 24.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 0.3.sp,
                    textAlign = TextAlign.Center,
                    brush = Brush.horizontalGradient(
                        colors = listOf(Color.White, Color(0xFFDEDEDE)),
                    ),
                ),
            )

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                ReceiveOptionRow(
                    title = "From a zk.money user",
                    subtitle = "Share your @tag and let anyone on zk.money send to you privately.",
                    action = onSelectZkUser,
                ) {
                    // TODO(svg-asset: icon-at-line) — iOS renders the bundled
                    // SVG; placeholder glyph until a vector is traced.
                    BasicText(
                        text = "@",
                        style = TextStyle(
                            fontSize = 20.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = Color.White,
                        ),
                    )
                }

                ReceiveOptionRow(
                    title = "From an Ethereum address",
                    subtitle = "Receive from MetaMask, Coinbase, or any Ethereum wallet.",
                    action = onConnectWalletTap,
                ) {
                    // TODO(svg-asset: icon-wallet-line) — placeholder glyph.
                    BasicText(
                        text = "▣",
                        style = TextStyle(
                            fontSize = 18.sp,
                            fontWeight = FontWeight.Medium,
                            color = Color.White,
                        ),
                    )
                }

                ReceiveOptionRow(
                    title = "Via payment link",
                    subtitle = "Generate a shareable link. Anyone can pay you, no app needed.",
                    action = onSelectPaymentLink,
                ) {
                    IconShape(
                        path = IconShapes::chainLinkIconShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(20.dp),
                    )
                }
            }
        }
    }
}

// MARK: - Row

@Composable
private fun ReceiveOptionRow(
    title: String,
    subtitle: String,
    action: () -> Unit,
    icon: @Composable () -> Unit,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Color.White.copy(alpha = 0.05f))
            .scaleClickable { action() }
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
                    color = AppTheme.secondaryText,
                ),
            )
        }

        IconShape(
            path = IconShapes::chevronRightIconShapePath,
            tint = Color.White.copy(alpha = 0.5f),
            modifier = Modifier.size(width = 5.dp, height = 8.5.dp),
        )
    }
}
