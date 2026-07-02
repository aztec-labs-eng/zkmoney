package xyz.obsidion.nativeui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.unit.dp

/**
 * Kotlin port of ios/Components/Backgrounds/ModalTopBarBackdrop.swift.
 *
 * Backdrop used behind sticky top bars in screens that live inside a
 * `ModalContainerView` (e.g. NewPayment, ManualTransfer, ConnectWallet,
 * WalletDetail, ClaimPaylink). It re-paints the modal's dark base and its
 * upper-left purple radial blob, then fades to clear at the bottom so
 * scrolling content slides under the nav bar and gradually disappears.
 *
 * The modal's gradient is centered at unit (0.19, 0) — y = 0 means the center
 * sits at the top edge regardless of the backdrop's own height, so no
 * reference-height scaling is needed (unlike [AuroraTopBarBackdrop]).
 */
@Composable
fun ModalTopBarBackdrop(
    maskFadeStart: Float = 0.5f,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .fillMaxSize()
            .verticalAlphaMask(
                0f to 1f,
                maskFadeStart to 1f,
                1f to 0f,
            )
            .drawBehind {
                drawRect(Color(0xFF0B0B0B))
                drawModalPurpleBlob()
            },
    )
}

/** The modal's upper-left purple radial blob (shared with ModalContainerView). */
internal fun DrawScope.drawModalPurpleBlob(alpha: Float = 1f) {
    val blob = Color(0xFF633AFF)
    drawRect(
        brush = Brush.radialGradient(
            colorStops = arrayOf(
                0f to blob.copy(alpha = 0.7f),
                0.25f to blob.copy(alpha = 0.5f),
                0.5f to blob.copy(alpha = 0.2f),
                1f to Color.Transparent,
            ),
            center = Offset(0.19f * size.width, 0f),
            radius = 620.dp.toPx(),
        ),
        alpha = alpha,
    )
}
