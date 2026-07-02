package xyz.obsidion.nativeui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.shapes.IconShapes

/**
 * Android stand-in for SwiftUI `Image(systemName:)`. SF Symbols don't exist on
 * Android, so each symbol name used by the ported components maps to either a
 * Figma-traced [IconShapes] path (preferred) or a plain-text glyph placeholder.
 *
 * Glyph placeholders that should eventually get real vector icons:
 * // TODO(sf-symbol: trash.fill)          — rendered as "✕"
 * // TODO(sf-symbol: photo)               — rendered as "▢"
 * // TODO(sf-symbol: checkmark.seal.fill) — rendered as "✓"
 * // TODO(sf-symbol: qrcode)              — rendered with ScanIconShape (scan brackets, not a QR grid)
 * // TODO(sf-symbol: line.3.horizontal.decrease) — rendered as "☰"
 * // TODO(sf-symbol: hourglass)           — rendered as "⧗"
 * // TODO(sf-symbol: exclamation/info circle fills) — rendered as "!" / "ⓘ"
 */
@Composable
fun SFSymbol(
    name: String,
    modifier: Modifier = Modifier,
    tint: Color = Color.White,
    fontSize: TextUnit = 16.sp,
    fontWeight: FontWeight = FontWeight.Medium,
) {
    val shape = shapeFor(name)
    if (shape != null) {
        val sizeDp = with(LocalDensity.current) { fontSize.toDp() }
        Canvas(modifier = modifier.size(sizeDp)) {
            val p = shape.path(size)
            if (shape.evenOdd) p.fillType = PathFillType.EvenOdd
            drawPath(p, tint)
        }
    } else {
        BasicText(
            text = glyphFor(name),
            style = TextStyle(fontSize = fontSize, fontWeight = fontWeight, color = tint),
            modifier = modifier,
        )
    }
}

private class ShapeEntry(val evenOdd: Boolean = false, val path: (Size) -> Path)

private fun shapeFor(name: String): ShapeEntry? = when (name) {
    "person.fill" -> ShapeEntry { IconShapes.solidUserIconShapePath(it) }
    "person.crop.circle.fill" -> ShapeEntry(evenOdd = true) { IconShapes.profileSilhouetteIconShapePath(it) }
    "chevron.right" -> ShapeEntry { IconShapes.chevronRightIconShapePath(it) }
    "magnifyingglass" -> ShapeEntry { IconShapes.searchIconShapePath(it) }
    "message.fill" -> ShapeEntry { IconShapes.solidChatBubbleIconShapePath(it) }
    "paperplane.fill" -> ShapeEntry { IconShapes.paperAirplaneIconShapePath(it) }
    "house.fill" -> ShapeEntry { IconShapes.homeIconShapePath(it) }
    "clock.fill" -> ShapeEntry(evenOdd = true) { IconShapes.clockIconShapePath(it) }
    "arrow.up.arrow.down" -> ShapeEntry { IconShapes.paymentsArrowsIconShapePath(it) }
    "bell.fill" -> ShapeEntry { IconShapes.solidBellIconShapePath(it) }
    "qrcode" -> ShapeEntry { IconShapes.scanIconShapePath(it) } // TODO(sf-symbol: qrcode)
    "envelope.fill" -> ShapeEntry { IconShapes.mailFillIconShapePath(it) }
    "arrow.down" -> ShapeEntry { IconShapes.receiveIconShapePath(it) }
    else -> null
}

private fun glyphFor(name: String): String = when (name) {
    "xmark", "xmark.circle.fill", "xmark.octagon.fill" -> "✕"
    "checkmark", "checkmark.circle.fill", "checkmark.seal.fill" -> "✓" // TODO(sf-symbol: checkmark.seal.fill)
    "plus" -> "+"
    "at" -> "@"
    "pencil" -> "✎"
    "ellipsis" -> "…"
    "chevron.left" -> "‹"
    "delete.left" -> "⌫"
    "hourglass" -> "⧗" // TODO(sf-symbol: hourglass)
    "info.circle.fill" -> "ⓘ" // TODO(sf-symbol: info.circle.fill)
    "exclamationmark.circle.fill", "exclamationmark.triangle.fill", "exclamationmark.octagon.fill" -> "!" // TODO(sf-symbol: exclamation fills)
    "line.3.horizontal.decrease" -> "☰" // TODO(sf-symbol: line.3.horizontal.decrease)
    "trash.fill" -> "✕" // TODO(sf-symbol: trash.fill)
    "photo" -> "▢" // TODO(sf-symbol: photo)
    "arrowshape.turn.up.left.fill" -> "↩"
    "arrowshape.turn.up.right.fill" -> "↪"
    "arrowshape.left.fill" -> "←"
    "arrowshape.right.fill" -> "→"
    "arrow.up.circle.fill" -> "↑"
    "arrow.down.circle.fill" -> "↓"
    else -> "?" // TODO(sf-symbol: unmapped symbol)
}
