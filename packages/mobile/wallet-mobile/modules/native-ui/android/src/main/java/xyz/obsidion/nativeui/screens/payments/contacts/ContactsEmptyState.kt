package xyz.obsidion.nativeui.screens.payments.contacts

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.models.colorFromHex
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Screens/Payments/Contacts/ContactsEmptyState.swift.
 *
 * "No contacts yet" placeholder shown under the "All contacts" header in
 * `ContactsView` when the user has zero saved contacts. Matches Figma
 * 5603:2222 — a gradient person-card glyph with a frosted square offset to
 * its top-right, above a gradient title.
 */
@Composable
fun ContactsEmptyState(modifier: Modifier = Modifier) {
    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = 32.dp),
    ) {
        Illustration()

        BasicText(
            text = "No contacts yet",
            style = AppTypography.appCardTitleMedium.copy(
                brush = Brush.linearGradient(
                    colors = listOf(Color.White, colorFromHex("#DEDEDE")),
                ),
            ),
        )
    }
}

/**
 * Composite of the gradient person card and the frosted overlay square, laid
 * out at the exact Figma offsets (person at (0, 14.27), frosted at (15.94, 0))
 * within a 96.35 x 94.68 bounding box.
 */
@Composable
private fun Illustration() {
    Box(modifier = Modifier.size(width = 96.35.dp, height = 94.68.dp)) {
        PersonCard(modifier = Modifier.offset(x = 0.dp, y = 14.27.dp))

        Box(
            modifier = Modifier
                .offset(x = 15.94.dp, y = 0.dp)
                .size(80.41.dp)
                .clip(RoundedCornerShape(3.983.dp))
                .background(Color.White.copy(alpha = 0.1f)),
        )
    }
}

@Composable
private fun PersonCard(modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(3.983.dp)
    Box(
        modifier = modifier
            .size(80.41.dp)
            .clip(shape)
            .drawBehind {
                // Figma gradient, startPoint (-0.257, -0.256) → endPoint
                // (0.851, 0.971) in unit coordinates.
                drawRect(
                    Brush.linearGradient(
                        colorStops = arrayOf(
                            0.269f to colorFromHex("#9907FF"),
                            0.399f to colorFromHex("#8718FF"),
                            0.529f to colorFromHex("#7529FF"),
                            0.779f to colorFromHex("#2E6DFE"),
                            1.0f to colorFromHex("#181818"),
                        ),
                        start = Offset(-0.257f * size.width, -0.256f * size.height),
                        end = Offset(0.851f * size.width, 0.971f * size.height),
                    ),
                )
            },
        contentAlignment = Alignment.Center,
    ) {
        val strokeWidthPx = with(LocalDensity.current) { 0.797.dp.toPx() }
        IconShape(
            path = IconShapes::contactsPersonShapePath,
            tint = Color.White,
            style = Stroke(width = strokeWidthPx),
            modifier = Modifier.size(80.41.dp),
        )
    }
}
