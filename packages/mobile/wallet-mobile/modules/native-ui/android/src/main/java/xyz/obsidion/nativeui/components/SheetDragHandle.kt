package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

/**
 * Kotlin port of ios/Components/Modal/SheetDragHandle.swift.
 *
 * 64×4 white capsule used as the top-of-sheet drag handle — the same handle
 * `SheetSurface` overlays, so every sheet shares one handle. Visual primitive
 * only — callers add their own padding and (for interactive sheets) their own
 * gesture handling.
 *
 * Default `opacity: 0.3` matches the `SheetSurface` handle.
 */
@Composable
fun SheetDragHandle(
    opacity: Float = 0.3f,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .size(width = 64.dp, height = 4.dp)
            .clip(CircleShape)
            .background(Color.White.copy(alpha = opacity)),
    )
}
