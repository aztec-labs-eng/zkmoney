package xyz.obsidion.nativeui.screens.payments

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import xyz.obsidion.nativeui.components.ChevronRight
import xyz.obsidion.nativeui.components.ListRow
import xyz.obsidion.nativeui.components.PaymentCard
import xyz.obsidion.nativeui.components.SheetSurface
import xyz.obsidion.nativeui.components.liquidGlassCircle
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.TitleGradientText
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/OnchainTransferSheetContentView.swift.
 *
 * "Onchain transfer" bottom sheet — a custom docked overlay (dark scrim +
 * slide-up card + drag-to-dismiss) offering Deposit / Withdraw rows.
 */
@Composable
fun OnchainTransferSheetWrapperView(
    viewModel: OnchainTransferSheetViewModel,
    onDismiss: (() -> Unit)? = null,
    onDepositTap: (() -> Unit)? = null,
    onWithdrawTap: (() -> Unit)? = null,
) {
    val density = LocalDensity.current
    val screenHeightPx = with(density) { LocalConfiguration.current.screenHeightDp.dp.toPx() }

    val scrimOpacity = remember { Animatable(0f) }
    val sheetOffset = remember { Animatable(screenHeightPx) }
    var dragOffset by remember { mutableFloatStateOf(0f) }
    var pendingDismissJob by remember { mutableStateOf<Job?>(null) }
    val scope = rememberCoroutineScope()

    fun animateDismiss() {
        pendingDismissJob?.cancel()
        scope.launch { scrimOpacity.animateTo(0f, tween(200)) }
        scope.launch {
            sheetOffset.animateTo(
                screenHeightPx,
                spring(dampingRatio = 0.95f, stiffness = Spring.StiffnessMediumLow),
            )
            dragOffset = 0f
        }
        pendingDismissJob = scope.launch {
            delay(350)
            onDismiss?.invoke()
        }
    }

    LaunchedEffect(viewModel.visible) {
        if (viewModel.visible) {
            pendingDismissJob?.cancel()
            pendingDismissJob = null
            launch { scrimOpacity.animateTo(0.85f, tween(300)) }
            launch {
                sheetOffset.animateTo(0f, spring(dampingRatio = 0.92f, stiffness = Spring.StiffnessMediumLow))
            }
        } else if (scrimOpacity.value > 0f) {
            animateDismiss()
        }
    }

    val interactive = scrimOpacity.value > 0f

    Box(modifier = Modifier.fillMaxSize()) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = scrimOpacity.value))
                .then(
                    if (interactive) {
                        Modifier.clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                        ) { animateDismiss() }
                    } else {
                        Modifier
                    },
                ),
        )

        Column(
            verticalArrangement = Arrangement.Bottom,
            modifier = Modifier.fillMaxSize(),
        ) {
            Box(
                modifier = Modifier
                    .graphicsLayer { translationY = sheetOffset.value + maxOf(dragOffset, 0f) }
                    .pointerInput(interactive) {
                        var total = 0f
                        detectVerticalDragGestures(
                            onDragStart = { total = 0f },
                            onVerticalDrag = { _, dragAmount ->
                                if (!interactive) return@detectVerticalDragGestures
                                total += dragAmount
                                if (total > 0f) dragOffset = total
                            },
                            onDragEnd = {
                                if (!interactive) return@detectVerticalDragGestures
                                if (dragOffset > with(density) { 100.dp.toPx() }) {
                                    animateDismiss()
                                } else {
                                    dragOffset = 0f
                                }
                            },
                            onDragCancel = { dragOffset = 0f },
                        )
                    },
            ) {
                OnchainTransferSheetContentView(
                    onDepositTap = {
                        onDepositTap?.invoke()
                        animateDismiss()
                    },
                    onWithdrawTap = {
                        onWithdrawTap?.invoke()
                        animateDismiss()
                    },
                )
            }
        }
    }
}

