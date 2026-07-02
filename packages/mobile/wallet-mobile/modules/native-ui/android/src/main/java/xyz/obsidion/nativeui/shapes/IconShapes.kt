package xyz.obsidion.nativeui.shapes

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin

// Kotlin port of ios/Shapes/IconShapes.swift. Every SwiftUI `<Name>: Shape`
// struct becomes `IconShapes.<name>Path(size)`. Coordinates mirror the Swift
// normalized-rect math exactly (viewBox scale factors sx/sy).

private fun Path.moveTo(p: Offset) = moveTo(p.x, p.y)
private fun Path.lineTo(p: Offset) = lineTo(p.x, p.y)
private fun Path.cubicTo(c1: Offset, c2: Offset, end: Offset) =
    cubicTo(c1.x, c1.y, c2.x, c2.y, end.x, end.y)

/**
 * Canvas renderer for [IconShapes] path builders — the Compose analogue of
 * SwiftUI's `SomeIconShape().fill(...)`. Pass [brush] for gradient fills,
 * else [tint]; set [style] to [Stroke] for line-style icons that iOS strokes.
 */
@Composable
fun IconShape(
    path: (Size) -> Path,
    modifier: Modifier = Modifier,
    tint: Color = Color.White,
    brush: Brush? = null,
    style: androidx.compose.ui.graphics.drawscope.DrawStyle = Fill,
    evenOdd: Boolean = false,
) {
    Canvas(modifier = modifier) {
        val p = path(size)
        if (evenOdd) p.fillType = androidx.compose.ui.graphics.PathFillType.EvenOdd
        if (brush != null) drawPath(p, brush, style = style) else drawPath(p, tint, style = style)
    }
}

object IconShapes {


    // MARK: - Nav Bar Icons

    // Magnifying glass search icon (16.8x16.8 viewBox)
    fun searchIconShapePath(size: Size): Path {
        val sx = size.width / 16.8f
        val sy = size.height / 16.8f
        val p = Path()
        p.moveTo(7.351f*sx, 0f)
        p.cubicTo(11.41f*sx, 0f, 14.7f*sx, 3.291f*sy, 14.7f*sx, 7.351f*sy)
        p.cubicTo(14.7f*sx, 9.096f*sy, 14.091f*sx, 10.701f*sy, 13.074f*sx, 11.961f*sy)
        p.lineTo(16.569f*sx, 15.456f*sy)
        p.cubicTo(16.877f*sx, 15.764f*sy, 16.877f*sx, 16.262f*sy, 16.569f*sx, 16.569f*sy)
        p.cubicTo(16.262f*sx, 16.877f*sy, 15.764f*sx, 16.877f*sy, 15.456f*sx, 16.569f*sy)
        p.lineTo(11.961f*sx, 13.074f*sy)
        p.cubicTo(10.701f*sx, 14.091f*sy, 9.096f*sx, 14.7f*sy, 7.351f*sx, 14.7f*sy)
        p.cubicTo(3.291f*sx, 14.7f*sy, 0f, 11.41f*sy, 0f, 7.351f*sy)
        p.cubicTo(0f, 3.291f*sy, 3.291f*sx, 0f, 7.351f*sx, 0f)
        p.close()
        // Inner circle cutout
        p.moveTo(7.351f*sx, 1.575f*sy)
        p.cubicTo(4.161f*sx, 1.575f*sy, 1.575f*sx, 4.161f*sy, 1.575f*sx, 7.351f*sy)
        p.cubicTo(1.575f*sx, 10.54f*sy, 4.161f*sx, 13.125f*sy, 7.351f*sx, 13.125f*sy)
        p.cubicTo(8.945f*sx, 13.125f*sy, 10.388f*sx, 12.48f*sy, 11.434f*sx, 11.434f*sy)
        p.cubicTo(12.48f*sx, 10.388f*sy, 13.125f*sx, 8.945f*sy, 13.125f*sx, 7.351f*sy)
        p.cubicTo(13.125f*sx, 4.161f*sy, 10.54f*sx, 1.575f*sy, 7.351f*sx, 1.575f*sy)
        p.close()
        return p
    }

    // Notification-3-Line (Streamline Remix) bell — line-style outline with clapper (24x24 viewBox).
    fun bellIconShapePath(size: Size): Path {
        val sx = size.width / 24f
        val sy = size.height / 24f
        val p = Path()
        // Outer outline (CCW): horizontal bar at base, then up the left arm, over the dome, down the right.
        p.moveTo(20f*sx, 17f*sy)
        p.lineTo(22f*sx, 17f*sy)
        p.lineTo(22f*sx, 19f*sy)
        p.lineTo(2f*sx, 19f*sy)
        p.lineTo(2f*sx, 17f*sy)
        p.lineTo(4f*sx, 17f*sy)
        p.lineTo(4f*sx, 10f*sy)
        p.cubicTo(4f*sx, 5.5817f*sy, 7.5817f*sx, 2f*sy, 12f*sx, 2f*sy)
        p.cubicTo(16.4183f*sx, 2f*sy, 20f*sx, 5.5817f*sy, 20f*sx, 10f*sy)
        p.lineTo(20f*sx, 17f*sy)
        p.close()
        // Inner cutout (CW) — non-zero fill rule cancels with the outer, producing the donut outline.
        p.moveTo(18f*sx, 17f*sy)
        p.lineTo(18f*sx, 10f*sy)
        p.cubicTo(18f*sx, 6.6863f*sy, 15.3137f*sx, 4f*sy, 12f*sx, 4f*sy)
        p.cubicTo(8.6863f*sx, 4f*sy, 6f*sx, 6.6863f*sy, 6f*sx, 10f*sy)
        p.lineTo(6f*sx, 17f*sy)
        p.lineTo(18f*sx, 17f*sy)
        p.close()
        // Clapper bar below the bell
        p.moveTo(9f*sx, 21f*sy)
        p.lineTo(15f*sx, 21f*sy)
        p.lineTo(15f*sx, 23f*sy)
        p.lineTo(9f*sx, 23f*sy)
        p.close()
        return p
    }

    // Qr-Scan-2-Line (Streamline Remix) — four line-style corner brackets plus a horizontal scan line (24x24 viewBox).
    fun scanIconShapePath(size: Size): Path {
        val sx = size.width / 24f
        val sy = size.height / 24f
        val p = Path()
        // Top-right bracket: M15 3 H21 V8 H19 V5 H15 Z
        p.moveTo(15f*sx, 3f*sy)
        p.lineTo(21f*sx, 3f*sy)
        p.lineTo(21f*sx, 8f*sy)
        p.lineTo(19f*sx, 8f*sy)
        p.lineTo(19f*sx, 5f*sy)
        p.lineTo(15f*sx, 5f*sy)
        p.close()
        // Top-left bracket: M9 3 V5 H5 V8 H3 V3 Z
        p.moveTo(9f*sx, 3f*sy)
        p.lineTo(9f*sx, 5f*sy)
        p.lineTo(5f*sx, 5f*sy)
        p.lineTo(5f*sx, 8f*sy)
        p.lineTo(3f*sx, 8f*sy)
        p.lineTo(3f*sx, 3f*sy)
        p.close()
        // Bottom-right bracket: M15 21 V19 H19 V16 H21 V21 Z
        p.moveTo(15f*sx, 21f*sy)
        p.lineTo(15f*sx, 19f*sy)
        p.lineTo(19f*sx, 19f*sy)
        p.lineTo(19f*sx, 16f*sy)
        p.lineTo(21f*sx, 16f*sy)
        p.lineTo(21f*sx, 21f*sy)
        p.close()
        // Bottom-left bracket: M9 21 H3 V16 H5 V19 H9 Z
        p.moveTo(9f*sx, 21f*sy)
        p.lineTo(3f*sx, 21f*sy)
        p.lineTo(3f*sx, 16f*sy)
        p.lineTo(5f*sx, 16f*sy)
        p.lineTo(5f*sx, 19f*sy)
        p.lineTo(9f*sx, 19f*sy)
        p.close()
        // Center scan line: M3 11 H21 V13 H3 Z
        p.moveTo(3f*sx, 11f*sy)
        p.lineTo(21f*sx, 11f*sy)
        p.lineTo(21f*sx, 13f*sy)
        p.lineTo(3f*sx, 13f*sy)
        p.close()
        return p
    }

    // Eye-Fill (Streamline Remix) — almond eye outline with a hollow iris ring
    // and a solid pupil (24x24 viewBox). Three subpaths whose winding directions
    // (almond CW, iris-ring CCW → hole, pupil CW → solid) produce the ring+pupil
    // look under the default non-zero fill rule. Used by the balance visibility
    // toggle. The glyph spans x 1.181–22.819, y 3–21 — matching the Figma node's
    // 4.92%×12.5% inset.
    fun eyeFillIconShapePath(size: Size): Path {
        val sx = size.width / 24f
        val sy = size.height / 24f
        fun pt(x: Float, y: Float) = Offset(x * sx, y * sy)
        val p = Path()

        // Outer almond (clockwise).
        p.moveTo(pt(12f, 3f))
        p.cubicTo(pt(17.392f, 3f), pt(21.878f, 6.88f), pt(22.819f, 12f))
        p.cubicTo(pt(21.879f, 17.12f), pt(17.392f, 21f), pt(12f, 21f))
        p.cubicTo(pt(6.608f, 21f), pt(2.122f, 17.12f), pt(1.181f, 12f))
        p.cubicTo(pt(2.121f, 6.88f), pt(6.608f, 3f), pt(12f, 3f))
        p.close()

        // Iris ring, radius 5 (counter-clockwise → punches a hole).
        p.moveTo(pt(12f, 17f))
        p.cubicTo(pt(14.761f, 17f), pt(17f, 14.761f), pt(17f, 12f))
        p.cubicTo(pt(17f, 9.239f), pt(14.761f, 7f), pt(12f, 7f))
        p.cubicTo(pt(9.239f, 7f), pt(7f, 9.239f), pt(7f, 12f))
        p.cubicTo(pt(7f, 14.761f), pt(9.239f, 17f), pt(12f, 17f))
        p.close()

        // Pupil, radius 3 (clockwise → fills back in).
        p.moveTo(pt(12f, 15f))
        p.cubicTo(pt(10.343f, 15f), pt(9f, 13.657f), pt(9f, 12f))
        p.cubicTo(pt(9f, 10.343f), pt(10.343f, 9f), pt(12f, 9f))
        p.cubicTo(pt(13.657f, 9f), pt(15f, 10.343f), pt(15f, 12f))
        p.cubicTo(pt(15f, 13.657f), pt(13.657f, 15f), pt(12f, 15f))
        p.close()

        return p
    }

    // Diagonal strike-through line (top-left → bottom-right) in a 24x24 viewBox,
    // matching the slash direction of Remix `eye-off`. Stroked by the consumer —
    // the balance toggle pairs it with `EyeFillIconShape` for the hidden state.
    fun eyeSlashLineShapePath(size: Size): Path {
        val sx = size.width / 24f
        val sy = size.height / 24f
        val p = Path()
        p.moveTo(3.5f*sx, 3.5f*sy)
        p.lineTo(20.5f*sx, 20.5f*sy)
        return p
    }

    // MARK: - Tab Bar Icons

    // Home icon — matches Figma tab-bar home asset (viewBox 22 x 19.6486).
    // Pitched roof + rectangular base with rounded bottom corners and a
    // small "doormat" rectangle inside.
    fun homeIconShapePath(size: Size): Path {
        val sx = size.width / 22f
        val sy = size.height / 19.6486f
        val p = Path()

        // Outer house outline.
        p.moveTo(19f*sx, 18.6486f*sy)
        p.cubicTo(19f*sx, 19.2009f*sy, 18.5523f*sx, 19.6486f*sy, 18f*sx, 19.6486f*sy)
        p.lineTo(4f*sx, 19.6486f*sy)
        p.cubicTo(3.44772f*sx, 19.6486f*sy, 3f*sx, 19.2009f*sy, 3f*sx, 18.6486f*sy)
        p.lineTo(3f*sx, 9.64856f*sy)
        p.lineTo(0f, 9.64856f*sy)
        p.lineTo(10.3273f*sx, 0.260062f*sy)
        p.cubicTo(10.7087f*sx, -0.0866875f*sy, 11.2913f*sx, -0.0866875f*sy, 11.6727f*sx, 0.260062f*sy)
        p.lineTo(22f*sx, 9.64856f*sy)
        p.lineTo(19f*sx, 9.64856f*sy)
        p.lineTo(19f*sx, 18.6486f*sy)
        p.close()

        // Small horizontal "doormat" rectangle inside the house.
        p.moveTo(7f*sx, 13.6486f*sy)
        p.lineTo(7f*sx, 15.6486f*sy)
        p.lineTo(15f*sx, 15.6486f*sy)
        p.lineTo(15f*sx, 13.6486f*sy)
        p.close()
        return p
    }

    // Paper airplane send icon (19.225x17.134 viewBox)
    fun sendIconShapePath(size: Size): Path {
        val sx = size.width / 19.225f
        val sy = size.height / 17.134f
        val p = Path()
        p.moveTo(1.298f*sx, 0.013f*sy)
        p.cubicTo(7.847f*sx, 1.031f*sy, 13.835f*sx, 3.744f*sy, 18.799f*sx, 7.686f*sy)
        p.cubicTo(19.068f*sx, 7.9f*sy, 19.225f*sx, 8.224f*sy, 19.225f*sx, 8.567f*sy)
        p.cubicTo(19.225f*sx, 8.91f*sy, 19.068f*sx, 9.235f*sy, 18.799f*sx, 9.448f*sy)
        p.cubicTo(13.835f*sx, 13.391f*sy, 7.847f*sx, 16.103f*sy, 1.298f*sx, 17.121f*sy)
        p.cubicTo(0.898f*sx, 17.183f*sy, 0.495f*sx, 17.026f*sy, 0.244f*sx, 16.709f*sy)
        p.cubicTo(-0.008f*sx, 16.392f*sy, -0.07f*sx, 15.964f*sy, 0.082f*sx, 15.589f*sy)
        p.lineTo(2.081f*sx, 10.631f*sy)
        p.cubicTo(2.309f*sx, 10.063f*sy, 2.86f*sx, 9.691f*sy, 3.471f*sx, 9.691f*sy)
        p.lineTo(9.37f*sx, 9.691f*sy)
        p.cubicTo(9.991f*sx, 9.691f*sy, 10.495f*sx, 9.187f*sy, 10.495f*sx, 8.566f*sy)
        p.cubicTo(10.494f*sx, 7.945f*sy, 9.991f*sx, 7.441f*sy, 9.37f*sx, 7.441f*sy)
        p.lineTo(3.471f*sx, 7.441f*sy)
        p.cubicTo(2.859f*sx, 7.441f*sy, 2.308f*sx, 7.07f*sy, 2.08f*sx, 6.503f*sy)
        p.lineTo(0.082f*sx, 1.546f*sy)
        p.cubicTo(-0.07f*sx, 1.17f*sy, -0.008f*sx, 0.742f*sy, 0.244f*sx, 0.425f*sy)
        p.cubicTo(0.495f*sx, 0.109f*sy, 0.898f*sx, -0.049f*sy, 1.298f*sx, 0.013f*sy)
        p.close()
        return p
    }

