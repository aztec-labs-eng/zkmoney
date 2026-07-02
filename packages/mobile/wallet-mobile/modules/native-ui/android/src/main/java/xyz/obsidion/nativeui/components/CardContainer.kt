package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of ios/Components/Effects/CardContainer.swift.
 *
 * Translucent rounded card surface used across the app for row groups,
 * transaction cards, and content panels over the dark background. Pairs
 * `AppTheme.cardSurface` (white @ 5%) with a rounded clip.
 *
 * Usage:
 * ```kotlin
 * Column(Modifier.cardContainer().padding(12.dp)) { ... }          // 12dp corner radius
 * Column(Modifier.cardContainer(cornerRadius = 16.dp).padding(16.dp)) { ... }
 * ```
 *
 * Variants that need a stroked border or a different fill should compose the
 * underlying primitives directly — this modifier intentionally stays the
 * minimal "fill + clip" shape so it captures only the shared base.
 */
fun Modifier.cardContainer(cornerRadius: Dp = 12.dp): Modifier {
    val shape = RoundedCornerShape(cornerRadius)
    return this.clip(shape).background(AppTheme.cardSurface)
}
