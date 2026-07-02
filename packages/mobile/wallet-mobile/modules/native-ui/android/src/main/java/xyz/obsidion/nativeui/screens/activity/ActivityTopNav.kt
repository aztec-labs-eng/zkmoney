package xyz.obsidion.nativeui.screens.activity

import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.TopNavBar
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes

/**
 * Kotlin port of ios/Screens/Activity/ActivityTopNav.swift — the centered
 * "Activity" title with a leading back button. iOS renders the SF symbol
 * "arrow.left"; the Figma-traced back-arrow shape is the Android equivalent.
 */
@Composable
fun ActivityTopNav(
    title: String = "Activity",
    onBack: () -> Unit = {},
    onFilter: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    TopNavBar(
        title = title,
        modifier = modifier,
        leading = {
            GlassCircleButton(onClick = onBack) {
                IconShape(
                    path = IconShapes::backArrowShapePath,
                    tint = Color.White,
                    modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
                )
            }
        },
        trailing = {
            // Filter button intentionally hidden — no filter UI is wired up yet
            // (mirrors the commented-out TopNavIconButton on iOS).
        },
    )
}
