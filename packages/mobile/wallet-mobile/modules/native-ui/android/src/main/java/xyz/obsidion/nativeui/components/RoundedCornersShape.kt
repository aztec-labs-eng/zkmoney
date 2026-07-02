package xyz.obsidion.nativeui.components

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * Kotlin port of ios/Components/Shared/RoundedCornersShape.swift — a shape
 * that rounds only the requested corners (UIRectCorner analogue).
 */
enum class RectCorner { TopLeft, TopRight, BottomLeft, BottomRight }

val AllRectCorners: Set<RectCorner> = setOf(
    RectCorner.TopLeft, RectCorner.TopRight, RectCorner.BottomLeft, RectCorner.BottomRight,
)

fun RoundedCornersShape(radius: Dp, corners: Set<RectCorner>): RoundedCornerShape =
    RoundedCornerShape(
        topStart = if (RectCorner.TopLeft in corners) radius else 0.dp,
        topEnd = if (RectCorner.TopRight in corners) radius else 0.dp,
        bottomEnd = if (RectCorner.BottomRight in corners) radius else 0.dp,
        bottomStart = if (RectCorner.BottomLeft in corners) radius else 0.dp,
    )