    // Clock activity icon (21x21 viewBox)
    fun clockIconShapePath(size: Size): Path {
        val sx = size.width / 21f
        val sy = size.height / 21f
        val p = Path()
        p.moveTo(10.5f*sx, 0f)
        p.cubicTo(16.299f*sx, 0f, 21f*sx, 4.701f*sy, 21f*sx, 10.5f*sy)
        p.cubicTo(21f*sx, 16.299f*sy, 16.299f*sx, 21f*sy, 10.5f*sx, 21f*sy)
        p.cubicTo(4.701f*sx, 21f*sy, 0f, 16.299f*sy, 0f, 10.5f*sy)
        p.cubicTo(0f, 4.701f*sy, 4.701f*sx, 0f, 10.5f*sx, 0f)
        p.close()
        // Inner clock hands cutout
        p.moveTo(10.5f*sx, 3f*sy)
        p.cubicTo(9.879f*sx, 3f*sy, 9.375f*sx, 3.504f*sy, 9.375f*sx, 4.125f*sy)
        p.lineTo(9.375f*sx, 10.5f*sy)
        p.cubicTo(9.375f*sx, 11.121f*sy, 9.879f*sx, 11.625f*sy, 10.5f*sx, 11.625f*sy)
        p.lineTo(15.375f*sx, 11.625f*sy)
        p.cubicTo(15.996f*sx, 11.625f*sy, 16.5f*sx, 11.121f*sy, 16.5f*sx, 10.5f*sy)
        p.cubicTo(16.5f*sx, 9.879f*sy, 15.996f*sx, 9.375f*sy, 15.375f*sx, 9.375f*sy)
        p.lineTo(11.625f*sx, 9.375f*sy)
        p.lineTo(11.625f*sx, 4.125f*sy)
        p.cubicTo(11.625f*sx, 3.504f*sy, 11.121f*sx, 3f*sy, 10.5f*sx, 3f*sy)
        p.close()
        return p
    }

    // History-clock icon (viewBox 20 x 20) — clock face circle with a
    // looping "history" arrow tail at the top-left, plus an L-shaped clock
    // hand pointing to 4 o'clock. Used by the Activity tab.
    fun historyClockIconShapePath(size: Size): Path {
        val sx = size.width / 20f
        val sy = size.height / 20f
        val p = Path()

        // Outer outline: outer arc + history-tail cutout + inner arc.
        p.moveTo(10f*sx, 0f)
        p.cubicTo(15.5228f*sx, 0f, 20f*sx, 4.47715f*sy, 20f*sx, 10f*sy)
        p.cubicTo(20f*sx, 15.5228f*sy, 15.5228f*sx, 20f*sy, 10f*sx, 20f*sy)
        p.cubicTo(4.47715f*sx, 20f*sy, 0f, 15.5228f*sy, 0f, 10f*sy)
        p.lineTo(2f*sx, 10f*sy)
        p.cubicTo(2f*sx, 14.4183f*sy, 5.58172f*sx, 18f*sy, 10f*sx, 18f*sy)
        p.cubicTo(14.4183f*sx, 18f*sy, 18f*sx, 14.4183f*sy, 18f*sx, 10f*sy)
        p.cubicTo(18f*sx, 5.58172f*sy, 14.4183f*sx, 2f*sy, 10f*sx, 2f*sy)
        p.cubicTo(7.25022f*sx, 2f*sy, 4.82447f*sx, 3.38734f*sy, 3.38451f*sx, 5.50024f*sy)
        p.lineTo(6f*sx, 5.5f*sy)
        p.lineTo(6f*sx, 7.5f*sy)
        p.lineTo(0f, 7.5f*sy)
        p.lineTo(0f, 1.5f*sy)
        p.lineTo(2f*sx, 1.5f*sy)
        p.lineTo(1.99989f*sx, 3.99918f*sy)
        p.cubicTo(3.82434f*sx, 1.57075f*sy, 6.72873f*sx, 0f, 10f*sx, 0f)
        p.close()

        // L-shaped clock hand pointing to 4 o'clock.
        p.moveTo(11f*sx, 5f*sy)
        p.lineTo(10.9998f*sx, 9.585f*sy)
        p.lineTo(14.2426f*sx, 12.8284f*sy)
        p.lineTo(12.8284f*sx, 14.2426f*sy)
        p.lineTo(8.9998f*sx, 10.413f*sy)
        p.lineTo(9f*sx, 5f*sy)
        p.lineTo(11f*sx, 5f*sy)
        p.close()
        return p
    }

    // Receive (download) arrow icon — exact Figma vector (frame 1 "Receive" tab,
    // node 7074:18061). A vertical stem with a downward chevron. Source path lives
    // in Figma's 24x24 box; its natural bounds (15.556 x 16) are normalized here so
    // the glyph fills whatever frame it's given.
    fun receiveIconShapePath(size: Size): Path {
        val minX = 4.22192f
        val minY = 4f
        val sx = size.width / 15.55638f  // 19.7783 - 4.22192
        val sy = size.height / 16f  // 20 - 4
        fun pt(x: Float, y: Float) = Offset((x - minX) * sx, (y - minY) * sy)
        val p = Path()
        p.moveTo(pt(13.0001f, 16.1716f))
        p.lineTo(pt(18.3641f, 10.8076f))
        p.lineTo(pt(19.7783f, 12.2218f))
        p.lineTo(pt(12.0001f, 20f))
        p.lineTo(pt(4.22192f, 12.2218f))
        p.lineTo(pt(5.63614f, 10.8076f))
        p.lineTo(pt(11.0001f, 16.1716f))
        p.lineTo(pt(11.0001f, 4f))
        p.lineTo(pt(13.0001f, 4f))
        p.lineTo(pt(13.0001f, 16.1716f))
        p.close()
        return p
    }

    // Payments icon (viewBox 20 x 18) — filled up-arrow on the left + filled
    // down-arrow on the right, side-by-side. Used by the Payments tab.
    fun paymentsArrowsIconShapePath(size: Size): Path {
        val sx = size.width / 20f
        val sy = size.height / 18f
        val p = Path()

        // Left arrow pointing up.
        p.moveTo(10f*sx, 5f*sy)
        p.lineTo(6.001f*sx, 5f*sy)
        p.lineTo(6f*sx, 17f*sy)
        p.lineTo(4f*sx, 17f*sy)
        p.lineTo(4f*sx, 5f*sy)
        p.lineTo(0f, 5f*sy)
        p.lineTo(5f*sx, 0f)
        p.lineTo(10f*sx, 5f*sy)
        p.close()

        // Right arrow pointing down.
        p.moveTo(20f*sx, 13f*sy)
        p.lineTo(15f*sx, 18f*sy)
        p.lineTo(10f*sx, 13f*sy)
        p.lineTo(14f*sx, 13f*sy)
        p.lineTo(14f*sx, 1f*sy)
        p.lineTo(16f*sx, 1f*sy)
        p.lineTo(16f*sx, 13f*sy)
        p.lineTo(20f*sx, 13f*sy)
        p.close()
        return p
    }

    // Profile-silhouette icon (viewBox 16 x 21) — bare person without an
    // enclosing circle (head circle + shoulder dome). Used by the Profile tab.
    fun profileSilhouetteIconShapePath(size: Size): Path {
        val sx = size.width / 16f
        val sy = size.height / 21f
        val p = Path()

        // Shoulder dome at bottom.
        p.moveTo(0f, 21f*sy)
        p.cubicTo(0f, 16.5817f*sy, 3.58172f*sx, 13f*sy, 8f*sx, 13f*sy)
        p.cubicTo(12.4183f*sx, 13f*sy, 16f*sx, 16.5817f*sy, 16f*sx, 21f*sy)
        p.lineTo(0f, 21f*sy)
        p.close()

        // Head circle.
        p.moveTo(8f*sx, 12f*sy)
        p.cubicTo(4.685f*sx, 12f*sy, 2f*sx, 9.315f*sy, 2f*sx, 6f*sy)
        p.cubicTo(2f*sx, 2.685f*sy, 4.685f*sx, 0f, 8f*sx, 0f)
        p.cubicTo(11.315f*sx, 0f, 14f*sx, 2.685f*sy, 14f*sx, 6f*sy)
        p.cubicTo(14f*sx, 9.315f*sy, 11.315f*sx, 12f*sy, 8f*sx, 12f*sy)
        p.close()
        return p
    }

    // MARK: - Action Button Icons

    // Plus icon (20x20 viewBox)
    fun plusIconShapePath(size: Size): Path {
        val sx = size.width / 20f
        val sy = size.height / 20f
        val p = Path()
        p.moveTo(10f*sx, 0f)
        p.cubicTo(10.828f*sx, 0f, 11.5f*sx, 0.672f*sy, 11.5f*sx, 1.5f*sy)
        p.lineTo(11.5f*sx, 8.5f*sy)
        p.lineTo(18.5f*sx, 8.5f*sy)
        p.cubicTo(19.328f*sx, 8.5f*sy, 20f*sx, 9.172f*sy, 20f*sx, 10f*sy)
        p.cubicTo(20f*sx, 10.828f*sy, 19.328f*sx, 11.5f*sy, 18.5f*sx, 11.5f*sy)
        p.lineTo(11.5f*sx, 11.5f*sy)
        p.lineTo(11.5f*sx, 18.5f*sy)
        p.cubicTo(11.5f*sx, 19.328f*sy, 10.828f*sx, 20f*sy, 10f*sx, 20f*sy)
        p.cubicTo(9.172f*sx, 20f*sy, 8.5f*sx, 19.328f*sy, 8.5f*sx, 18.5f*sy)
        p.lineTo(8.5f*sx, 11.5f*sy)
        p.lineTo(1.5f*sx, 11.5f*sy)
        p.cubicTo(0.672f*sx, 11.5f*sy, 0f, 10.828f*sy, 0f, 10f*sy)
        p.cubicTo(0f, 9.172f*sy, 0.672f*sx, 8.5f*sy, 1.5f*sx, 8.5f*sy)
        p.lineTo(8.5f*sx, 8.5f*sy)
        p.lineTo(8.5f*sx, 1.5f*sy)
        p.cubicTo(8.5f*sx, 0.672f*sy, 9.172f*sx, 0f, 10f*sx, 0f)
        p.close()
        return p
    }

    // Paper airplane solid action icon (26.29x25.67 viewBox)
    fun paperAirplaneIconShapePath(size: Size): Path {
        val sx = size.width / 26.289f
        val sy = size.height / 25.668f
        val p = Path()
        p.moveTo(0.287f*sx, 0.299f*sy)
        p.cubicTo(0.545f*sx, 0.037f*sy, 0.927f*sx, -0.063f*sy, 1.28f*sx, 0.04f*sy)
        p.cubicTo(10.211f*sx, 2.634f*sy, 18.506f*sx, 6.725f*sy, 25.873f*sx, 12.022f*sy)
        p.cubicTo(26.134f*sx, 12.21f*sy, 26.289f*sx, 12.512f*sy, 26.289f*sx, 12.834f*sy)
        p.cubicTo(26.289f*sx, 13.156f*sy, 26.135f*sx, 13.458f*sy, 25.873f*sx, 13.646f*sy)
        p.cubicTo(18.506f*sx, 18.943f*sy, 10.211f*sx, 23.034f*sy, 1.28f*sx, 25.629f*sy)
        p.cubicTo(0.927f*sx, 25.731f*sy, 0.545f*sx, 25.632f*sy, 0.287f*sx, 25.37f*sy)
        p.cubicTo(0.03f*sx, 25.108f*sy, -0.063f*sx, 24.725f*sy, 0.045f*sx, 24.374f*sy)
        p.lineTo(3.287f*sx, 13.835f*sy)
        p.lineTo(14.642f*sx, 13.835f*sy)
        p.cubicTo(15.194f*sx, 13.835f*sy, 15.642f*sx, 13.387f*sy, 15.642f*sx, 12.835f*sy)
        p.cubicTo(15.642f*sx, 12.282f*sy, 15.194f*sx, 11.835f*sy, 14.642f*sx, 11.835f*sy)
        p.lineTo(3.287f*sx, 11.835f*sy)
        p.lineTo(0.044f*sx, 1.295f*sy)
        p.cubicTo(-0.064f*sx, 0.943f*sy, 0.03f*sx, 0.56f*sy, 0.287f*sx, 0.299f*sy)
        p.close()
        return p
    }

    // MARK: - Info circle icon (mini/information-circle from Figma, 11.2x11.2 viewBox)

    fun infoCircleShapePath(size: Size): Path {
        val sx = size.width / 11.1992f
        val sy = size.height / 11.1992f
        val p = Path()
        p.moveTo(5.600f * sx, 0f)
        p.cubicTo(8.692f * sx, 0f, 11.199f * sx, 2.507f * sy, 11.199f * sx, 5.600f * sy)
        p.cubicTo(11.199f * sx, 8.692f * sy, 8.692f * sx, 11.199f * sy, 5.600f * sx, 11.199f * sy)
        p.cubicTo(2.507f * sx, 11.199f * sy, 0f, 8.692f * sy, 0f, 5.600f * sy)
        p.cubicTo(0f, 2.507f * sy, 2.507f * sx, 0f, 5.600f * sx, 0f)
        p.close()
        p.moveTo(4.899f * sx, 4.899f * sy)
        p.cubicTo(4.610f * sx, 4.900f * sy, 4.375f * sx, 5.135f * sy, 4.375f * sx, 5.425f * sy)
        p.cubicTo(4.375f * sx, 5.715f * sy, 4.610f * sx, 5.949f * sy, 4.899f * sx, 5.949f * sy)
        p.lineTo(5.076f * sx, 5.949f * sy)
        p.cubicTo(5.188f * sx, 5.949f * sy, 5.271f * sx, 6.054f * sy, 5.247f * sx, 6.163f * sy)
        p.lineTo(4.926f * sx, 7.608f * sy)
        p.cubicTo(4.756f * sx, 8.373f * sy, 5.339f * sx, 9.100f * sy, 6.122f * sx, 9.100f * sy)
        p.lineTo(6.300f * sx, 9.100f * sy)
        p.cubicTo(6.590f * sx, 9.100f * sy, 6.824f * sx, 8.864f * sy, 6.824f * sx, 8.574f * sy)
        p.cubicTo(6.824f * sx, 8.285f * sy, 6.590f * sx, 8.050f * sy, 6.300f * sx, 8.050f * sy)
        p.lineTo(6.122f * sx, 8.050f * sy)
        p.cubicTo(6.010f * sx, 8.050f * sy, 5.927f * sx, 7.945f * sy, 5.951f * sx, 7.836f * sy)
        p.lineTo(6.272f * sx, 6.391f * sy)
        p.cubicTo(6.442f * sx, 5.626f * sy, 5.860f * sx, 4.899f * sy, 5.076f * sx, 4.899f * sy)
        p.lineTo(4.899f * sx, 4.899f * sy)
        p.close()
        p.moveTo(5.600f * sx, 2.100f * sy)
        p.cubicTo(5.213f * sx, 2.100f * sy, 4.899f * sx, 2.413f * sy, 4.899f * sx, 2.800f * sy)
        p.cubicTo(4.900f * sx, 3.186f * sy, 5.213f * sx, 3.500f * sy, 5.600f * sx, 3.500f * sy)
        p.cubicTo(5.986f * sx, 3.500f * sy, 6.300f * sx, 3.186f * sy, 6.300f * sx, 2.800f * sy)
        p.cubicTo(6.300f * sx, 2.413f * sy, 5.986f * sx, 2.100f * sy, 5.600f * sx, 2.100f * sy)
        p.close()
        return p
    }

