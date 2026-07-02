package xyz.obsidion.nativeui.screens.qrcode

import android.graphics.Bitmap
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.google.zxing.qrcode.encoder.Encoder
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.CopyFeedbackButton

/**
 * Kotlin port of ios/Screens/QRCode/QRCodeCard.swift.
 *
 * QR rendering uses ZXing (`com.google.zxing:core`) in place of the iOS
 * CIQRCodeGenerator: the encoder produces the raw module matrix, which is
 * rasterized (with a 1-module quiet zone, matching CIFilter's) into an
 * [ImageBitmap] whose set modules are opaque — the brush is then masked
 * through it with BlendMode.SrcIn, mirroring `luminanceToAlpha` + mask.
 */

/**
 * Convert a claim paylink (`https://claim.zk.money/#<payload>` — the whole
 * inline-CBOR payload rides in the fragment) to its actionable
 * `zkmoney://claim/#<payload>` deeplink — used as the QR payload so a scan
 * opens the app directly, while the displayed link text keeps the clean
 * `claim.zk.money` form. Mirrors the TS `deeplinkPaylinkUrl`
 * (`src/utils/paylinkUrl.ts`).
 *
 * TEMPORARY: stopgap until the `claim.zk.money` universal/app link is set up.
 * A non-paylink URL (or one missing the payload) is returned unchanged (safe
 * no-op).
 */
fun paylinkDeeplink(url: String): String {
    val uri = runCatching { android.net.Uri.parse(url) }.getOrNull() ?: return url
    if (!uri.host.orEmpty().equals("claim.zk.money", ignoreCase = true)) return url
    val payload = uri.fragment.orEmpty()
    if (payload.isEmpty()) return url
    return "zkmoney://claim/#$payload"
}

@Composable
fun QRCodeCard(
    payload: String,
    displayLabel: String? = null,
    /** When false, render just the QR square without the link-icon + label footer. */
    showLabel: Boolean = true,
    /** Optional copy affordance shown at the trailing edge of the label footer. */
    onCopy: (() -> Unit)? = null,
    /**
     * When true, render the "Share link to get paid" card: white QR modules on
     * a lighter inner gradient panel, inset within a saturated gradient
     * container whose bottom band carries the link footer. Every in-app QR
     * card passes `invert = true`; the default gradient-modules-on-white card
     * is kept only for the legacy fallback.
     */
    invert: Boolean = false,
    /** QR error-correction level ("L" | "M" | "Q" | "H"). */
    correctionLevel: String = "H",
    modifier: Modifier = Modifier,
) {
    if (invert) {
        ShareCard(payload, displayLabel, showLabel, onCopy, correctionLevel, modifier)
    } else {
        DefaultCard(payload, displayLabel, showLabel, onCopy, correctionLevel, modifier)
    }
}

// MARK: - Default card (white card, gradient modules) — legacy/fallback only

@Composable
private fun DefaultCard(
    payload: String,
    displayLabel: String?,
    showLabel: Boolean,
    onCopy: (() -> Unit)?,
    correctionLevel: String,
    modifier: Modifier,
) {
    val shape = RoundedCornerShape(12.dp)
    Column(
        verticalArrangement = Arrangement.spacedBy(4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier
            .widthIn(max = 354.dp)
            .shadow(
                22.dp,
                shape,
                ambientColor = Color.Black.copy(alpha = 0.05f),
                spotColor = Color.Black.copy(alpha = 0.05f),
            )
            .clip(shape)
            .background(AppTheme.purpleCyanGradient)
            .padding(1.dp),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(1f)
                .clip(RoundedCornerShape(12.dp))
                .background(Color.White)
                .padding(38.dp),
        ) {
            MaskedModules(
                payload = payload,
                correctionLevel = correctionLevel,
                brush = Brush.linearGradient(
                    colors = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
                    start = Offset.Zero,
                    end = Offset(Float.POSITIVE_INFINITY, Float.POSITIVE_INFINITY),
                ),
                modifier = Modifier.fillMaxSize(),
            )
        }

        if (showLabel) {
            FooterRow(
                payload = payload,
                displayLabel = displayLabel,
                textColor = AppTheme.primaryText,
                underline = false,
                onCopy = onCopy,
            )
        }
    }
}

// MARK: - Share card (gradient container, white modules)

