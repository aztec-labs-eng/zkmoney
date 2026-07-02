package xyz.obsidion.nativeui.screens.payments.shared

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.liquidGlassCapsule
import xyz.obsidion.nativeui.components.liquidGlassCircle
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Shared building blocks for the ported Payments screens (NewPayment,
 * Contacts, AddContactSheet). These pieces have no existing equivalent in
 * `components/` — they live here rather than in the shared component tree so
 * this port doesn't touch existing shared files.
 */

/**
 * Capsule tag-search field + trailing circular scan button, mirroring the
 * `searchBar` blocks in NewPaymentContentView.swift / ContactsView.swift /
 * AddContactSheetView.swift: search glyph, overlay placeholder (so the
 * placeholder uses `AppTheme.secondaryText`), clear button, glass chrome.
 *
 * TODO(android-port): the iOS scan button presents `QRScannerView` in a
 * full-screen cover. The QR scanner isn't ported to Android yet, so the
 * button renders (for visual fidelity) and calls [onScanTap] if provided —
 * otherwise it's inert.
 */
@Composable
fun TagSearchBar(
    searchText: String,
    onSearchTextChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    textStyle: TextStyle = TextStyle(
        fontFamily = AppFonts.sen,
        fontSize = 14.sp,
        fontWeight = FontWeight.Medium,
    ),
    focusRequester: FocusRequester? = null,
    onScanTap: (() -> Unit)? = null,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier.fillMaxWidth(),
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .weight(1f)
                .height(40.dp)
                .liquidGlassCapsule(
                    fallbackColor = Color.White.copy(alpha = 0.03f),
                    shadowColor = Color.Black.copy(alpha = 0.1f),
                    shadowRadius = 5.5.dp,
                )
                .padding(horizontal = 24.dp),
        ) {
            IconShape(
                path = IconShapes::searchIconShapePath,
                tint = AppTheme.secondaryText,
                modifier = Modifier.size(18.dp),
            )

            Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                if (searchText.isEmpty()) {
                    BasicText(
                        text = placeholder,
                        style = textStyle.copy(color = AppTheme.secondaryText),
                    )
                }
                BasicTextField(
                    value = searchText,
                    onValueChange = onSearchTextChange,
                    textStyle = textStyle.copy(color = Color.White),
                    cursorBrush = SolidColor(Color.White),
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(
                        capitalization = KeyboardCapitalization.None,
                        autoCorrectEnabled = false,
                        imeAction = ImeAction.Search,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .then(
                            if (focusRequester != null) Modifier.focusRequester(focusRequester)
                            else Modifier,
                        ),
                )
            }

            if (searchText.isNotEmpty()) {
                Box(modifier = Modifier.scaleClickable { onSearchTextChange("") }) {
                    SFSymbol(
                        name = "xmark.circle.fill",
                        tint = Color.White.copy(alpha = 0.5f),
                        fontSize = 14.sp,
                    )
                }
            }
        }

        Box(
            modifier = Modifier
                .size(40.dp)
                .liquidGlassCircle(
                    fallbackColor = Color.White.copy(alpha = 0.03f),
                    shadowColor = Color.Black.copy(alpha = 0.1f),
                    shadowRadius = 5.5.dp,
                )
                .scaleClickable { onScanTap?.invoke() },
            contentAlignment = Alignment.Center,
        ) {
            IconShape(
                path = IconShapes::scanIconShapePath,
                tint = AppTheme.secondaryText,
                modifier = Modifier.size(24.dp),
            )
        }
    }
}

/**
 * 48dp purple→cyan gradient icon circle used by the "other ways" payment
 * method cards (Figma 7406-7619) and the Contacts nav-bar QR button chrome.
 */
@Composable
fun GradientMethodIconCircle(
    size: androidx.compose.ui.unit.Dp = 48.dp,
    modifier: Modifier = Modifier,
    icon: @Composable () -> Unit,
) {
    Box(
        modifier = modifier
            .size(size)
            .shadow(
                8.6.dp,
                CircleShape,
                ambientColor = Color.Black.copy(alpha = 0.1f),
                spotColor = Color.Black.copy(alpha = 0.1f),
            )
            .clip(CircleShape)
            .background(AppTheme.purpleCyanGradient),
        contentAlignment = Alignment.Center,
    ) {
        icon()
    }
}

/**
 * Placeholder for the iOS "icon-wallet-line" asset, which exists only as an
 * SVG in ios/Assets.xcassets (no PNG to copy into res/drawable-xxhdpi).
 * Draws a minimal stroked wallet outline (rounded body + flap notch).
 *
 * TODO(asset: icon-wallet-line) — trace the SVG into IconShapes for an exact
 * match.
 */
@Composable
fun WalletLineIconPlaceholder(
    tint: Color = Color.White,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        val stroke = Stroke(width = w * 0.08f)
        // Body: rounded rect inset slightly, vertically centered.
        drawRoundRect(
            color = tint,
            topLeft = Offset(w * 0.08f, h * 0.2f),
            size = Size(w * 0.84f, h * 0.6f),
            cornerRadius = CornerRadius(w * 0.1f, w * 0.1f),
            style = stroke,
        )
        // Card slot: short horizontal notch on the right edge.
        drawRoundRect(
            color = tint,
            topLeft = Offset(w * 0.62f, h * 0.42f),
            size = Size(w * 0.3f, h * 0.16f),
            cornerRadius = CornerRadius(h * 0.08f, h * 0.08f),
            style = stroke,
        )
    }
}

/**
 * Placeholder for the iOS "icon-qr-code-line" asset (SVG-only in
 * ios/Assets.xcassets). Draws a simple 2×2 QR-corner grid outline.
 *
 * TODO(asset: icon-qr-code-line) — trace the SVG into IconShapes for an
 * exact match.
 */
@Composable
fun QrCodeLineIconPlaceholder(
    tint: Color = Color.White,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        val stroke = Stroke(width = w * 0.09f)
        val cell = Size(w * 0.32f, h * 0.32f)
        val r = CornerRadius(w * 0.06f, w * 0.06f)
        // Three hollow finder squares + one solid module (bottom-right).
        drawRoundRect(tint, topLeft = Offset(w * 0.08f, h * 0.08f), size = cell, cornerRadius = r, style = stroke)
        drawRoundRect(tint, topLeft = Offset(w * 0.60f, h * 0.08f), size = cell, cornerRadius = r, style = stroke)
        drawRoundRect(tint, topLeft = Offset(w * 0.08f, h * 0.60f), size = cell, cornerRadius = r, style = stroke)
        drawRoundRect(
            tint,
            topLeft = Offset(w * 0.60f, h * 0.60f),
            size = Size(w * 0.32f, h * 0.32f),
            cornerRadius = r,
        )
    }
}