    // MARK: - Back arrow icon (micro/arrow-left from Figma, 18x15.75 viewBox)

    fun backArrowShapePath(size: Size): Path {
        val sx = size.width / 18.0003f
        val sy = size.height / 15.7497f
        val p = Path()
        p.moveTo(7.079f * sx, 0.329f * sy)
        p.cubicTo(7.519f * sx, -0.110f * sy, 8.231f * sx, -0.110f * sy, 8.670f * sx, 0.329f * sy)
        p.cubicTo(9.110f * sx, 0.769f * sy, 9.110f * sx, 1.481f * sy, 8.670f * sx, 1.920f * sy)
        p.lineTo(3.841f * sx, 6.750f * sy)
        p.lineTo(16.875f * sx, 6.750f * sy)
        p.cubicTo(17.497f * sx, 6.750f * sy, 18.000f * sx, 7.254f * sy, 18.000f * sx, 7.875f * sy)
        p.cubicTo(18.000f * sx, 8.496f * sy, 17.496f * sx, 9.000f * sy, 16.875f * sx, 9.000f * sy)
        p.lineTo(3.841f * sx, 9.000f * sy)
        p.lineTo(8.670f * sx, 13.829f * sy)
        p.cubicTo(9.110f * sx, 14.269f * sy, 9.110f * sx, 14.981f * sy, 8.670f * sx, 15.420f * sy)
        p.cubicTo(8.231f * sx, 15.860f * sy, 7.519f * sx, 15.860f * sy, 7.079f * sx, 15.420f * sy)
        p.lineTo(0.329f * sx, 8.670f * sy)
        p.cubicTo(-0.110f * sx, 8.231f * sy, -0.110f * sx, 7.519f * sy, 0.329f * sx, 7.079f * sy)
        p.lineTo(7.079f * sx, 0.329f * sy)
        p.close()
        return p
    }

    // MARK: - Right arrow icon (mini/arrow-right from Figma, 16.8x14.4 viewBox)

    fun arrowRightShapePath(size: Size): Path {
        val sx = size.width / 16.8008f
        val sy = size.height / 14.3998f
        val p = Path()
        p.moveTo(8.651f * sx, 0.276f * sy)
        p.cubicTo(8.996f * sx, -0.082f * sy, 9.566f * sx, -0.093f * sy, 9.924f * sx, 0.251f * sy)
        p.lineTo(16.524f * sx, 6.551f * sy)
        p.cubicTo(16.701f * sx, 6.720f * sy, 16.801f * sx, 6.955f * sy, 16.801f * sx, 7.200f * sy)
        p.cubicTo(16.801f * sx, 7.445f * sy, 16.701f * sx, 7.679f * sy, 16.524f * sx, 7.849f * sy)
        p.lineTo(9.924f * sx, 14.148f * sy)
        p.cubicTo(9.566f * sx, 14.493f * sy, 8.996f * sx, 14.482f * sy, 8.651f * sx, 14.124f * sy)
        p.cubicTo(8.307f * sx, 13.766f * sy, 8.319f * sx, 13.196f * sy, 8.677f * sx, 12.852f * sy)
        p.lineTo(13.666f * sx, 8.100f * sy)
        p.lineTo(0.900f * sx, 8.100f * sy)
        p.cubicTo(0.403f * sx, 8.100f * sy, 0f, 7.697f * sy, 0f, 7.200f * sy)
        p.cubicTo(0f, 6.703f * sy, 0.403f * sx, 6.300f * sy, 0.900f * sx, 6.300f * sy)
        p.lineTo(13.666f * sx, 6.300f * sy)
        p.lineTo(8.677f * sx, 1.549f * sy)
        p.cubicTo(8.319f * sx, 1.204f * sy, 8.307f * sx, 0.635f * sy, 8.651f * sx, 0.276f * sy)
        p.close()
        return p
    }

    // MARK: - Link icon (micro/link from Figma, 9x9 viewBox)

    fun linkIconShapePath(size: Size): Path {
        val sx = size.width / 8.99943f
        val sy = size.height / 9.00009f
        val p = Path()
        // Bottom-left chain link
        p.moveTo(5.185f * sx, 3.019f * sy)
        p.cubicTo(5.405f * sx, 2.799f * sy, 5.761f * sx, 2.799f * sy, 5.980f * sx, 3.019f * sy)
        p.cubicTo(7.006f * sx, 4.044f * sy, 7.006f * sx, 5.706f * sy, 5.980f * sx, 6.732f * sy)
        p.lineTo(4.480f * sx, 8.232f * sy)
        p.cubicTo(3.455f * sx, 9.256f * sy, 1.793f * sx, 9.256f * sy, 0.768f * sx, 8.232f * sy)
        p.cubicTo(-0.129f * sx, 7.334f * sy, -0.240f * sx, 5.949f * sy, 0.434f * sx, 4.930f * sy)
        p.cubicTo(0.605f * sx, 4.671f * sy, 0.954f * sx, 4.599f * sy, 1.213f * sx, 4.771f * sy)
        p.cubicTo(1.472f * sx, 4.942f * sy, 1.543f * sx, 5.291f * sy, 1.372f * sx, 5.550f * sy)
        p.cubicTo(0.987f * sx, 6.132f * sy, 1.052f * sx, 6.924f * sy, 1.564f * sx, 7.436f * sy)
        p.cubicTo(2.150f * sx, 8.021f * sy, 3.100f * sx, 8.021f * sy, 3.685f * sx, 7.436f * sy)
        p.lineTo(5.185f * sx, 5.936f * sy)
        p.cubicTo(5.771f * sx, 5.350f * sy, 5.771f * sx, 4.400f * sy, 5.185f * sx, 3.815f * sy)
        p.cubicTo(4.966f * sx, 3.595f * sy, 4.966f * sx, 3.238f * sy, 5.185f * sx, 3.019f * sy)
        p.close()
        // Top-right chain link
        p.moveTo(4.518f * sx, 0.769f * sy)
        p.cubicTo(5.544f * sx, -0.256f * sy, 7.205f * sx, -0.256f * sy, 8.230f * sx, 0.769f * sy)
        p.cubicTo(9.128f * sx, 1.666f * sy, 9.240f * sx, 3.051f * sy, 8.566f * sx, 4.070f * sy)
        p.cubicTo(8.395f * sx, 4.330f * sy, 8.046f * sx, 4.401f * sy, 7.787f * sx, 4.230f * sy)
        p.cubicTo(7.528f * sx, 4.058f * sy, 7.457f * sx, 3.709f * sy, 7.628f * sx, 3.450f * sy)
        p.cubicTo(8.012f * sx, 2.868f * sy, 7.948f * sx, 2.077f * sy, 7.435f * sx, 1.565f * sy)
        p.cubicTo(6.850f * sx, 0.979f * sy, 5.900f * sx, 0.979f * sy, 5.314f * sx, 1.565f * sy)
        p.lineTo(3.814f * sx, 3.065f * sy)
        p.cubicTo(3.229f * sx, 3.650f * sy, 3.229f * sx, 4.600f * sy, 3.814f * sx, 5.186f * sy)
        p.cubicTo(4.034f * sx, 5.405f * sy, 4.034f * sx, 5.762f * sy, 3.814f * sx, 5.982f * sy)
        p.cubicTo(3.595f * sx, 6.201f * sy, 3.238f * sx, 6.201f * sy, 3.018f * sx, 5.982f * sy)
        p.cubicTo(1.993f * sx, 4.956f * sy, 1.993f * sx, 3.294f * sy, 3.018f * sx, 2.269f * sy)
        p.lineTo(4.518f * sx, 0.769f * sy)
        p.close()
        return p
    }

    // MARK: - Top-rounded rectangle shape

    /** Rectangle with only the top two corners rounded (mirrors `TopRoundedRectangle`). */
    fun topRoundedRectanglePath(size: Size, radius: Float): Path {
        val r = minOf(radius, minOf(size.width, size.height) / 2f)
        val path = Path()
        path.moveTo(0f, size.height)
        path.lineTo(0f, r)
        // Top-left corner arc (SwiftUI: center (r, r), 180deg -> 270deg)
        path.arcTo(Rect(0f, 0f, 2f * r, 2f * r), 180f, 90f, false)
        path.lineTo(size.width - r, 0f)
        // Top-right corner arc (SwiftUI: center (maxX - r, r), 270deg -> 0deg)
        path.arcTo(Rect(size.width - 2f * r, 0f, size.width, 2f * r), 270f, 90f, false)
        path.lineTo(size.width, size.height)
        path.close()
        return path
    }


    // MARK: - Card background shape with bottom notch

    fun cardBackgroundShapePath(size: Size): Path {
        val sx = size.width / 354f
        val sy = size.height / 172f
        val p = Path()
        p.moveTo(0f, 19f*sy)
        p.cubicTo(0f, 8.507f*sy, 8.507f*sx, 0f, 19f*sx, 0f)
        p.lineTo(335f*sx, 0f)
        p.cubicTo(345.493f*sx, 0f, 354f*sx, 8.507f*sy, 354f*sx, 19f*sy)
        p.lineTo(354f*sx, 153f*sy)
        p.cubicTo(354f*sx, 163.493f*sy, 345.493f*sx, 172f*sy, 335f*sx, 172f*sy)
        p.lineTo(251.269f*sx, 172f*sy)
        p.cubicTo(244.484f*sx, 172f*sy, 238.983f*sx, 166.5f*sy, 238.983f*sx, 159.714f*sy)
        p.cubicTo(238.983f*sx, 152.929f*sy, 233.483f*sx, 147.429f*sy, 226.697f*sx, 147.429f*sy)
        p.lineTo(127.303f*sx, 147.429f*sy)
        p.cubicTo(120.517f*sx, 147.429f*sy, 115.017f*sx, 152.929f*sy, 115.017f*sx, 159.714f*sy)
        p.cubicTo(115.017f*sx, 166.5f*sy, 109.516f*sx, 172f*sy, 102.731f*sx, 172f*sy)
        p.lineTo(19f*sx, 172f*sy)
        p.cubicTo(8.507f*sx, 172f*sy, 0f, 163.493f*sy, 0f, 153f*sy)
        p.close()
        return p
    }

    // MARK: - Transaction Chip Icons

    // Download-2-Fill (Streamline Remix) — tray at the bottom with an arrow
    // pointing down into it (12x12 viewBox).
    fun depositTrayIconShapePath(size: Size): Path {
        val sx = size.width / 12f
        val sy = size.height / 12f
        val p = Path()
        // Tray
        p.moveTo(2f*sx, 9.5f*sy)
        p.lineTo(10f*sx, 9.5f*sy)
        p.lineTo(10f*sx, 6f*sy)
        p.lineTo(11f*sx, 6f*sy)
        p.lineTo(11f*sx, 10f*sy)
        p.cubicTo(11f*sx, 10.2761f*sy, 10.7761f*sx, 10.5f*sy, 10.5f*sx, 10.5f*sy)
        p.lineTo(1.5f*sx, 10.5f*sy)
        p.cubicTo(1.22386f*sx, 10.5f*sy, 1f*sx, 10.2761f*sy, 1f*sx, 10f*sy)
        p.lineTo(1f*sx, 6f*sy)
        p.lineTo(2f*sx, 6f*sy)
        p.close()

        // Down arrow
        p.moveTo(7f*sx, 4.5f*sy)
        p.lineTo(9.5f*sx, 4.5f*sy)
        p.lineTo(6f*sx, 8f*sy)
        p.lineTo(2.5f*sx, 4.5f*sy)
        p.lineTo(5f*sx, 4.5f*sy)
        p.lineTo(5f*sx, 1.5f*sy)
        p.lineTo(7f*sx, 1.5f*sy)
        p.close()
        return p
    }

    // Gift-Fill (Streamline Remix) — gift box with bow (18.3333x15.8333 viewBox).
    // Renders the silhouette of the box + bow plus the vertical ribbon, with the
    // two bow loops hollowed out. Uses even-odd fill rule on the consumer side.
    fun giftFillIconShapePath(size: Size): Path {
        val sx = size.width / 18.3333f
        val sy = size.height / 15.8333f
        val p = Path()

        // Outer outline: box + bow envelope (one continuous closed curve).
        p.moveTo(11.6667f*sx, 0f)
        p.cubicTo(13.5076f*sx, 0f, 15f*sx, 1.49238f*sy, 15f*sx, 3.33333f*sy)
        p.cubicTo(15f*sx, 3.94086f*sy, 14.8374f*sx, 4.51042f*sy, 14.5535f*sx, 5.00092f*sy)
        p.lineTo(18.3333f*sx, 5f*sy)
        p.lineTo(18.3333f*sx, 6.66666f*sy)
        p.lineTo(16.6667f*sx, 6.66666f*sy)
        p.lineTo(16.6667f*sx, 15f*sy)
        p.cubicTo(16.6667f*sx, 15.4602f*sy, 16.2936f*sx, 15.8333f*sy, 15.8333f*sx, 15.8333f*sy)
        p.lineTo(2.5f*sx, 15.8333f*sy)
        p.cubicTo(2.03977f*sx, 15.8333f*sy, 1.66667f*sx, 15.4602f*sy, 1.66667f*sx, 15f*sy)
        p.lineTo(1.66667f*sx, 6.66666f*sy)
        p.lineTo(0f, 6.66666f*sy)
        p.lineTo(0f, 5f*sy)
        p.lineTo(3.77981f*sx, 5.00092f*sy)
        p.cubicTo(3.49587f*sx, 4.51042f*sy, 3.33333f*sx, 3.94086f*sy, 3.33333f*sx, 3.33333f*sy)
        p.cubicTo(3.33333f*sx, 1.49238f*sy, 4.82572f*sx, 0f, 6.66667f*sx, 0f)
        p.cubicTo(7.66268f*sx, 0f, 8.55668f*sx, 0.436842f*sy, 9.16743f*sx, 1.12938f*sy)
        p.cubicTo(9.77668f*sx, 0.436842f*sy, 10.6707f*sx, 0f, 11.6667f*sx, 0f)
        p.close()

        // Vertical ribbon strip down the front of the box.
        p.moveTo(10f*sx, 6.66666f*sy)
        p.lineTo(8.33335f*sx, 6.66666f*sy)
        p.lineTo(8.33335f*sx, 15f*sy)
        p.lineTo(10f*sx, 15f*sy)
        p.close()

        // Left bow loop hole (rendered as a hole via even-odd fill).
        p.moveTo(6.66667f*sx, 1.66667f*sy)
        p.cubicTo(5.74619f*sx, 1.66667f*sy, 5f*sx, 2.41286f*sy, 5f*sx, 3.33333f*sy)
        p.cubicTo(5f*sx, 4.21197f*sy, 5.6799f*sx, 4.9318f*sy, 6.54228f*sx, 4.99543f*sy)
        p.lineTo(6.66667f*sx, 5f*sy)
        p.lineTo(8.33335f*sx, 5f*sy)
        p.lineTo(8.33335f*sx, 3.33333f*sy)
        p.cubicTo(8.33335f*sx, 2.49862f*sy, 7.71977f*sx, 1.80724f*sy, 6.91898f*sx, 1.68564f*sy)
        p.lineTo(6.79106f*sx, 1.67123f*sy)
        p.lineTo(6.66667f*sx, 1.66667f*sy)
        p.close()

        // Right bow loop hole.
        p.moveTo(11.6667f*sx, 1.66667f*sy)
        p.cubicTo(10.788f*sx, 1.66667f*sy, 10.0682f*sx, 2.34657f*sy, 10.0046f*sx, 3.20895f*sy)
        p.lineTo(10f*sx, 3.33333f*sy)
        p.lineTo(10f*sx, 5f*sy)
        p.lineTo(11.6667f*sx, 5f*sy)
        p.cubicTo(12.5453f*sx, 5f*sy, 13.2651f*sx, 4.3201f*sy, 13.3288f*sx, 3.45772f*sy)
        p.lineTo(13.3333f*sx, 3.33333f*sy)
        p.cubicTo(13.3333f*sx, 2.41286f*sy, 12.5872f*sx, 1.66667f*sy, 11.6667f*sx, 1.66667f*sy)
        p.close()

        return p
    }

