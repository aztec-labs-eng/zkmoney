package xyz.obsidion.nativeui.theme

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.liquidGlassCircle
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes

/**
 * Kotlin port of ios/Theme/IconCircle.swift — the 44dp glass circle used on
 * settings-style rows, plus the shared trailing chevron.
 */

/** 44dp glass circle containing an SF-symbol placeholder glyph. */
@Composable
fun IconCircle(
    systemName: String,
    size: Dp = 44.dp,
    glyphSize: Dp = 18.dp,
    modifier: Modifier = Modifier,
) {
    IconCircleChrome(size = size, modifier = modifier) {
        SFSymbol(
            name = systemName,
            tint = Color.White,
            fontSize = glyphSize.value.sp,
            fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold,
        )
    }
}

/** Same chrome as [IconCircle], hosting a custom icon composable. */
@Composable
fun IconCircleChrome(
    size: Dp = 44.dp,
    modifier: Modifier = Modifier,
    icon: @Composable () -> Unit,
) {
    Box(
        modifier = modifier
            .size(size)
            .liquidGlassCircle(
                fallbackColor = Color.White.copy(alpha = 0.20f),
                shadowColor = Color.Black.copy(alpha = 0.10f),
                shadowRadius = 8.dp,
            ),
        contentAlignment = Alignment.Center,
    ) {
        icon()
    }
}

/** Small chevron used in trailing position on settings rows. */
@Composable
fun RowChevron(modifier: Modifier = Modifier) {
    IconShape(
        path = IconShapes::chevronRightIconShapePath,
        tint = Color.White.copy(alpha = 0.5f),
        modifier = modifier.size(width = 5.dp, height = 8.5.dp),
    )
}
