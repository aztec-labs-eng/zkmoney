package xyz.obsidion.nativeui.screens.activity.transactiondetail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.models.colorFromHex
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Screens/Activity/TransactionDetail/ActivityTxDetailHeader.swift —
 * "Transaction details" title with the history-clock glyph and a trailing
 * glass close button.
 */
@Composable
fun ActivityTxDetailHeader(
    title: String = "Transaction details",
    onClose: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier.fillMaxWidth(),
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // iOS SF symbol "clock.arrow.circlepath" → Figma-traced history clock.
            IconShape(
                path = IconShapes::historyClockIconShapePath,
                tint = Color.White,
                modifier = Modifier.size(18.dp),
            )
            BasicText(
                text = title,
                style = AppTypography.appSectionHead.copy(
                    letterSpacing = 0.3.sp,
                    brush = Brush.linearGradient(
                        colors = listOf(Color.White, colorFromHex("#DEDEDE")),
                    ),
                ),
            )
        }

        Spacer(modifier = Modifier.weight(1f))

        GlassCircleButton(
            onClick = onClose,
            modifier = Modifier.testTag("tx-detail-close"),
        ) {
            SFSymbol(name = "xmark", tint = Color.White, fontSize = 16.sp)
        }
    }
}