    // MARK: - Security section icons (Streamline Remix)

    // Streamline Remix Admin-Fill (24x24) — person silhouette + small shield lock.
    // 4 subpaths: body, head, lock body, lock-shackle cutout. eoFill renders the
    // shackle as a hole.
    fun adminFillIconShapePath(size: Size): Path {
        val sx = size.width / 24f
        val sy = size.height / 24f
        val p = Path()

        // Body
        p.moveTo(12f*sx, 14f*sy)
        p.lineTo(12f*sx, 22f*sy)
        p.lineTo(4f*sx, 22f*sy)
        p.cubicTo(4f*sx, 17.5817f*sy, 7.58172f*sx, 14f*sy, 12f*sx, 14f*sy)
        p.close()

        // Head
        p.moveTo(12f*sx, 13f*sy)
        p.cubicTo(8.685f*sx, 13f*sy, 6f*sx, 10.315f*sy, 6f*sx, 7f*sy)
        p.cubicTo(6f*sx, 3.685f*sy, 8.685f*sx, 1f*sy, 12f*sx, 1f*sy)
        p.cubicTo(15.315f*sx, 1f*sy, 18f*sx, 3.685f*sy, 18f*sx, 7f*sy)
        p.cubicTo(18f*sx, 10.315f*sy, 15.315f*sx, 13f*sy, 12f*sx, 13f*sy)
        p.close()

        // Lock body
        p.moveTo(21f*sx, 17f*sy)
        p.lineTo(22f*sx, 17f*sy)
        p.lineTo(22f*sx, 22f*sy)
        p.lineTo(14f*sx, 22f*sy)
        p.lineTo(14f*sx, 17f*sy)
        p.lineTo(15f*sx, 17f*sy)
        p.lineTo(15f*sx, 16f*sy)
        p.cubicTo(15f*sx, 14.3431f*sy, 16.3431f*sx, 13f*sy, 18f*sx, 13f*sy)
        p.cubicTo(19.6569f*sx, 13f*sy, 21f*sx, 14.3431f*sy, 21f*sx, 16f*sy)
        p.lineTo(21f*sx, 17f*sy)
        p.close()

        // Shackle cutout (eoFill hole)
        p.moveTo(19f*sx, 17f*sy)
        p.lineTo(19f*sx, 16f*sy)
        p.cubicTo(19f*sx, 15.4477f*sy, 18.5523f*sx, 15f*sy, 18f*sx, 15f*sy)
        p.cubicTo(17.4477f*sx, 15f*sy, 17f*sx, 15.4477f*sy, 17f*sx, 16f*sy)
        p.lineTo(17f*sx, 17f*sy)
        p.lineTo(19f*sx, 17f*sy)
        p.close()

        return p
    }

    // Streamline Remix Mail-Fill (24x24) — envelope with V flap line.
    // eoFill renders the inner V as a cutout.
    fun mailFillIconShapePath(size: Size): Path {
        val sx = size.width / 24f
        val sy = size.height / 24f
        val p = Path()

        // Outer rounded envelope
        p.moveTo(3f*sx, 3f*sy)
        p.lineTo(21f*sx, 3f*sy)
        p.cubicTo(21.5523f*sx, 3f*sy, 22f*sx, 3.44772f*sy, 22f*sx, 4f*sy)
        p.lineTo(22f*sx, 20f*sy)
        p.cubicTo(22f*sx, 20.5523f*sy, 21.5523f*sx, 21f*sy, 21f*sx, 21f*sy)
        p.lineTo(3f*sx, 21f*sy)
        p.cubicTo(2.44772f*sx, 21f*sy, 2f*sx, 20.5523f*sy, 2f*sx, 20f*sy)
        p.lineTo(2f*sx, 4f*sy)
        p.cubicTo(2f*sx, 3.44772f*sy, 2.44772f*sx, 3f*sy, 3f*sx, 3f*sy)
        p.close()

        // Inner V flap (eoFill cutout)
        p.moveTo(12.0606f*sx, 11.6829f*sy)
        p.lineTo(5.64722f*sx, 6.2377f*sy)
        p.lineTo(4.35278f*sx, 7.7623f*sy)
        p.lineTo(12.0731f*sx, 14.3171f*sy)
        p.lineTo(19.6544f*sx, 7.75616f*sy)
        p.lineTo(18.3456f*sx, 6.24384f*sy)
        p.lineTo(12.0606f*sx, 11.6829f*sy)
        p.close()

        return p
    }

    // Streamline Remix Fingerprint-Fill (24x24) — concentric U-curves.
    // 5 subpaths, all closed; non-zero fill leaves a layered fingerprint look.
    fun fingerprintFillIconShapePath(size: Size): Path {
        val sx = size.width / 24f
        val sy = size.height / 24f
        val p = Path()

        // Innermost top cap
        p.moveTo(17.0003f*sx, 13f*sy)
        p.lineTo(17.0003f*sx, 14f*sy)
        p.cubicTo(17.0003f*sx, 16.7696f*sy, 16.3364f*sx, 19.445f*sy, 15.0853f*sx, 21.8455f*sy)
        p.lineTo(14.8585f*sx, 22.2663f*sy)
        p.lineTo(13.1116f*sx, 21.2924f*sy)
        p.cubicTo(14.2716f*sx, 19.2115f*sy, 14.9211f*sx, 16.8817f*sy, 14.9935f*sx, 14.4559f*sy)
        p.lineTo(15.0003f*sx, 14f*sy)
        p.lineTo(15.0003f*sx, 13f*sy)
        p.lineTo(17.0003f*sx, 13f*sy)
        p.close()

        // Innermost ring with stem
        p.moveTo(11.0003f*sx, 10f*sy)
        p.lineTo(13.0003f*sx, 10f*sy)
        p.lineTo(13.0003f*sx, 14f*sy)
        p.lineTo(12.9948f*sx, 14.3787f*sy)
        p.cubicTo(12.9153f*sx, 17.1495f*sy, 11.9645f*sx, 19.7731f*sy, 10.3038f*sx, 21.928f*sy)
        p.lineTo(10.073f*sx, 22.2189f*sy)
        p.lineTo(8.52406f*sx, 20.9536f*sy)
        p.cubicTo(10.0408f*sx, 19.0969f*sy, 10.9145f*sx, 16.8017f*sy, 10.9943f*sx, 14.3663f*sy)
        p.lineTo(11.0003f*sx, 14f*sy)
        p.lineTo(11.0003f*sx, 10f*sy)
        p.close()

        // Middle ring
        p.moveTo(12.0003f*sx, 6f*sy)
        p.cubicTo(14.7617f*sx, 6f*sy, 17.0003f*sx, 8.23858f*sy, 17.0003f*sx, 11f*sy)
        p.lineTo(15.0003f*sx, 11f*sy)
        p.cubicTo(15.0003f*sx, 9.34315f*sy, 13.6571f*sx, 8f*sy, 12.0003f*sx, 8f*sy)
        p.cubicTo(10.3434f*sx, 8f*sy, 9.00025f*sx, 9.34315f*sy, 9.00025f*sx, 11f*sy)
        p.lineTo(9.00025f*sx, 14f*sy)
        p.cubicTo(9.00025f*sx, 16.2354f*sy, 8.1806f*sx, 18.3444f*sy, 6.72928f*sx, 19.9768f*sy)
        p.lineTo(6.51767f*sx, 20.2067f*sy)
        p.lineTo(5.06955f*sx, 18.8273f*sy)
        p.cubicTo(6.23328f*sx, 17.6056f*sy, 6.92099f*sx, 16.0118f*sy, 6.99381f*sx, 14.3027f*sy)
        p.lineTo(7.00025f*sx, 14f*sy)
        p.lineTo(7.00025f*sx, 11f*sy)
        p.cubicTo(7.00025f*sx, 8.23858f*sy, 9.23883f*sx, 6f*sy, 12.0003f*sx, 6f*sy)
        p.close()

        // Outer ring
        p.moveTo(12.0003f*sx, 2f*sy)
        p.cubicTo(16.9708f*sx, 2f*sy, 21.0003f*sx, 6.02944f*sy, 21.0003f*sx, 11f*sy)
        p.lineTo(21.0003f*sx, 14f*sy)
        p.cubicTo(21.0003f*sx, 15.6979f*sy, 20.7985f*sx, 17.3699f*sy, 20.4035f*sx, 18.9903f*sy)
        p.lineTo(20.2647f*sx, 19.5285f*sy)
        p.lineTo(18.3349f*sx, 19.0032f*sy)
        p.cubicTo(18.726f*sx, 17.5662f*sy, 18.9475f*sx, 16.0808f*sy, 18.9919f*sx, 14.5684f*sy)
        p.lineTo(19.0003f*sx, 14f*sy)
        p.lineTo(19.0003f*sx, 11f*sy)
        p.cubicTo(19.0003f*sx, 7.13401f*sy, 15.8662f*sx, 4f*sy, 12.0003f*sx, 4f*sy)
        p.cubicTo(10.4279f*sx, 4f*sy, 8.97663f*sx, 4.51841f*sy, 7.80805f*sx, 5.39364f*sy)
        p.lineTo(6.38308f*sx, 3.96769f*sy)
        p.cubicTo(7.92267f*sx, 2.73631f*sy, 9.87547f*sx, 2f*sy, 12.0003f*sx, 2f*sy)
        p.close()

        // Leftmost (bottom-left) curve
        p.moveTo(4.96794f*sx, 5.38282f*sy)
        p.lineTo(6.39389f*sx, 6.8078f*sy)
        p.cubicTo(5.5635f*sx, 7.91652f*sy, 5.0543f*sx, 9.27971f*sy, 5.00431f*sx, 10.7593f*sy)
        p.lineTo(4.99961f*sx, 10.999f*sy)
        p.lineTo(5.00378f*sx, 13f*sy)
        p.cubicTo(5.00378f*sx, 14.1195f*sy, 4.73991f*sx, 15.2026f*sy, 4.24263f*sx, 16.1772f*sy)
        p.lineTo(4.08648f*sx, 16.4663f*sy)
        p.lineTo(2.34961f*sx, 15.4747f*sy)
        p.cubicTo(2.72889f*sx, 14.8103f*sy, 2.95077f*sx, 14.0681f*sy, 2.99539f*sx, 13.2924f*sy)
        p.lineTo(3.00378f*sx, 13f*sy)
        p.lineTo(3.00361f*sx, 11f*sy)
        p.cubicTo(3.00025f*sx, 8.87522f*sy, 3.73656f*sx, 6.92242f*sy, 4.96794f*sx, 5.38282f*sy)
        p.close()

        return p
    }

    // Streamline Remix Upload-Cloud-Fill (24x24) — cloud with up arrow inside.
    // 2 subpaths; eoFill so the arrow reads as a cutout.
    fun uploadCloudFillIconShapePath(size: Size): Path {
        val sx = size.width / 24f
        val sy = size.height / 24f
        val p = Path()

        // Cloud
        p.moveTo(7f*sx, 20.9811f*sy)
        p.cubicTo(3.64378f*sx, 20.7257f*sy, 1f*sx, 17.9216f*sy, 1f*sx, 14.5f*sy)
        p.cubicTo(1f*sx, 12.1716f*sy, 2.22429f*sx, 10.1291f*sy, 4.06426f*sx, 8.9812f*sy)
        p.cubicTo(4.56469f*sx, 5.044f*sy, 7.92686f*sx, 2f*sy, 12f*sx, 2f*sy)
        p.cubicTo(16.0731f*sx, 2f*sy, 19.4353f*sx, 5.044f*sy, 19.9357f*sx, 8.9812f*sy)
        p.cubicTo(21.7757f*sx, 10.1291f*sy, 23f*sx, 12.1716f*sy, 23f*sx, 14.5f*sy)
        p.cubicTo(23f*sx, 17.9216f*sy, 20.3562f*sx, 20.7257f*sy, 17f*sx, 20.9811f*sy)
        p.lineTo(17f*sx, 21f*sy)
        p.lineTo(7f*sx, 21f*sy)
        p.lineTo(7f*sx, 20.9811f*sy)
        p.close()

        // Up arrow (cutout)
        p.moveTo(13f*sx, 13f*sy)
        p.lineTo(16f*sx, 13f*sy)
        p.lineTo(12f*sx, 8f*sy)
        p.lineTo(8f*sx, 13f*sy)
        p.lineTo(11f*sx, 13f*sy)
        p.lineTo(11f*sx, 17f*sy)
        p.lineTo(13f*sx, 17f*sy)
        p.lineTo(13f*sx, 13f*sy)
        p.close()

        return p
    }

    // Streamline Remix Key-2-Fill (24x24) — diagonal key with ring head + hole.
    // eoFill so the ring shows the hole.
    fun key2FillIconShapePath(size: Size): Path {
        val sx = size.width / 24f
        val sy = size.height / 24f
        val p = Path()

        // Key body
        p.moveTo(10.313f*sx, 11.5656f*sy)
        p.lineTo(18.253f*sx, 3.62561f*sy)
        p.lineTo(20.3744f*sx, 5.74693f*sy)
        p.lineTo(18.9602f*sx, 7.16114f*sy)
        p.lineTo(21.0815f*sx, 9.28246f*sy)
        p.lineTo(17.5459f*sx, 12.818f*sy)
        p.lineTo(15.4246f*sx, 10.6967f*sy)
        p.lineTo(12.4343f*sx, 13.687f*sy)
        p.cubicTo(13.4182f*sx, 15.5719f*sy, 13.1186f*sx, 17.9524f*sy, 11.5355f*sx, 19.5355f*sy)
        p.cubicTo(9.58291f*sx, 21.4881f*sy, 6.41709f*sx, 21.4881f*sy, 4.46447f*sx, 19.5355f*sy)
        p.cubicTo(2.51184f*sx, 17.5829f*sy, 2.51184f*sx, 14.4171f*sy, 4.46447f*sx, 12.4644f*sy)
        p.cubicTo(6.04755f*sx, 10.8814f*sy, 8.42809f*sx, 10.5818f*sy, 10.313f*sx, 11.5656f*sy)
        p.close()

        // Ring hole (eoFill cutout)
        p.moveTo(9.41421f*sx, 17.4142f*sy)
        p.cubicTo(10.1953f*sx, 16.6331f*sy, 10.1953f*sx, 15.3668f*sy, 9.41421f*sx, 14.5858f*sy)
        p.cubicTo(8.63316f*sx, 13.8047f*sy, 7.36684f*sx, 13.8047f*sy, 6.58579f*sx, 14.5858f*sy)
        p.cubicTo(5.80474f*sx, 15.3668f*sy, 5.80474f*sx, 16.6331f*sy, 6.58579f*sx, 17.4142f*sy)
        p.cubicTo(7.36684f*sx, 18.1952f*sy, 8.63316f*sx, 18.1952f*sy, 9.41421f*sx, 17.4142f*sy)
        p.close()

        return p
    }