@Composable
private fun ShareCard(
    payload: String,
    displayLabel: String?,
    showLabel: Boolean,
    onCopy: (() -> Unit)?,
    correctionLevel: String,
    modifier: Modifier,
) {
    val shape = RoundedCornerShape(18.dp)
    // The card hugs its content: square panel + footer band; the saturated
    // gradient shows as a thin rim around the lighter inner panel and as the
    // darker footer band below it.
    Column(
        verticalArrangement = Arrangement.spacedBy(6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier
            .widthIn(max = 354.dp)
            .shadow(
                22.dp,
                shape,
                ambientColor = Color.Black.copy(alpha = 0.05f),
                spotColor = Color.Black.copy(alpha = 0.05f),
            )
            .clip(shape)
            .background(AppTheme.purpleCyanGradient)
            .padding(3.dp),
    ) {
        // Lighter panel: translucent white over the saturated gradient. The
        // encoder bakes a ~1-module quiet zone, so this padding stays small.
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(1f)
                .clip(RoundedCornerShape(15.dp))
                .background(Color.White.copy(alpha = 0.20f))
                .padding(20.dp),
        ) {
            MaskedModules(
                payload = payload,
                correctionLevel = correctionLevel,
                brush = SolidColor(Color.White),
                modifier = Modifier.fillMaxSize(),
            )
        }

        if (showLabel) {
            FooterRow(
                payload = payload,
                displayLabel = displayLabel,
                textColor = Color.White,
                underline = true,
                onCopy = onCopy,
            )
        }
    }
}

// MARK: - Footer (link + optional copy)

@Composable
private fun FooterRow(
    payload: String,
    displayLabel: String?,
    textColor: Color,
    underline: Boolean,
    onCopy: (() -> Unit)?,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .padding(horizontal = 18.dp)
            .padding(top = 4.dp, bottom = 6.dp),
    ) {
        IconShape(
            path = IconShapes::linkIconShapePath,
            tint = textColor,
            modifier = Modifier.size(10.dp),
        )

        BasicText(
            text = displayLabel ?: payload,
            style = AppTypography.appCaptionMedium.copy(
                color = textColor,
                letterSpacing = (-0.13).sp,
                textDecoration = if (underline) TextDecoration.Underline else TextDecoration.None,
            ),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )

        if (onCopy != null) {
            CopyFeedbackButton(action = onCopy) { copied ->
                if (copied) {
                    BasicText(
                        text = "✓",
                        style = TextStyle(
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = Color(0xFF34C759),
                        ),
                        modifier = Modifier.size(14.dp),
                    )
                } else {
                    Image(
                        painter = painterResource(R.drawable.icon_file_copy_line),
                        contentDescription = null,
                        colorFilter = ColorFilter.tint(textColor),
                        modifier = Modifier.size(14.dp),
                    )
                }
            }
        }
    }
}

// MARK: - QR rendering

/**
 * Draws the QR module mask filled with [brush] — the Compose analogue of the
 * SwiftUI `Rectangle().fill(fill).mask(qrImage.luminanceToAlpha())`.
 */
@Composable
private fun MaskedModules(
    payload: String,
    correctionLevel: String,
    brush: Brush,
    modifier: Modifier = Modifier,
) {
    val bitmap = remember(payload, correctionLevel) {
        makeQrImageBitmap(payload, correctionLevel)
    } ?: return

    Canvas(
        modifier = modifier.graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen),
    ) {
        drawImage(
            image = bitmap,
            dstSize = IntSize(size.width.toInt(), size.height.toInt()),
            filterQuality = FilterQuality.None,
        )
        drawRect(brush = brush, blendMode = BlendMode.SrcIn)
    }
}

/**
 * Encodes [payload] into a QR module matrix (ZXing encoder) and rasterizes it
 * 1px-per-module with a 1-module quiet zone: set modules opaque white,
 * everything else transparent.
 */
private fun makeQrImageBitmap(payload: String, correctionLevel: String): ImageBitmap? {
    if (payload.isEmpty()) return null
    return runCatching {
        val level = when (correctionLevel.uppercase()) {
            "L" -> ErrorCorrectionLevel.L
            "M" -> ErrorCorrectionLevel.M
            "Q" -> ErrorCorrectionLevel.Q
            else -> ErrorCorrectionLevel.H
        }
        val matrix = Encoder.encode(payload, level, null).matrix
        val quiet = 1
        val width = matrix.width + quiet * 2
        val height = matrix.height + quiet * 2
        val opaque = android.graphics.Color.WHITE
        val pixels = IntArray(width * height)
        for (y in 0 until matrix.height) {
            for (x in 0 until matrix.width) {
                if (matrix.get(x, y).toInt() == 1) {
                    pixels[(y + quiet) * width + (x + quiet)] = opaque
                }
            }
        }
        Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888).asImageBitmap()
    }.getOrNull()
}
