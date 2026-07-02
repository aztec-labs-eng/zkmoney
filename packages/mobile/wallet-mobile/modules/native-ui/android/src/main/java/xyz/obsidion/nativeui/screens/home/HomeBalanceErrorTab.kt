package xyz.obsidion.nativeui.screens.home

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Home/HomeBalanceErrorTab.swift — the pink
 * "couldn't load your balance" banner with Close / Report actions.
 */
@Composable
fun HomeBalanceErrorTab(
    message: String,
    closeTitle: String = "Close",
    reportTitle: String = "Report",
    onClose: () -> Unit,
    onReport: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val errorColor = AppTheme.accentPink
    val shape = RoundedCornerShape(8.dp)

    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(errorColor.copy(alpha = 0.1f))
            .border(1.dp, errorColor.copy(alpha = 0.1f), shape)
            .padding(10.dp),
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.Top,
        ) {
            SFSymbol(
                name = "exclamationmark.triangle.fill",
                tint = errorColor,
                fontSize = 14.sp,
                modifier = Modifier.padding(top = 1.dp),
            )

            BasicText(
                text = message,
                style = AppTypography.appBodyMedium.copy(color = errorColor),
            )
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(CircleShape)
                    .background(Color.White.copy(alpha = 0.05f))
                    .scaleClickable(onClick = onClose)
                    .padding(vertical = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                BasicText(
                    text = closeTitle,
                    style = AppTypography.appBodySemibold.copy(
                        color = Color.White,
                        textAlign = TextAlign.Center,
                    ),
                )
            }

            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(CircleShape)
                    .background(AppTheme.purpleCyanGradient)
                    .scaleClickable(onClick = onReport)
                    .padding(vertical = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                BasicText(
                    text = reportTitle,
                    style = AppTypography.appBodySemibold.copy(
                        color = Color.White,
                        textAlign = TextAlign.Center,
                    ),
                )
            }
        }
    }
}