    // Streamline Remix Spam-2-Fill (24x24, icon centered in original 32x32 viewBox).
    // Octagonal warning sign with exclamation. 3 subpaths; eoFill cuts the
    // exclamation bar and dot into the body.
    fun spam2FillIconShapePath(size: Size): Path {
        val sx = size.width / 24f
        val sy = size.height / 24f
        val p = Path()

        // Octagonal body
        p.moveTo(15.936f*sx, 2.50098f*sy)
        p.lineTo(21.501f*sx, 8.06595f*sy)
        p.lineTo(21.501f*sx, 15.936f*sy)
        p.lineTo(15.936f*sx, 21.501f*sy)
        p.lineTo(8.06595f*sx, 21.501f*sy)
        p.lineTo(2.50098f*sx, 15.936f*sy)
        p.lineTo(2.50098f*sx, 8.06595f*sy)
        p.lineTo(8.06595f*sx, 2.50098f*sy)
        p.lineTo(15.936f*sx, 2.50098f*sy)
        p.close()

        // Exclamation dot
        p.moveTo(11.0002f*sx, 15.0002f*sy)
        p.lineTo(11.0002f*sx, 17.0002f*sy)
        p.lineTo(13.0002f*sx, 17.0002f*sy)
        p.lineTo(13.0002f*sx, 15.0002f*sy)
        p.lineTo(11.0002f*sx, 15.0002f*sy)
        p.close()

        // Exclamation bar
        p.moveTo(11.0002f*sx, 7.00024f*sy)
        p.lineTo(11.0002f*sx, 13.0002f*sy)
        p.lineTo(13.0002f*sx, 13.0002f*sy)
        p.lineTo(13.0002f*sx, 7.00024f*sy)
        p.lineTo(11.0002f*sx, 7.00024f*sy)
        p.close()

        return p
    }

    // MARK: - Profile section icons (Streamline Remix)

    // Solid user silhouette (16.4983x21 viewBox) — Account & Privacy row.
    fun solidUserIconShapePath(size: Size): Path {
        val sx = size.width / 16.4983f
        val sy = size.height / 21f
        val p = Path()

        // Body (lower oval)
        p.moveTo(8.24914f*sx, 10.5f*sy)
        p.cubicTo(12.7571f*sx, 10.5f*sy, 16.4208f*sx, 14.1157f*sy, 16.4982f*sx, 18.6055f*sy)
        p.cubicTo(16.5033f*sx, 18.9032f*sy, 16.3313f*sx, 19.1766f*sy, 16.0607f*sx, 19.3008f*sy)
        p.cubicTo(13.6818f*sx, 20.3923f*sy, 11.0352f*sx, 21f*sy, 8.24914f*sx, 21f*sy)
        p.cubicTo(5.4628f*sx, 21f*sy, 2.81663f*sx, 20.3915f*sy, 0.437612f*sx, 19.2998f*sy)
        p.cubicTo(0.166942f*sx, 19.1756f*sy, -0.00501766f*sx, 18.9032f*sy, 0.000111666f*sx, 18.6055f*sy)
        p.cubicTo(0.0774792f*sx, 14.1157f*sy, 3.74114f*sx, 10.5f*sy, 8.24914f*sx, 10.5f*sy)
        p.close()

        // Head (upper circle)
        p.moveTo(8.24914f*sx, 0f)
        p.cubicTo(10.7343f*sx, 0f, 12.749f*sx, 2.01482f*sy, 12.7491f*sx, 4.5f*sy)
        p.cubicTo(12.7491f*sx, 6.98527f*sy, 10.7344f*sx, 8.99999f*sy, 8.24914f*sx, 9f*sy)
        p.cubicTo(5.76385f*sx, 9f*sy, 3.74914f*sx, 6.98528f*sy, 3.74914f*sx, 4.5f*sy)
        p.cubicTo(3.74924f*sx, 2.01481f*sy, 5.76392f*sx, 0f, 8.24914f*sx, 0f)
        p.close()

        return p
    }

    // Mini lock-closed icon (16.7998x21.5996 viewBox) — Security row.
    // Lock body + shackle hole rendered with eoFill.
    fun miniLockClosedIconShapePath(size: Size): Path {
        val sx = size.width / 16.7998f
        val sy = size.height / 21.5996f
        val p = Path()

        // Outer lock shape
        p.moveTo(8.39941f*sx, 0f)
        p.cubicTo(11.3817f*sx, 0f, 13.7997f*sx, 2.41717f*sy, 13.7998f*sx, 5.39941f*sy)
        p.lineTo(13.7998f*sx, 9.59961f*sy)
        p.lineTo(14.3994f*sx, 9.59961f*sy)
        p.cubicTo(15.7249f*sx, 9.59961f*sy, 16.7998f*sx, 10.6745f*sy, 16.7998f*sx, 12f*sy)
        p.lineTo(16.7998f*sx, 19.1992f*sy)
        p.cubicTo(16.7998f*sx, 20.5247f*sy, 15.7249f*sx, 21.5996f*sy, 14.3994f*sx, 21.5996f*sy)
        p.lineTo(2.39941f*sx, 21.5996f*sy)
        p.cubicTo(1.07411f*sx, 21.5994f*sy, 0f, 20.5246f*sy, 0f, 19.1992f*sy)
        p.lineTo(0f, 12f*sy)
        p.cubicTo(0f, 10.6746f*sy, 1.07411f*sx, 9.59982f*sy, 2.39941f*sx, 9.59961f*sy)
        p.lineTo(3f*sx, 9.59961f*sy)
        p.lineTo(3f*sx, 5.39941f*sy)
        p.cubicTo(3.00011f*sx, 2.4173f*sy, 5.41732f*sx, 0.000211059f*sy, 8.39941f*sx, 0f)
        p.close()

        // Inner shackle cutout
        p.moveTo(8.39941f*sx, 1.7998f*sy)
        p.cubicTo(6.41143f*sx, 1.80002f*sy, 4.79991f*sx, 3.41141f*sy, 4.7998f*sx, 5.39941f*sy)
        p.lineTo(4.7998f*sx, 9.59961f*sy)
        p.lineTo(12f*sx, 9.59961f*sy)
        p.lineTo(12f*sx, 5.39941f*sy)
        p.cubicTo(11.9999f*sx, 3.41128f*sy, 10.3876f*sx, 1.7998f*sy, 8.39941f*sx, 1.7998f*sy)
        p.close()

        return p
    }

    // Solid bell icon (18.1227x19.5 viewBox) — Notifications row.
    // Bell body + clapper, eoFill so the clapper reads as a separate piece.
    fun solidBellIconShapePath(size: Size): Path {
        val sx = size.width / 18.1227f
        val sy = size.height / 19.5f
        val p = Path()

        // Bell body
        p.moveTo(9.06186f*sx, 0f)
        p.cubicTo(12.7896f*sx, 0.000187578f*sy, 15.8119f*sx, 3.02219f*sy, 15.8119f*sx, 6.75f*sy)
        p.lineTo(15.8109f*sx, 6.79883f*sy)
        p.lineTo(15.8109f*sx, 7.5f*sy)
        p.cubicTo(15.8109f*sx, 9.62305f*sy, 16.6125f*sx, 11.5571f*sy, 17.93f*sx, 13.0195f*sy)
        p.cubicTo(18.0965f*sx, 13.2043f*sy, 18.1604f*sx, 13.4597f*sy, 18.1009f*sx, 13.7012f*sy)
        p.cubicTo(18.0413f*sx, 13.9427f*sy, 17.8655f*sx, 14.1394f*sy, 17.6322f*sx, 14.2256f*sy)
        p.cubicTo(16.0883f*sx, 14.7955f*sy, 14.4719f*sx, 15.2154f*sy, 12.8011f*sx, 15.4688f*sy)
        p.cubicTo(12.808f*sx, 15.5615f*sy, 12.8119f*sx, 15.6556f*sy, 12.8119f*sx, 15.75f*sy)
        p.cubicTo(12.8118f*sx, 17.8209f*sy, 11.1327f*sx, 19.4998f*sy, 9.06186f*sx, 19.5f*sy)
        p.cubicTo(6.99086f*sx, 19.5f*sy, 5.31196f*sx, 17.821f*sy, 5.31186f*sx, 15.75f*sy)
        p.cubicTo(5.31186f*sx, 15.6556f*sy, 5.31474f*sx, 15.5615f*sy, 5.32162f*sx, 15.4688f*sy)
        p.cubicTo(3.65081f*sx, 15.2155f*sy, 2.03448f*sx, 14.7955f*sy, 0.49057f*sx, 14.2256f*sy)
        p.cubicTo(0.257208f*sx, 14.1394f*sy, 0.0814149f*sx, 13.9427f*sy, 0.0218202f*sx, 13.7012f*sy)
        p.cubicTo(-0.0376987f*sx, 13.4597f*sy, 0.0262597f*sx, 13.2043f*sy, 0.192719f*sx, 13.0195f*sy)
        p.cubicTo(1.51018f*sx, 11.5571f*sy, 2.31083f*sx, 9.62302f*sy, 2.31088f*sx, 7.5f*sy)
        p.lineTo(2.31186f*sx, 6.75f*sy)
        p.cubicTo(2.31197f*sx, 3.02217f*sy, 5.334f*sx, 0f, 9.06186f*sx, 0f)
        p.close()

        // Clapper
        p.moveTo(11.3089f*sx, 15.6494f*sy)
        p.cubicTo(10.5685f*sx, 15.7161f*sy, 9.81834f*sx, 15.75f*sy, 9.06088f*sx, 15.75f*sy)
        p.cubicTo(8.30361f*sx, 15.75f*sy, 7.55408f*sx, 15.7161f*sy, 6.81381f*sx, 15.6494f*sy)
        p.cubicTo(6.81236f*sx, 15.6827f*sy, 6.81186f*sx, 15.7163f*sy, 6.81186f*sx, 15.75f*sy)
        p.cubicTo(6.81196f*sx, 16.9926f*sy, 7.81928f*sx, 18f*sy, 9.06186f*sx, 18f*sy)
        p.cubicTo(10.3043f*sx, 17.9998f*sy, 11.3118f*sx, 16.9924f*sy, 11.3119f*sx, 15.75f*sy)
        p.cubicTo(11.3119f*sx, 15.7163f*sy, 11.3104f*sx, 15.6827f*sy, 11.3089f*sx, 15.6494f*sy)
        p.close()

        return p
    }

    // Solid chat bubble with ellipsis dots (19.5x18.75 viewBox) — Support row.
    fun solidChatBubbleIconShapePath(size: Size): Path {
        val sx = size.width / 19.5f
        val sy = size.height / 18.75f
        val p = Path()

        // Bubble outline
        p.moveTo(9.75f*sx, 0f)
        p.cubicTo(15.0718f*sx, 0f, 19.4998f*sx, 3.96959f*sy, 19.5f*sx, 9f*sy)
        p.cubicTo(19.5f*sx, 14.0306f*sy, 15.0719f*sx, 17.9999f*sy, 9.75f*sx, 18f*sy)
        p.cubicTo(8.9168f*sx, 18f*sy, 8.10673f*sx, 17.9038f*sy, 7.33301f*sx, 17.7217f*sy)
        p.cubicTo(6.29436f*sx, 18.3734f*sy, 5.06523f*sx, 18.75f*sy, 3.75f*sx, 18.75f*sy)
        p.cubicTo(3.52652f*sx, 18.75f*sy, 3.30512f*sx, 18.7391f*sy, 3.08691f*sx, 18.7178f*sy)
        p.cubicTo(2.9074f*sx, 18.7003f*sy, 2.72929f*sx, 18.676f*sy, 2.55371f*sx, 18.6445f*sy)
        p.cubicTo(2.28966f*sx, 18.5973f*sy, 2.07031f*sx, 18.4126f*sy, 1.97949f*sx, 18.1602f*sy)
        p.cubicTo(1.88883f*sx, 17.9079f*sy, 1.9401f*sx, 17.6265f*sy, 2.11328f*sx, 17.4219f*sy)
        p.cubicTo(2.51656f*sx, 16.9459f*sy, 2.80205f*sx, 16.3689f*sy, 2.92773f*sx, 15.7354f*sy)
        p.cubicTo(2.95059f*sx, 15.6201f*sy, 2.90583f*sx, 15.4182f*sy, 2.67383f*sx, 15.1924f*sy)
        p.cubicTo(1.02473f*sx, 13.5872f*sy, 0f, 11.4086f*sy, 0f, 9f*sy)
        p.cubicTo(0.000229441f*sx, 3.96953f*sy, 4.42813f*sx, 0f, 9.75f*sx, 0f)
        p.close()

        // Three dots (left, center, right)
        val dotCenters = listOf(6.0f, 9.75f, 13.5f)
        for (cx in dotCenters) {
            p.moveTo(cx*sx, 7.875f*sy)
            p.cubicTo((cx - 0.62119f)*sx, 7.875f*sy, (cx - 1.12479f)*sx, 8.37886f*sy, (cx - 1.125f)*sx, 9f*sy)
            p.cubicTo((cx - 1.125f)*sx, 9.62132f*sy, (cx - 0.62132f)*sx, 10.125f*sy, cx*sx, 10.125f*sy)
            p.cubicTo((cx + 0.62123f)*sx, 10.1249f*sy, (cx + 1.125f)*sx, 9.62126f*sy, (cx + 1.125f)*sx, 9f*sy)
            p.cubicTo((cx + 1.12479f)*sx, 8.37892f*sy, (cx + 0.6211f)*sx, 7.87511f*sy, cx*sx, 7.875f*sy)
            p.close()
        }

        return p
    }

