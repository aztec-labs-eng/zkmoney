package xyz.obsidion.nativeui.screens.payments.receivefrometh

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of ios/Screens/Payments/ReceiveFromEth/ReceiveDetailContentView.swift.
 *
 * Host for the Receive-from-Ethereum received-transfer detail sheet. Mounted
 * as a full-screen overlay by the React flow on top of the (faded) amount
 * screen; draws the scrim + bottom-anchored [ReceiveDetailSheet] card with a
 * slide-up transition. Dismissed via the sheet's back button or a scrim tap
 * (`onClose`).
 */
@Composable
fun ReceiveDetailContentView(
    viewModel: ReceiveDetailViewModel,
    onClose: () -> Unit = {},
) {
    Box(modifier = Modifier.fillMaxSize()) {
        AnimatedVisibility(
            visible = viewModel.visible,
            enter = fadeIn(tween(250)),
            exit = fadeOut(tween(250)),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.75f))
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                    ) { onClose() },
            )
        }

        AnimatedVisibility(
            visible = viewModel.visible,
            enter = slideInVertically(tween(250)) { it } + fadeIn(tween(250)),
            exit = slideOutVertically(tween(250)) { it } + fadeOut(tween(250)),
            modifier = Modifier.align(Alignment.BottomCenter),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp)
                    .padding(bottom = 12.dp)
                    .clip(RoundedCornerShape(24.dp))
                    .background(AppTheme.sheetSurface),
            ) {
                ReceiveDetailSheet(
                    status = viewModel.status,
                    statusRemaining = viewModel.statusRemaining,
                    amount = viewModel.amount,
                    fromAddress = viewModel.fromAddress,
                    dateText = viewModel.dateText,
                    estimatedTime = viewModel.estimatedTime,
                    currency = viewModel.currency,
                    networkName = viewModel.networkName,
                    onClose = onClose,
                )
            }
        }
    }
}