@Composable
private fun OnchainTransferSheetContentView(
    onDepositTap: (() -> Unit)? = null,
    onWithdrawTap: (() -> Unit)? = null,
) {
    // Float above the bottom (rounded all corners, side + bottom margins),
    // like the other sheets, rather than docking flush.
    Box(
        modifier = Modifier
            .padding(horizontal = 12.dp)
            .navigationBarsPadding()
            .padding(bottom = 12.dp),
    ) {
        SheetSurface {
            Column(modifier = Modifier.fillMaxWidth()) {
                // Top spacer clears the floating drag handle (overlaid 8dp from top).
                Spacer(modifier = Modifier.height(25.dp))

                Column(
                    verticalArrangement = Arrangement.spacedBy(24.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 24.dp)
                        .padding(bottom = 32.dp),
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        TitleGradientText(
                            text = "Onchain transfer",
                            style = TextStyle(
                                fontFamily = AppFonts.sen,
                                fontSize = 32.sp,
                                fontWeight = FontWeight.SemiBold,
                            ),
                        )

                        BasicText(
                            text = "Deposit or withdraw USDC to any wallet",
                            style = AppTypography.appBody.copy(color = AppTheme.secondaryText),
                            modifier = Modifier.padding(vertical = 4.dp),
                        )
                    }

                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        TransferRow(
                            title = "Deposit funds",
                            description = "Deposit or withdraw USDC to any wallet",
                            iconPath = ::depositFundsIconShapePath,
                            onClick = { onDepositTap?.invoke() },
                        )

                        TransferRow(
                            title = "Withdraw funds",
                            description = "Deposit or withdraw USDC to any wallet",
                            iconPath = ::withdrawFundsIconShapePath,
                            onClick = { onWithdrawTap?.invoke() },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TransferRow(
    title: String,
    description: String,
    iconPath: (Size) -> Path,
    onClick: () -> Unit,
) {
    Box(modifier = Modifier.scaleClickable(onClick = onClick)) {
        PaymentCard {
            ListRow(
                title = title,
                subtitle = description,
                leading = {
                    OnchainTransferMethodIcon {
                        IconShape(
                            path = iconPath,
                            tint = Color.White,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                },
                trailing = { ChevronRight() },
            )
        }
    }
}

@Composable
private fun OnchainTransferMethodIcon(content: @Composable () -> Unit) {
    Box(
        modifier = Modifier
            .size(44.dp)
            .liquidGlassCircle(
                fallbackColor = Color.White.copy(alpha = 0.03f),
                shadowColor = Color.Black.copy(alpha = 0.1f),
                shadowRadius = 8.6.dp,
            ),
        contentAlignment = Alignment.Center,
    ) {
        content()
    }
}

// MARK: - Icon shapes (traced from the Swift `Shape` paths, 20×20 viewBox)

private fun depositFundsIconShapePath(size: Size): Path {
    val sx = size.width / 20f
    val sy = size.height / 20f
    val p = Path()
    // Tray
    p.moveTo(3.333f * sx, 15.833f * sy)
    p.lineTo(16.667f * sx, 15.833f * sy)
    p.lineTo(16.667f * sx, 10f * sy)
    p.lineTo(18.333f * sx, 10f * sy)
    p.lineTo(18.333f * sx, 16.667f * sy)
    p.cubicTo(18.333f * sx, 17.127f * sy, 17.96f * sx, 17.5f * sy, 17.5f * sx, 17.5f * sy)
    p.lineTo(2.5f * sx, 17.5f * sy)
    p.cubicTo(2.04f * sx, 17.5f * sy, 1.667f * sx, 17.127f * sy, 1.667f * sx, 16.667f * sy)
    p.lineTo(1.667f * sx, 10f * sy)
    p.lineTo(3.333f * sx, 10f * sy)
    p.lineTo(3.333f * sx, 15.833f * sy)
    p.close()
    // Down arrow
    p.moveTo(11.667f * sx, 7.5f * sy)
    p.lineTo(15.833f * sx, 7.5f * sy)
    p.lineTo(10f * sx, 13.333f * sy)
    p.lineTo(4.167f * sx, 7.5f * sy)
    p.lineTo(8.333f * sx, 7.5f * sy)
    p.lineTo(8.333f * sx, 2.5f * sy)
    p.lineTo(11.667f * sx, 2.5f * sy)
    p.lineTo(11.667f * sx, 7.5f * sy)
    p.close()
    return p
}

private fun withdrawFundsIconShapePath(size: Size): Path {
    val sx = size.width / 20f
    val sy = size.height / 20f
    val p = Path()
    // Tray
    p.moveTo(3.333f * sx, 15.833f * sy)
    p.lineTo(16.667f * sx, 15.833f * sy)
    p.lineTo(16.667f * sx, 10f * sy)
    p.lineTo(18.333f * sx, 10f * sy)
    p.lineTo(18.333f * sx, 16.667f * sy)
    p.cubicTo(18.333f * sx, 17.127f * sy, 17.96f * sx, 17.5f * sy, 17.5f * sx, 17.5f * sy)
    p.lineTo(2.5f * sx, 17.5f * sy)
    p.cubicTo(2.04f * sx, 17.5f * sy, 1.667f * sx, 17.127f * sy, 1.667f * sx, 16.667f * sy)
    p.lineTo(1.667f * sx, 10f * sy)
    p.lineTo(3.333f * sx, 10f * sy)
    p.lineTo(3.333f * sx, 15.833f * sy)
    p.close()
    // Up arrow
    p.moveTo(11.667f * sx, 7.5f * sy)
    p.lineTo(11.667f * sx, 12.5f * sy)
    p.lineTo(8.333f * sx, 12.5f * sy)
    p.lineTo(8.333f * sx, 7.5f * sy)
    p.lineTo(4.167f * sx, 7.5f * sy)
    p.lineTo(10f * sx, 1.667f * sy)
    p.lineTo(15.833f * sx, 7.5f * sy)
    p.lineTo(11.667f * sx, 7.5f * sy)
    p.close()
    return p
}
