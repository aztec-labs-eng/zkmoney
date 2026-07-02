package xyz.obsidion.nativeui.screens.payments.contactdetail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.models.colorFromHex
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Screens/Payments/ContactDetail/ContactDetailEmptyState.swift.
 *
 * "No transactions yet" placeholder used in `ContactDetailContentView`.
 * Matches Figma node 3717:19045 — an invoice document (with a gradient corner
 * fold and three text lines) and a gradient "$" coin badge in the lower-right.
 */
@Composable
fun ContactDetailEmptyState(modifier: Modifier = Modifier) {
    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier,
    ) {
        Illustration()

        BasicText(
            text = "No transactions yet",
            style = AppTypography.appCardTitleMedium.copy(
                brush = Brush.linearGradient(
                    colors = listOf(Color.White, colorFromHex("#DEDEDE")),
                ),
            ),
        )
    }
}

/** zk.money purple→blue gradient stops shared by the corner fold and coin. */
private val zkGradientStops = arrayOf(
    0.269f to colorFromHex("#9907FF"),
    0.399f to colorFromHex("#8718FF"),
    0.529f to colorFromHex("#7529FF"),
    0.779f to colorFromHex("#2E6DFE"),
    1.0f to colorFromHex("#181818"),
)

/**
 * Composite laid out at the exact Figma offsets within a 117.94 x 121
 * bounding box: document at (0, 0), text lines at (9.12, 45.29), coin at
 * (77.16, 80.22).
 */
@Composable
private fun Illustration() {
    val strokeWidthPx = with(LocalDensity.current) { 0.869.dp.toPx() }
    val lineStroke = Stroke(width = strokeWidthPx, cap = StrokeCap.Round, join = StrokeJoin.Round)

    Box(modifier = Modifier.size(width = 117.94.dp, height = 121.dp)) {
        // Document (body + corner fold + text lines)
        Box(modifier = Modifier.size(width = 89.356.dp, height = 107.512.dp)) {
            IconShape(
                path = IconShapes::invoiceDocBodyShapePath,
                tint = Color.White.copy(alpha = 0.1f),
                modifier = Modifier.size(width = 89.356.dp, height = 107.512.dp),
            )
            Box(
                modifier = Modifier
                    .size(width = 89.356.dp, height = 107.512.dp)
                    .drawBehind {
                        // Figma userSpaceOnUse gradient mapped to unit points
                        // (0.620, -0.053) → (0.884, 0.244).
                        val brush = Brush.linearGradient(
                            colorStops = zkGradientStops,
                            start = Offset(0.620f * size.width, -0.053f * size.height),
                            end = Offset(0.884f * size.width, 0.244f * size.height),
                        )
                        drawPath(IconShapes.invoiceDocFoldShapePath(size), brush)
                    },
            )
            IconShape(
                path = IconShapes::invoiceLinesShapePath,
                tint = Color.White,
                style = lineStroke,
                modifier = Modifier
                    .offset(x = 9.12.dp, y = 45.29.dp)
                    .size(width = 71.11.dp, height = 20.312.dp),
            )
        }

        // "$" coin badge
        Box(
            modifier = Modifier
                .offset(x = 77.16.dp, y = 80.22.dp)
                .size(40.782.dp)
                .clip(CircleShape)
                .drawBehind {
                    drawRect(
                        Brush.linearGradient(
                            colorStops = zkGradientStops,
                            start = Offset(-0.257f * size.width, -0.256f * size.height),
                            end = Offset(0.851f * size.width, 0.971f * size.height),
                        ),
                    )
                },
            contentAlignment = Alignment.Center,
        ) {
            IconShape(
                path = IconShapes::dollarSignShapePath,
                tint = Color.White,
                style = lineStroke,
                modifier = Modifier.size(40.782.dp),
            )
        }
    }
}
