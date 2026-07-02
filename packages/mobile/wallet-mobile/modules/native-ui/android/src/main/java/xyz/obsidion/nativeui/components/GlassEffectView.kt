package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of ios/Components/Effects/GlassEffectView.swift.
 *
 * The iOS file has two layers: a `UIVisualEffectView` blur wrapper
 * (`GlassEffectView`, iOS 15 fallback) and the iOS-26 "Liquid Glass" view
 * modifiers. Neither real blur nor Liquid Glass is available here, so — per
 * the GlassCircleButton exemplar — every variant is approximated with the
 * modifiers' own pre-iOS-26 fallback branch: a translucent fill, a hairline
 * border, and an optional soft shadow. The `GlassEffectView` blur wrapper
 * itself is N/A on Android; callers use these fill-based modifiers instead.
 */

/** Capsule-shaped glass; mirrors `LiquidGlassCapsuleModifier` (fallback branch). */
fun Modifier.liquidGlassCapsule(
    fallbackColor: Color,
    tintColor: Color? = null,
    tintOpacity: Float = 0f,
    shadowColor: Color? = null,
    shadowRadius: Dp? = null,
): Modifier {
    val shape = CircleShape // Compose's CircleShape is a capsule on non-square content
    var m = this
    if (shadowColor != null && shadowRadius != null) {
        m = m.shadow(shadowRadius, shape, ambientColor = shadowColor, spotColor = shadowColor)
    }
    m = m.clip(shape).background(fallbackColor)
    if (tintColor != null && tintOpacity > 0f) {
        m = m.background(tintColor.copy(alpha = tintOpacity))
    }
    return m.border(1.dp, AppTheme.divider, shape)
}

/** Circle-shaped glass; mirrors `LiquidGlassCircleModifier` (fallback branch). */
fun Modifier.liquidGlassCircle(
    fallbackColor: Color,
    isProminent: Boolean = false,
    shadowColor: Color? = null,
    shadowRadius: Dp? = null,
): Modifier {
    val shape = CircleShape
    var m = this
    if (shadowColor != null && shadowRadius != null) {
        m = m.shadow(shadowRadius, shape, ambientColor = shadowColor, spotColor = shadowColor)
    }
    m = m.clip(shape).background(fallbackColor)
    if (isProminent) {
        m = m.background(AppTheme.divider)
    }
    return m.border(1.dp, Color.White.copy(alpha = if (isProminent) 0.15f else 0.08f), shape)
}

/** Rounded-rect glass; mirrors `LiquidGlassRoundedRectModifier` (fallback branch). */
fun Modifier.liquidGlassRoundedRect(
    cornerRadius: Dp,
    fallbackColor: Color,
): Modifier {
    val shape: Shape = RoundedCornerShape(cornerRadius)
    return this.clip(shape).background(fallbackColor)
}

/** Conditional capsule glass (active tab pill); mirrors `ConditionalLiquidGlassCapsuleModifier`. */
fun Modifier.conditionalLiquidGlassCapsule(
    isActive: Boolean,
    fallbackColor: Color,
): Modifier = if (isActive) this.clip(CircleShape).background(fallbackColor) else this
