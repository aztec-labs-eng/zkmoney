package xyz.obsidion.nativeui.screens.activity.transactiondetail

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Screens/Activity/TransactionDetail/ActivityTxInfoTable.swift —
 * the translucent label/value table (Created on / Transaction ID and custom
 * override rows).
 */
@Composable
fun ActivityTxInfoTable(
    rows: List<ActivityTxInfoRow>,
    modifier: Modifier = Modifier,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(20.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Color.White.copy(alpha = 0.15f))
            .padding(vertical = 16.dp, horizontal = 12.dp),
    ) {
        rows.forEach { row ->
            InfoRowView(row)
        }
    }
}

/** Convenience overload mirroring the iOS `init(createdOn:transactionId:)`. */
@Composable
fun ActivityTxInfoTable(
    createdOn: String,
    transactionId: String,
    modifier: Modifier = Modifier,
) {
    ActivityTxInfoTable(
        rows = listOf(
            ActivityTxInfoRow(label = "Created on", value = createdOn),
            ActivityTxInfoRow(label = "Transaction ID", value = transactionId),
        ),
        modifier = modifier,
    )
}

@Composable
private fun InfoRowView(row: ActivityTxInfoRow) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 6.dp),
    ) {
        BasicText(
            text = row.label,
            style = AppTypography.appCaptionMedium.copy(color = Color.White),
        )
        Spacer(modifier = Modifier.weight(1f))
        Row(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BasicText(
                text = row.value,
                style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
            )
            if (row.opensExplorer) {
                // iOS uses SF "link" — mapped to the Figma-traced chain link.
                IconShape(
                    path = IconShapes::linkIconShapePath,
                    tint = AppTheme.secondaryText,
                    modifier = Modifier.size(10.dp),
                )
            }
        }
    }
}
