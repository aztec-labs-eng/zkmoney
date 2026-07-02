package xyz.obsidion.nativeui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Components/Shared/TransactionKindChip.swift — a small
 * `[label] [icon]` glass capsule configured per [HomeTransactionKind].
 */
@Composable
fun TransactionKindChip(
    kind: HomeTransactionKind,
    modifier: Modifier = Modifier,
) {
    val config = chipConfig(kind)

    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .liquidGlassCapsule(
                fallbackColor = config.fallbackFill,
                tintColor = config.tint,
                tintOpacity = config.tintOpacity,
                shadowColor = Color.Black.copy(alpha = 0.1f),
                shadowRadius = 4.dp,
            )
            .padding(horizontal = 8.dp, vertical = 2.dp),
    ) {
        if (config.iconLeading) {
            ChipIconView(config)
            ChipLabel(config)
        } else {
            ChipLabel(config)
            ChipIconView(config)
        }
    }
}

@Composable
private fun ChipLabel(config: ChipConfig) {
    BasicText(
        text = config.label,
        style = AppTypography.appMicro.copy(color = config.foreground),
    )
}

@Composable
private fun ChipIconView(config: ChipConfig) {
    when (config.icon) {
        is ChipIcon.SfSymbol -> SFSymbol(
            name = config.icon.name,
            tint = config.foreground,
            fontSize = 9.sp,
        )
        ChipIcon.DepositTray -> IconShape(
            path = IconShapes::depositTrayIconShapePath,
            tint = config.foreground,
            modifier = Modifier.size(12.dp),
        )
        ChipIcon.WithdrawTray -> IconShape(
            path = IconShapes::withdrawTrayIconShapePath,
            tint = config.foreground,
            modifier = Modifier.size(12.dp),
        )
    }
}

private sealed class ChipIcon {
    data class SfSymbol(val name: String) : ChipIcon()
    data object DepositTray : ChipIcon()
    data object WithdrawTray : ChipIcon()
}

private class ChipConfig(
    val label: String,
    val icon: ChipIcon,
    val iconLeading: Boolean,
    val foreground: Color,
    val tint: Color?,
    val tintOpacity: Float,
    val fallbackFill: Color,
)

private fun chipConfig(kind: HomeTransactionKind): ChipConfig {
    val gold = AppTheme.accentGold

    return when (kind) {
        HomeTransactionKind.Received -> ChipConfig(
            label = "Received",
            icon = ChipIcon.SfSymbol("arrowshape.turn.up.left.fill"),
            iconLeading = true,
            foreground = Color.White,
            tint = null,
            tintOpacity = 0f,
            fallbackFill = Color.White.copy(alpha = 0.03f),
        )
        HomeTransactionKind.Deposit -> ChipConfig(
            label = "Deposit",
            icon = ChipIcon.DepositTray,
            iconLeading = false,
            foreground = Color.White,
            tint = null,
            tintOpacity = 0f,
            fallbackFill = Color.White.copy(alpha = 0.03f),
        )
        HomeTransactionKind.Sent -> ChipConfig(
            label = "You sent",
            icon = ChipIcon.SfSymbol("arrowshape.turn.up.right.fill"),
            iconLeading = false,
            foreground = Color.White,
            tint = null,
            tintOpacity = 0f,
            fallbackFill = Color.White.copy(alpha = 0.03f),
        )
        HomeTransactionKind.Withdraw -> ChipConfig(
            label = "Withdrawal",
            icon = ChipIcon.WithdrawTray,
            iconLeading = false,
            foreground = Color.White,
            tint = null,
            tintOpacity = 0f,
            fallbackFill = Color.White.copy(alpha = 0.03f),
        )
        HomeTransactionKind.IncomingRequest -> ChipConfig(
            label = "You owe",
            icon = ChipIcon.SfSymbol("clock.fill"),
            iconLeading = false,
            foreground = gold,
            tint = gold,
            tintOpacity = 0.18f,
            fallbackFill = gold.copy(alpha = 0.08f),
        )
        HomeTransactionKind.OutgoingLink -> ChipConfig(
            label = "You send",
            icon = ChipIcon.SfSymbol("arrowshape.turn.up.right.fill"),
            iconLeading = false,
            foreground = gold,
            tint = gold,
            tintOpacity = 0.18f,
            fallbackFill = gold.copy(alpha = 0.08f),
        )
    }
}