    // Mini info-circle icon (19.2x19.2 viewBox) — About us row.
    // Outer circle + inner "i" body + dot, eoFill cuts the negative space.
    fun miniInfoCircleIconShapePath(size: Size): Path {
        val sx = size.width / 19.2002f
        val sy = size.height / 19.2002f
        val p = Path()

        // Outer circle
        p.moveTo(9.60059f*sx, 0f)
        p.cubicTo(14.9023f*sx, 0.000210838f*sy, 19.2002f*sx, 4.29878f*sy, 19.2002f*sx, 9.60059f*sy)
        p.cubicTo(19.2f*sx, 14.9022f*sy, 14.9022f*sx, 19.2f*sy, 9.60059f*sx, 19.2002f*sy)
        p.cubicTo(4.29878f*sx, 19.2002f*sy, 0.000210843f*sx, 14.9023f*sy, 0f, 9.60059f*sy)
        p.cubicTo(0f, 4.29865f*sy, 4.29865f*sx, 0f, 9.60059f*sx, 0f)
        p.close()

        // "i" body
        p.moveTo(8.40039f*sx, 8.40039f*sy)
        p.cubicTo(7.90347f*sx, 8.40039f*sy, 7.50021f*sx, 8.80293f*sy, 7.5f*sx, 9.2998f*sy)
        p.cubicTo(7.5f*sx, 9.79686f*sy, 7.90333f*sx, 10.2002f*sy, 8.40039f*sx, 10.2002f*sy)
        p.lineTo(8.7041f*sx, 10.2002f*sy)
        p.cubicTo(8.89567f*sx, 10.2004f*sy, 9.03834f*sx, 10.3784f*sy, 8.99707f*sx, 10.5654f*sy)
        p.lineTo(8.44629f*sx, 13.0439f*sy)
        p.cubicTo(8.15485f*sx, 14.3554f*sy, 9.1536f*sx, 15.6006f*sy, 10.4971f*sx, 15.6006f*sy)
        p.lineTo(10.7998f*sx, 15.6006f*sy)
        p.cubicTo(11.2969f*sx, 15.6006f*sy, 11.7002f*sx, 15.1973f*sy, 11.7002f*sx, 14.7002f*sy)
        p.cubicTo(11.7002f*sx, 14.2031f*sy, 11.2969f*sx, 13.7998f*sy, 10.7998f*sx, 13.7998f*sy)
        p.lineTo(10.4971f*sx, 13.7998f*sy)
        p.cubicTo(10.3051f*sx, 13.7998f*sy, 10.1625f*sx, 13.6219f*sy, 10.2041f*sx, 13.4346f*sy)
        p.lineTo(10.7549f*sx, 10.9561f*sy)
        p.cubicTo(11.0462f*sx, 9.64473f*sy, 10.0473f*sx, 8.40063f*sy, 8.7041f*sx, 8.40039f*sy)
        p.lineTo(8.40039f*sx, 8.40039f*sy)
        p.close()

        // "i" dot
        p.moveTo(9.60059f*sx, 3.60059f*sy)
        p.cubicTo(8.93797f*sx, 3.60059f*sy, 8.4006f*sx, 4.13724f*sy, 8.40039f*sx, 4.7998f*sy)
        p.cubicTo(8.40039f*sx, 5.46255f*sy, 8.93784f*sx, 6f*sy, 9.60059f*sx, 6f*sy)
        p.cubicTo(10.2631f*sx, 5.99979f*sy, 10.7998f*sx, 5.46242f*sy, 10.7998f*sx, 4.7998f*sy)
        p.cubicTo(10.7996f*sx, 4.13737f*sy, 10.263f*sx, 3.6008f*sy, 9.60059f*sx, 3.60059f*sy)
        p.close()

        return p
    }

    // MARK: - Profile action icons

    // X (Twitter) brand logo (24x24 viewBox). Two subpaths: filled body +
    // inner negative cutout. Use `eoFill` so the cutout reads as a hole.
    fun xLogoIconShapePath(size: Size): Path {
        val sx = size.width / 24f
        val sy = size.height / 24f
        val p = Path()

        // Outer X body
        p.moveTo(2.04884f*sx, 2.99998f*sy)
        p.cubicTo(2.56264f*sx, 3.0194f*sy, 3.15765f*sx, 3.00601f*sy, 3.67534f*sx, 3.00604f*sy)
        p.lineTo(6.61054f*sx, 3.00648f*sy)
        p.lineTo(7.71207f*sx, 3.00668f*sy)
        p.cubicTo(7.87821f*sx, 3.00701f*sy, 8.30302f*sx, 2.97093f*sy, 8.40303f*sx, 3.09686f*sy)
        p.cubicTo(8.55282f*sx, 3.28549f*sy, 8.70297f*sx, 3.49232f*sy, 8.84801f*sx, 3.68654f*sy)
        p.lineTo(9.65723f*sx, 4.75478f*sy)
        p.lineTo(12.6829f*sx, 8.75276f*sy)
        p.cubicTo(13.0949f*sx, 8.25987f*sy, 13.5539f*sx, 7.75459f*sy, 13.9789f*sx, 7.26891f*sy)
        p.lineTo(16.3849f*sx, 4.52022f*sy)
        p.lineTo(17.22f*sx, 3.56247f*sy)
        p.cubicTo(17.3089f*sx, 3.45961f*sy, 17.6275f*sx, 3.08207f*sy, 17.7133f*sx, 3.01931f*sy)
        p.cubicTo(18.0051f*sx, 3.00093f*sy, 18.3536f*sx, 3.00612f*sy, 18.6492f*sx, 3.00601f*sy)
        p.lineTo(20.044f*sx, 3.00637f*sy)
        p.cubicTo(20.2593f*sx, 3.00657f*sy, 20.5589f*sx, 3.01712f*sy, 20.7653f*sx, 3.0043f*sy)
        p.cubicTo(20.6321f*sx, 3.18495f*sy, 20.3648f*sx, 3.47119f*sy, 20.2121f*sx, 3.64239f*sy)
        p.lineTo(19.5187f*sx, 4.43343f*sy)
        p.lineTo(16.4472f*sx, 7.94393f*sy)
        p.lineTo(14.7303f*sx, 9.90476f*sy)
        p.cubicTo(14.6071f*sx, 10.0451f*sy, 14.2046f*sx, 10.5298f*sy, 14.0876f*sx, 10.6206f*sy)
        p.cubicTo(14.2763f*sx, 10.8475f*sy, 14.4966f*sx, 11.154f*sy, 14.6768f*sx, 11.3921f*sy)
        p.lineTo(15.8798f*sx, 12.9852f*sy)
        p.lineTo(20.0457f*sx, 18.4922f*sy)
        p.lineTo(21.3549f*sx, 20.2225f*sy)
        p.cubicTo(21.4662f*sx, 20.3692f*sy, 21.8405f*sx, 20.8832f*sy, 21.9511f*sx, 20.9879f*sy)
        p.cubicTo(21.6858f*sx, 20.9691f*sy, 21.2256f*sx, 20.9837f*sy, 20.9448f*sx, 20.9843f*sy)
        p.lineTo(17.6066f*sx, 20.9845f*sy)
        p.lineTo(16.5356f*sx, 20.9847f*sy)
        p.cubicTo(16.2893f*sx, 20.9847f*sy, 16.0329f*sx, 20.9903f*sy, 15.7882f*sx, 20.9722f*sy)
        p.cubicTo(15.7086f*sx, 20.8881f*sy, 15.5766f*sx, 20.7044f*sy, 15.5031f*sx, 20.6084f*sy)
        p.lineTo(14.9583f*sx, 19.8942f*sy)
        p.lineTo(13.1037f*sx, 17.4696f*sy)
        p.lineTo(11.6707f*sx, 15.5961f*sy)
        p.lineTo(11.2545f*sx, 15.0554f*sy)
        p.cubicTo(11.1721f*sx, 14.9495f*sy, 11.06f*sx, 14.8162f*sy, 10.9928f*sx, 14.7047f*sy)
        p.cubicTo(10.5467f*sx, 15.2391f*sy, 10.047f*sx, 15.7859f*sy, 9.58606f*sx, 16.3127f*sy)
        p.lineTo(7.19988f*sx, 19.0397f*sy)
        p.lineTo(6.15709f*sx, 20.2308f*sy)
        p.cubicTo(6.02005f*sx, 20.3896f*sy, 5.63328f*sx, 20.8514f*sy, 5.49177f*sx, 20.9727f*sy)
        p.cubicTo(5.25292f*sx, 20.9925f*sy, 4.92576f*sx, 20.9842f*sy, 4.68283f*sx, 20.9842f*sy)
        p.lineTo(3.28032f*sx, 20.9849f*sy)
        p.cubicTo(2.99839f*sx, 20.9856f*sy, 2.68627f*sx, 20.9804f*sy, 2.40768f*sx, 21f*sy)
        p.cubicTo(3.01739f*sx, 20.3387f*sy, 3.61301f*sx, 19.6337f*sy, 4.20588f*sx, 18.9552f*sy)
        p.lineTo(7.78715f*sx, 14.8673f*sy)
        p.cubicTo(8.37134f*sx, 14.1997f*sy, 8.97144f*sx, 13.4872f*sy, 9.56843f*sx, 12.8355f*sy)
        p.cubicTo(9.49962f*sx, 12.7701f*sy, 9.18462f*sx, 12.3497f*sy, 9.11427f*sx, 12.2586f*sy)
        p.lineTo(7.98974f*sx, 10.7872f*sy)
        p.lineTo(3.65727f*sx, 5.12077f*sy)
        p.lineTo(2.50051f*sx, 3.60831f*sy)
        p.cubicTo(2.42919f*sx, 3.5145f*sy, 2.0689f*sx, 3.07186f*sy, 2.04884f*sx, 2.99998f*sy)
        p.close()

        // Inner cutout (the diagonal X negative space)
        p.moveTo(16.6441f*sx, 19.1485f*sy)
        p.cubicTo(17.028f*sx, 19.1624f*sy, 17.4482f*sx, 19.1136f*sy, 17.8369f*sx, 19.1337f*sy)
        p.cubicTo(17.9771f*sx, 19.141f*sy, 18.1291f*sx, 19.1222f*sy, 18.2691f*sx, 19.1405f*sy)
        p.lineTo(18.2805f*sx, 19.1258f*sy)
        p.cubicTo(18.22f*sx, 19.0085f*sy, 18.0862f*sx, 18.8527f*sy, 18.0021f*sx, 18.7419f*sy)
        p.lineTo(17.5387f*sx, 18.1266f*sy)
        p.lineTo(15.7169f*sx, 15.7192f*sy)
        p.lineTo(9.62381f*sx, 7.66426f*sy)
        p.lineTo(7.99536f*sx, 5.51178f*sy)
        p.cubicTo(7.87386f*sx, 5.35274f*sy, 7.75396f*sx, 5.19247f*sy, 7.63569f*sx, 5.03102f*sy)
        p.cubicTo(7.59357f*sx, 4.97354f*sy, 7.49078f*sx, 4.82822f*sy, 7.44983f*sx, 4.78146f*sy)
        p.cubicTo(7.40274f*sx, 4.72767f*sy, 7.04774f*sx, 4.74686f*sy, 6.96907f*sx, 4.7477f*sy)
        p.cubicTo(6.68086f*sx, 4.7499f*sy, 6.39263f*sx, 4.75037f*sy, 6.10441f*sx, 4.74911f*sy)
        p.cubicTo(5.98999f*sx, 4.74926f*sy, 5.74449f*sx, 4.75868f*sy, 5.64721f*sx, 4.74546f*sy)
        p.cubicTo(5.64594f*sx, 4.75505f*sy, 5.64469f*sx, 4.76466f*sy, 5.64342f*sx, 4.77426f*sy)
        p.cubicTo(5.84297f*sx, 5.04811f*sy, 6.12397f*sx, 5.41173f*sy, 6.3219f*sx, 5.66973f*sy)
        p.lineTo(13.6522f*sx, 15.2519f*sy)
        p.lineTo(15.6057f*sx, 17.8034f*sy)
        p.lineTo(16.2299f*sx, 18.6213f*sy)
        p.cubicTo(16.3434f*sx, 18.7717f*sy, 16.519f*sx, 19.0225f*sy, 16.6441f*sx, 19.1485f*sy)
        p.close()

        return p
    }

    // Streamline Remix Bug-Fill (24x24 viewBox) — Report a bug row.
    // Beetle silhouette with antennae cap (head segment).
    fun bugFillIconShapePath(size: Size): Path {
        val sx = size.width / 24f
        val sy = size.height / 24f
        val p = Path()

        // Beetle body with limbs
        p.moveTo(6.05636f*sx, 8.30049f*sy)
        p.cubicTo(6.11995f*sx, 8.19854f*sy, 6.18609f*sx, 8.09835f*sy, 6.25469f*sx, 8f*sy)
        p.lineTo(17.7453f*sx, 8f*sy)
        p.cubicTo(17.8139f*sx, 8.09835f*sy, 17.88f*sx, 8.19854f*sy, 17.9436f*sx, 8.30049f*sy)
        p.lineTo(19.9641f*sx, 7.13397f*sy)
        p.lineTo(20.9641f*sx, 8.86602f*sy)
        p.lineTo(18.7512f*sx, 10.1436f*sy)
        p.cubicTo(18.9134f*sx, 10.7348f*sy, 19f*sx, 11.3573f*sy, 19f*sx, 12f*sy)
        p.lineTo(19f*sx, 13f*sy)
        p.lineTo(22f*sx, 13f*sy)
        p.lineTo(22f*sx, 15f*sy)
        p.lineTo(19f*sx, 15f*sy)
        p.cubicTo(19f*sx, 15.9534f*sy, 18.8094f*sx, 16.8623f*sy, 18.4642f*sx, 17.6907f*sy)
        p.lineTo(20.9641f*sx, 19.134f*sy)
        p.lineTo(19.9641f*sx, 20.866f*sy)
        p.lineTo(17.4383f*sx, 19.4077f*sy)
        p.cubicTo(16.3533f*sx, 20.7447f*sy, 14.7853f*sx, 21.6737f*sy, 13f*sx, 21.9291f*sy)
        p.lineTo(13f*sx, 14f*sy)
        p.lineTo(11f*sx, 14f*sy)
        p.lineTo(11f*sx, 21.9291f*sy)
        p.cubicTo(9.21467f*sx, 21.6737f*sy, 7.64665f*sx, 20.7447f*sy, 6.56171f*sx, 19.4077f*sy)
        p.lineTo(4.0359f*sx, 20.866f*sy)
        p.lineTo(3.0359f*sx, 19.134f*sy)
        p.lineTo(5.5358f*sx, 17.6907f*sy)
        p.cubicTo(5.19061f*sx, 16.8623f*sy, 5f*sx, 15.9534f*sy, 5f*sx, 15f*sy)
        p.lineTo(2f*sx, 15f*sy)
        p.lineTo(2f*sx, 13f*sy)
        p.lineTo(5f*sx, 13f*sy)
        p.lineTo(5f*sx, 12f*sy)
        p.cubicTo(5f*sx, 11.3573f*sy, 5.08661f*sx, 10.7348f*sy, 5.2488f*sx, 10.1436f*sy)
        p.lineTo(3.0359f*sx, 8.86602f*sy)
        p.lineTo(4.0359f*sx, 7.13397f*sy)
        p.lineTo(6.05636f*sx, 8.30049f*sy)
        p.close()

        // Head segment
        p.moveTo(8f*sx, 6f*sy)
        p.cubicTo(8f*sx, 3.79086f*sy, 9.79086f*sx, 2f*sy, 12f*sx, 2f*sy)
        p.cubicTo(14.2091f*sx, 2f*sy, 16f*sx, 3.79086f*sy, 16f*sx, 6f*sy)
        p.lineTo(8f*sx, 6f*sy)
        p.close()

        return p
    }

    // Streamline Remix Vip-Diamond-Fill (24x24 viewBox) — Suggest a feature row.
    fun vipDiamondFillIconShapePath(size: Size): Path {
        val sx = size.width / 24f
        val sy = size.height / 24f
        val p = Path()

        p.moveTo(4.87759f*sx, 3.00275f*sy)
        p.lineTo(19.1319f*sx, 3.00275f*sy)
        p.cubicTo(19.4518f*sx, 3.00275f*sy, 19.7524f*sx, 3.15583f*sy, 19.9406f*sx, 3.41457f*sy)
        p.lineTo(23.7634f*sx, 8.67097f*sy)
        p.cubicTo(23.9037f*sx, 8.86385f*sy, 23.8882f*sx, 9.12895f*sy, 23.7265f*sx, 9.30419f*sy)
        p.lineTo(12.3721f*sx, 21.6047f*sy)
        p.cubicTo(12.1848f*sx, 21.8076f*sy, 11.8685f*sx, 21.8203f*sy, 11.6656f*sx, 21.633f*sy)
        p.cubicTo(11.6558f*sx, 21.6239f*sy, 11.6464f*sx, 21.6145f*sy, 11.6373f*sx, 21.6047f*sy)
        p.lineTo(0.282992f*sx, 9.30419f*sy)
        p.cubicTo(0.121226f*sx, 9.12895f*sy, 0.10575f*sx, 8.86385f*sy, 0.246026f*sx, 8.67097f*sy)
        p.lineTo(4.06886f*sx, 3.41457f*sy)
        p.cubicTo(4.25704f*sx, 3.15583f*sy, 4.55766f*sx, 3.00275f*sy, 4.87759f*sx, 3.00275f*sy)
        p.close()

        return p
    }

    // Streamline Remix Share-Box-Line (16x16 viewBox) — external-link trailing
    // glyph on social rows.
    fun shareBoxLineIconShapePath(size: Size): Path {
        val sx = size.width / 16f
        val sy = size.height / 16f
        val p = Path()

        // Outer box (lower-left rectangle with curved corners)
        p.moveTo(6.66667f*sx, 2f*sy)
        p.lineTo(6.66667f*sx, 3.33333f*sy)
        p.lineTo(3.33333f*sx, 3.33333f*sy)
        p.lineTo(3.33333f*sx, 12.6667f*sy)
        p.lineTo(12.6667f*sx, 12.6667f*sy)
        p.lineTo(12.6667f*sx, 9.33333f*sy)
        p.lineTo(14f*sx, 9.33333f*sy)
        p.lineTo(14f*sx, 13.3333f*sy)
        p.cubicTo(14f*sx, 13.7015f*sy, 13.7015f*sx, 14f*sy, 13.3333f*sx, 14f*sy)
        p.lineTo(2.66667f*sx, 14f*sy)
        p.cubicTo(2.29848f*sx, 14f*sy, 2f*sx, 13.7015f*sy, 2f*sx, 13.3333f*sy)
        p.lineTo(2f*sx, 2.66667f*sy)
        p.cubicTo(2f*sx, 2.29848f*sy, 2.29848f*sx, 2f*sy, 2.66667f*sx, 2f*sy)
        p.lineTo(6.66667f*sx, 2f*sy)
        p.close()

        // Arrow + corner triangle
        p.moveTo(11.7239f*sx, 3.33333f*sy)
        p.lineTo(8.66667f*sx, 3.33333f*sy)
        p.lineTo(8.66667f*sx, 2f*sy)
        p.lineTo(14f*sx, 2f*sy)
        p.lineTo(14f*sx, 7.33333f*sy)
        p.lineTo(12.6667f*sx, 7.33333f*sy)
        p.lineTo(12.6667f*sx, 4.27614f*sy)
        p.lineTo(8f*sx, 8.9428f*sy)
        p.lineTo(7.0572f*sx, 8f*sy)
        p.lineTo(11.7239f*sx, 3.33333f*sy)
        p.close()

        return p
    }

    // Two-link chain icon (19.6569x19.6568 viewBox) — used on the "Payment link" card.
    // Three subpaths: top-right ring arm, bottom-left ring arm, diagonal connector.
    fun chainLinkIconShapePath(size: Size): Path {
        val sx = size.width / 19.6569f
        val sy = size.height / 19.6568f
        val p = Path()

        // Top-right ring arm
        p.moveTo(16.1924f*sx, 13.3639f*sy)
        p.lineTo(14.7782f*sx, 11.9497f*sy)
        p.lineTo(16.1924f*sx, 10.5355f*sy)
        p.cubicTo(18.145f*sx, 8.58293f*sy, 18.145f*sx, 5.41709f*sy, 16.1924f*sx, 3.46447f*sy)
        p.cubicTo(14.2398f*sx, 1.51184f*sy, 11.0739f*sx, 1.51184f*sy, 9.12131f*sx, 3.46447f*sy)
        p.lineTo(7.7071f*sx, 4.87868f*sy)
        p.lineTo(6.29289f*sx, 3.46447f*sy)
        p.lineTo(7.7071f*sx, 2.05025f*sy)
        p.cubicTo(10.4408f*sx, -0.683417f*sy, 14.8729f*sx, -0.683417f*sy, 17.6066f*sx, 2.05025f*sy)
        p.cubicTo(20.3403f*sx, 4.78392f*sy, 20.3403f*sx, 9.21603f*sy, 17.6066f*sx, 11.9497f*sy)
        p.lineTo(16.1924f*sx, 13.3639f*sy)
        p.close()

        // Bottom-left ring arm
        p.moveTo(13.3639f*sx, 16.1924f*sy)
        p.lineTo(11.9497f*sx, 17.6066f*sy)
        p.cubicTo(9.21611f*sx, 20.3402f*sy, 4.78392f*sx, 20.3402f*sy, 2.05025f*sx, 17.6066f*sy)
        p.cubicTo(-0.683417f*sx, 14.8729f*sy, -0.683417f*sx, 10.4407f*sy, 2.05025f*sx, 7.70711f*sy)
        p.lineTo(3.46446f*sx, 6.29289f*sy)
        p.lineTo(4.87868f*sx, 7.70711f*sy)
        p.lineTo(3.46446f*sx, 9.12133f*sy)
        p.cubicTo(1.51184f*sx, 11.0739f*sy, 1.51184f*sx, 14.2397f*sy, 3.46446f*sx, 16.1924f*sy)
        p.cubicTo(5.41708f*sx, 18.145f*sy, 8.58291f*sx, 18.145f*sy, 10.5355f*sx, 16.1924f*sy)
        p.lineTo(11.9497f*sx, 14.7781f*sy)
        p.lineTo(13.3639f*sx, 16.1924f*sy)
        p.close()

        // Diagonal connector
        p.moveTo(12.6568f*sx, 5.58579f*sy)
        p.lineTo(14.0711f*sx, 7f*sy)
        p.lineTo(7f*sx, 14.071f*sy)
        p.lineTo(5.58578f*sx, 12.6568f*sy)
        p.lineTo(12.6568f*sx, 5.58579f*sy)
        p.close()

        return p
    }

    // Filled bank/columned-building icon (16.6667x16.6667 viewBox) — used on
    // the "Bank Transfer" coming-soon card. Base bar + 4 columns + roof
    // trapezoid + small windowed circle (rendered as a hole via eoFill).
    fun bankFillIconShapePath(size: Size): Path {
        val sx = size.width / 16.6667f
        val sy = size.height / 16.6667f
        val p = Path()

        // Base bar
        p.moveTo(0f, 15f*sy)
        p.lineTo(16.6667f*sx, 15f*sy)
        p.lineTo(16.6667f*sx, 16.6667f*sy)
        p.lineTo(0f, 16.6667f*sy)
        p.lineTo(0f, 15f*sy)
        p.close()

        // Column 1
        p.moveTo(1.66667f*sx, 8.33333f*sy)
        p.lineTo(3.33333f*sx, 8.33333f*sy)
        p.lineTo(3.33333f*sx, 14.1667f*sy)
        p.lineTo(1.66667f*sx, 14.1667f*sy)
        p.lineTo(1.66667f*sx, 8.33333f*sy)
        p.close()

        // Column 2
        p.moveTo(5.83333f*sx, 8.33333f*sy)
        p.lineTo(7.5f*sx, 8.33333f*sy)
        p.lineTo(7.5f*sx, 14.1667f*sy)
        p.lineTo(5.83333f*sx, 14.1667f*sy)
        p.lineTo(5.83333f*sx, 8.33333f*sy)
        p.close()

        // Column 3
        p.moveTo(9.16667f*sx, 8.33333f*sy)
        p.lineTo(10.8333f*sx, 8.33333f*sy)
        p.lineTo(10.8333f*sx, 14.1667f*sy)
        p.lineTo(9.16667f*sx, 14.1667f*sy)
        p.lineTo(9.16667f*sx, 8.33333f*sy)
        p.close()

        // Column 4
        p.moveTo(13.3333f*sx, 8.33333f*sy)
        p.lineTo(15f*sx, 8.33333f*sy)
        p.lineTo(15f*sx, 14.1667f*sy)
        p.lineTo(13.3333f*sx, 14.1667f*sy)
        p.lineTo(13.3333f*sx, 8.33333f*sy)
        p.close()

        // Roof trapezoid
        p.moveTo(0f, 4.16667f*sy)
        p.lineTo(8.33333f*sx, 0f)
        p.lineTo(16.6667f*sx, 4.16667f*sy)
        p.lineTo(16.6667f*sx, 7.5f*sy)
        p.lineTo(0f, 7.5f*sy)
        p.lineTo(0f, 4.16667f*sy)
        p.close()

        // Small circular window on the pediment (eoFill turns this into a hole)
        p.moveTo(8.33333f*sx, 5f*sy)
        p.cubicTo(8.79358f*sx, 5f*sy, 9.16667f*sx, 4.6269f*sy, 9.16667f*sx, 4.16667f*sy)
        p.cubicTo(9.16667f*sx, 3.70643f*sy, 8.79358f*sx, 3.33333f*sy, 8.33333f*sx, 3.33333f*sy)
        p.cubicTo(7.87308f*sx, 3.33333f*sy, 7.5f*sx, 3.70643f*sy, 7.5f*sx, 4.16667f*sy)
        p.cubicTo(7.5f*sx, 4.6269f*sy, 7.87308f*sx, 5f*sy, 8.33333f*sx, 5f*sy)
        p.close()

        return p
    }

    // Outlined envelope/mail icon (20x18 viewBox) — used on the "Pay to email"
    // coming-soon card. Outer rounded rect + inner V-flap cutout (eoFill).
    fun mailLineIconShapePath(size: Size): Path {
        val sx = size.width / 20f
        val sy = size.height / 18f
        val p = Path()

        // Outer rounded rectangle (envelope outline)
        p.moveTo(1f*sx, 0f)
        p.lineTo(19f*sx, 0f)
        p.cubicTo(19.5523f*sx, 0f, 20f*sx, 0.44772f*sy, 20f*sx, 1f*sy)
        p.lineTo(20f*sx, 17f*sy)
        p.cubicTo(20f*sx, 17.5523f*sy, 19.5523f*sx, 18f*sy, 19f*sx, 18f*sy)
        p.lineTo(1f*sx, 18f*sy)
        p.cubicTo(0.44772f*sx, 18f*sy, 0f, 17.5523f*sy, 0f, 17f*sy)
        p.lineTo(0f, 1f*sy)
        p.cubicTo(0f, 0.44772f*sy, 0.44772f*sx, 0f, 1f*sx, 0f)
        p.close()

        // Inner cutout — V-shape under the flap that defines the body interior
        p.moveTo(18f*sx, 4.23792f*sy)
        p.lineTo(10.0718f*sx, 11.338f*sy)
        p.lineTo(2f*sx, 4.21594f*sy)
        p.lineTo(2f*sx, 16f*sy)
        p.lineTo(18f*sx, 16f*sy)
        p.lineTo(18f*sx, 4.23792f*sy)
        p.close()

        // Top flap V (cuts the seam down to the contents)
        p.moveTo(2.51146f*sx, 2f*sy)
        p.lineTo(10.0619f*sx, 8.662f*sy)
        p.lineTo(17.501f*sx, 2f*sy)
        p.lineTo(2.51146f*sx, 2f*sy)
        p.close()

        return p
    }

    // Single filled chevron pointing right (4.74986x7.99986 viewBox).
    fun chevronRightIconShapePath(size: Size): Path {
        val sx = size.width / 4.74986f
        val sy = size.height / 7.99986f
        val p = Path()

        p.moveTo(0.21967f*sx, 0.21967f*sy)
        p.cubicTo(0.512563f*sx, -0.0732233f*sy, 0.987324f*sx, -0.0732233f*sy, 1.28022f*sx, 0.21967f*sy)
        p.lineTo(4.53022f*sx, 3.46967f*sy)
        p.cubicTo(4.82305f*sx, 3.76257f*sy, 4.82309f*sx, 4.23734f*sy, 4.53022f*sx, 4.53022f*sy)
        p.lineTo(1.28022f*sx, 7.78022f*sy)
        p.cubicTo(0.987342f*sx, 8.07309f*sy, 0.512568f*sx, 8.07305f*sy, 0.21967f*sx, 7.78022f*sy)
        p.cubicTo(-0.0732233f*sx, 7.48732f*sy, -0.0732233f*sx, 7.01256f*sy, 0.21967f*sx, 6.71967f*sy)
        p.lineTo(2.9394f*sx, 3.99994f*sy)
        p.lineTo(0.21967f*sx, 1.28022f*sy)
        p.cubicTo(-0.0732233f*sx, 0.987324f*sy, -0.0732233f*sx, 0.512563f*sy, 0.21967f*sx, 0.21967f*sy)
        p.close()

        return p
    }

    // Streamline Remix Share-Forward-Fill (12x12 viewBox) — curved arrow with
    // hooked tail. Default points to the right (use `.scaleEffect(x: -1, y: 1)`
    // for the left-facing "You receive" variant).
    fun shareForwardFillIconShapePath(size: Size): Path {
        val sx = size.width / 12f
        val sy = size.height / 12f
        val p = Path()

        p.moveTo(6.5f*sx, 7f*sy)
        p.lineTo(5.5f*sx, 7f*sy)
        p.cubicTo(3.77101f*sx, 7f*sy, 2.26977f*sx, 7.9751f*sy, 1.51619f*sx, 9.40535f*sy)
        p.cubicTo(1.50546f*sx, 9.27165f*sy, 1.5f*sx, 9.13645f*sy, 1.5f*sx, 9f*sy)
        p.cubicTo(1.5f*sx, 6.2386f*sy, 3.73858f*sx, 4f*sy, 6.5f*sx, 4f*sy)
        p.lineTo(6.5f*sx, 1.5f*sy)
        p.lineTo(11.5f*sx, 5.5f*sy)
        p.lineTo(6.5f*sx, 9.5f*sy)
        p.lineTo(6.5f*sx, 7f*sy)
        p.close()

        return p
    }

    // Streamline Remix `micro/check` (14x14 viewBox) — two overlapping cursive
    // checkmarks (the "delivered" double-check). Default color is the Figma
    // green `#56E79D`. Use as a confirmed-delivery footer indicator.
    fun microDoubleCheckIconShapePath(size: Size): Path {
        val sx = size.width / 14f
        val sy = size.height / 14f
        val p = Path()

        // First (leading) checkmark
        p.moveTo(7.55551f*sx, 4.84156f*sy)
        p.cubicTo(7.71641f*sx, 4.60082f*sy, 8.04199f*sx, 4.53555f*sy, 8.28305f*sx, 4.69606f*sy)
        p.cubicTo(8.5243f*sx, 4.85689f*sy, 8.58939f*sx, 5.18332f*sy, 8.42855f*sx, 5.42457f*sy)
        p.lineTo(4.92855f*sx, 10.6746f*sy)
        p.cubicTo(4.84131f*sx, 10.8053f*sy, 4.70021f*sx, 10.8905f*sy, 4.54379f*sx, 10.906f*sy)
        p.cubicTo(4.38736f*sx, 10.9215f*sy, 4.23214f*sx, 10.8657f*sy, 4.12094f*sx, 10.7546f*sy)
        p.lineTo(2.02035f*sx, 8.65406f*sy)
        p.cubicTo(1.81576f*sx, 8.44904f*sy, 1.81556f*sx, 8.11678f*sy, 2.02035f*sx, 7.91188f*sy)
        p.cubicTo(2.22538f*sx, 7.70685f*sy, 2.55849f*sx, 7.70685f*sy, 2.76352f*sx, 7.91188f*sy)
        p.lineTo(4.41f*sx, 9.55934f*sy)
        p.lineTo(7.55551f*sx, 4.84156f*sy)
        p.close()

        // Second (trailing) checkmark, offset to the right
        p.moveTo(11.289f*sx, 4.84154f*sy)
        p.cubicTo(11.4499f*sx, 4.60081f*sy, 11.7755f*sx, 4.53549f*sy, 12.0165f*sx, 4.69604f*sy)
        p.cubicTo(12.2578f*sx, 4.85687f*sy, 12.3229f*sx, 5.1833f*sy, 12.162f*sx, 5.42455f*sy)
        p.lineTo(8.66202f*sx, 10.6746f*sy)
        p.cubicTo(8.5748f*sx, 10.8053f*sy, 8.43366f*sx, 10.8905f*sy, 8.27726f*sx, 10.906f*sy)
        p.cubicTo(8.12084f*sx, 10.9215f*sy, 7.96561f*sx, 10.8657f*sy, 7.8544f*sx, 10.7546f*sy)
        p.lineTo(5.75382f*sx, 8.65404f*sy)
        p.cubicTo(5.54917f*sx, 8.44901f*sy, 5.54897f*sx, 8.11677f*sy, 5.75382f*sx, 7.91186f*sy)
        p.cubicTo(5.95884f*sx, 7.70683f*sy, 6.29196f*sx, 7.70683f*sy, 6.49698f*sx, 7.91186f*sy)
        p.lineTo(8.14347f*sx, 9.55932f*sy)
        p.lineTo(11.289f*sx, 4.84154f*sy)
        p.close()

        return p
    }

    // Upload-2-Fill (Streamline Remix) — tray at the bottom with an arrow
    // pointing up out of it (12x12 viewBox).
    fun withdrawTrayIconShapePath(size: Size): Path {
        val sx = size.width / 12f
        val sy = size.height / 12f
        val p = Path()
        // Tray (same outline as Download-2-Fill)
        p.moveTo(2f*sx, 9.5f*sy)
        p.lineTo(10f*sx, 9.5f*sy)
        p.lineTo(10f*sx, 6f*sy)
        p.lineTo(11f*sx, 6f*sy)
        p.lineTo(11f*sx, 10f*sy)
        p.cubicTo(11f*sx, 10.2762f*sy, 10.7761f*sx, 10.5f*sy, 10.5f*sx, 10.5f*sy)
        p.lineTo(1.5f*sx, 10.5f*sy)
        p.cubicTo(1.22386f*sx, 10.5f*sy, 1f*sx, 10.2762f*sy, 1f*sx, 10f*sy)
        p.lineTo(1f*sx, 6f*sy)
        p.lineTo(2f*sx, 6f*sy)
        p.close()

        // Up arrow
        p.moveTo(7f*sx, 4.5f*sy)
        p.lineTo(7f*sx, 7.5f*sy)
        p.lineTo(5f*sx, 7.5f*sy)
        p.lineTo(5f*sx, 4.5f*sy)
        p.lineTo(2.5f*sx, 4.5f*sy)
        p.lineTo(6f*sx, 1f*sy)
        p.lineTo(9.5f*sx, 4.5f*sy)
        p.close()
        return p
    }

    // User-Search-Line (Streamline Remix) — a person silhouette with a
    // magnifying glass (18.9497x21.9497 viewBox). Outline style: head ring,
    // shoulder crescent, and magnifier ring. Render with `FillStyle(eoFill: true)`
    // so the inner circles read as holes. Used on the New Payment empty-contacts
    // CTA that routes to the Contacts page.
    fun userSearchLineIconShapePath(size: Size): Path {
        val sx = size.width / 18.9497f
        val sy = size.height / 21.9497f
        fun pt(x: Float, y: Float) = Offset(x * sx, y * sy)
        val p = Path()

        // Shoulder crescent
        p.moveTo(pt(8f, 13f))
        p.lineTo(pt(8f, 15f))
        p.cubicTo(pt(4.68629f, 15f), pt(2f, 17.6863f), pt(2f, 21f))
        p.lineTo(pt(0f, 21f))
        p.cubicTo(pt(0f, 16.5817f), pt(3.58172f, 13f), pt(8f, 13f))
        p.close()

        // Head — outer
        p.moveTo(pt(8f, 12f))
        p.cubicTo(pt(4.685f, 12f), pt(2f, 9.315f), pt(2f, 6f))
        p.cubicTo(pt(2f, 2.685f), pt(4.685f, 0f), pt(8f, 0f))
        p.cubicTo(pt(11.315f, 0f), pt(14f, 2.685f), pt(14f, 6f))
        p.cubicTo(pt(14f, 9.315f), pt(11.315f, 12f), pt(8f, 12f))
        p.close()

        // Head — inner (hole)
        p.moveTo(pt(8f, 10f))
        p.cubicTo(pt(10.21f, 10f), pt(12f, 8.21f), pt(12f, 6f))
        p.cubicTo(pt(12f, 3.79f), pt(10.21f, 2f), pt(8f, 2f))
        p.cubicTo(pt(5.79f, 2f), pt(4f, 3.79f), pt(4f, 6f))
        p.cubicTo(pt(4f, 8.21f), pt(5.79f, 10f), pt(8f, 10f))
        p.close()

        // Magnifier — outer + handle
        p.moveTo(pt(17.4462f, 19.032f))
        p.lineTo(pt(18.9497f, 20.5355f))
        p.lineTo(pt(17.5355f, 21.9497f))
        p.lineTo(pt(16.032f, 20.4462f))
        p.cubicTo(pt(15.4365f, 20.7981f), pt(14.7418f, 21f), pt(14f, 21f))
        p.cubicTo(pt(11.7909f, 21f), pt(10f, 19.2091f), pt(10f, 17f))
        p.cubicTo(pt(10f, 14.7909f), pt(11.7909f, 13f), pt(14f, 13f))
        p.cubicTo(pt(16.2091f, 13f), pt(18f, 14.7909f), pt(18f, 17f))
        p.cubicTo(pt(18f, 17.7418f), pt(17.7981f, 18.4365f), pt(17.4462f, 19.032f))
        p.close()

        // Magnifier — inner (hole)
        p.moveTo(pt(14f, 19f))
        p.cubicTo(pt(15.1046f, 19f), pt(16f, 18.1046f), pt(16f, 17f))
        p.cubicTo(pt(16f, 15.8954f), pt(15.1046f, 15f), pt(14f, 15f))
        p.cubicTo(pt(12.8954f, 15f), pt(12f, 15.8954f), pt(12f, 17f))
        p.cubicTo(pt(12f, 18.1046f), pt(12.8954f, 19f), pt(14f, 19f))
        p.close()

        return p
    }

    // Person bust silhouette (head ring + shoulders crescent) traced from the
    // Figma contacts illustration (node 5895:4925, 80.41x80.41 viewBox). Meant to
    // be `.stroke()`d in white over the gradient card — see `ContactsEmptyState`.
    // The shoulders path is intentionally left open at the bottom (it runs off the
    // card edge in Figma); the head is a closed circle subpath.
    fun contactsPersonShapePath(size: Size): Path {
        val sx = size.width / 80.41f
        val sy = size.height / 80.41f
        fun pt(x: Float, y: Float) = Offset(x * sx, y * sy)
        val p = Path()

        // Shoulders (open path, runs off the bottom edge)
        p.moveTo(pt(71.7309f, 80.4099f))
        p.lineTo(pt(71.7309f, 69.1306f))
        p.cubicTo(pt(71.7309f, 66.693f), pt(71.1295f, 64.4944f), pt(69.9067f, 62.5267f))
        p.cubicTo(pt(68.6839f, 60.5551f), pt(67.0269f, 59.0934f), pt(64.9199f, 58.1175f))
        p.cubicTo(pt(60.1203f, 55.9029f), pt(55.8146f, 54.3097f), pt(51.9949f, 53.3339f))
        p.cubicTo(pt(48.2229f, 52.366f), pt(44.3036f, 51.8801f), pt(40.2528f, 51.8721f))
        p.cubicTo(pt(40.2528f, 51.8721f), pt(40.221f, 51.8721f), pt(40.205f, 51.8721f))
        p.cubicTo(pt(40.1891f, 51.8721f), pt(40.1732f, 51.8721f), pt(40.1572f, 51.8721f))
        p.cubicTo(pt(36.1065f, 51.8801f), pt(32.1872f, 52.366f), pt(28.4152f, 53.3339f))
        p.cubicTo(pt(24.5955f, 54.3097f), pt(20.2858f, 55.9029f), pt(15.4902f, 58.1175f))
        p.cubicTo(pt(13.3832f, 59.0934f), pt(11.7262f, 60.5551f), pt(10.5034f, 62.5267f))
        p.cubicTo(pt(9.28064f, 64.4984f), pt(8.6792f, 66.693f), pt(8.6792f, 69.1306f))
        p.lineTo(pt(8.6792f, 80.4099f))

        // Head (closed circle: cx 40.205, cy 30.1505, r 15.9322)
        p.addOval(Rect(Offset((40.205f - 15.9322f) * sx, (30.1505f - 15.9322f) * sy), Size(2f * 15.9322f * sx, 2f * 15.9322f * sy)))

        return p
    }

    // MARK: - Contact chat "No transactions yet" illustration (node 3717:19045)

    // Invoice/document body with rounded corners and a notched top-right corner,
    // traced from Figma node 3811:2526 (89.3564x107.512 viewBox). Fill with white
    // at 10% opacity; the corner fold is drawn separately by `InvoiceDocFoldShape`.
    fun invoiceDocBodyShapePath(size: Size): Path {
        val sx = size.width / 89.3564f
        val sy = size.height / 107.512f
        fun pt(x: Float, y: Float) = Offset(x * sx, y * sy)
        val p = Path()
        p.moveTo(pt(62.3411f, 0f))
        p.lineTo(pt(4.64917f, 0f))
        p.cubicTo(pt(2.07804f, 0f), pt(0f, 1.75871f), pt(0f, 3.94989f))
        p.lineTo(pt(0f, 103.562f))
        p.cubicTo(pt(0f, 105.753f), pt(2.07804f, 107.512f), pt(4.64917f, 107.512f))
        p.lineTo(pt(84.7065f, 107.512f))
        p.cubicTo(pt(87.2776f, 107.512f), pt(89.3556f, 105.753f), pt(89.3556f, 103.562f))
        p.lineTo(pt(89.3556f, 22.1136f))
        p.lineTo(pt(62.3411f, 0f))
        p.close()
        return p
    }

    // The folded top-right corner of the invoice document (Figma 3811:2526,
    // 89.3564x107.512 viewBox). Fill with the zk.money purple→blue gradient.
    fun invoiceDocFoldShapePath(size: Size): Path {
        val sx = size.width / 89.3564f
        val sy = size.height / 107.512f
        fun pt(x: Float, y: Float) = Offset(x * sx, y * sy)
        val p = Path()
        p.moveTo(pt(62.3418f, 0f))
        p.lineTo(pt(62.3418f, 19.144f))
        p.cubicTo(pt(62.3418f, 20.7873f), pt(63.962f, 22.1136f), pt(65.9696f, 22.1136f))
        p.lineTo(pt(89.3563f, 22.1136f))
        p.lineTo(pt(62.3418f, 0f))
        p.close()
        return p
    }

    // The three "text lines" on the invoice document (Figma 3811:2529,
    // 71.9797x21.1809 viewBox). Meant to be `.stroke()`d in white with round caps.
    fun invoiceLinesShapePath(size: Size): Path {
        val sx = size.width / 71.9797f
        val sy = size.height / 21.1809f
        fun pt(x: Float, y: Float) = Offset(x * sx, y * sy)
        val p = Path()
        for (y in listOf(20.7462f, 10.5906f, 0.434693f)) {
            p.moveTo(pt(71.545f, y))
            p.lineTo(pt(0.434693f, y))
        }
        return p
    }

    // The "$" glyph inside the coin badge (Figma 3811:2520, 40.7818x40.7818
    // viewBox) — an S-curve plus top/bottom ticks. Meant to be `.stroke()`d in
    // white with round caps/joins over the gradient circle.
    fun dollarSignShapePath(size: Size): Path {
        val sx = size.width / 40.7818f
        val sy = size.height / 40.7818f
        fun pt(x: Float, y: Float) = Offset(x * sx, y * sy)
        val p = Path()

        // S-curve (open path)
        p.moveTo(pt(15.0814f, 25.6573f))
        p.cubicTo(pt(15.9251f, 27.6821f), pt(17.9258f, 29.0802f), pt(20.264f, 29.0802f))
        p.cubicTo(pt(23.3736f, 29.0802f), pt(25.8805f, 27.7785f), pt(25.8805f, 24.669f))
        p.cubicTo(pt(25.8805f, 24.669f), pt(26.0251f, 20.6193f), pt(19.9747f, 20.6193f))
        p.cubicTo(pt(14.3342f, 20.6193f), pt(14.6475f, 16.2081f), pt(14.6475f, 16.2081f))
        p.cubicTo(pt(14.6475f, 13.0986f), pt(17.1545f, 11.7005f), pt(20.264f, 11.7005f))
        p.cubicTo(pt(22.6022f, 11.7005f), pt(24.6029f, 13.1227f), pt(25.4466f, 15.1234f))

        // Bottom tick
        p.moveTo(pt(20.2644f, 29.0812f))
        p.lineTo(pt(20.2644f, 31.3712f))

        // Top tick
        p.moveTo(pt(20.2644f, 9.41243f))
        p.lineTo(pt(20.2644f, 11.7024f))

        return p
    }

}
