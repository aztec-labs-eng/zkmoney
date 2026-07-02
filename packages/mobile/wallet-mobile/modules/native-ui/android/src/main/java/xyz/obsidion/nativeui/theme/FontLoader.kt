package xyz.obsidion.nativeui.theme

import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/**
 * Kotlin port of the `Font.sen` / `Font.inter` / `Font.scaledSen` /
 * `Font.scaledInter` helpers in ios/Theme/FontLoader.swift. There is no font
 * registration step on Android (the res/font files load lazily), so only the
 * TextStyle factories carry over. Sizes are in sp, so the "scaled" variants
 * respect the user's font-size preference exactly like iOS Dynamic Type; the
 * fixed-size variants use the same sp unit (Compose has no non-scaling text
 * unit that also honours accessibility, and the design treats these as
 * equivalent).
 */
object AppFontStyles {
    /** Sen variable font at [size] sp. */
    fun sen(size: Float, weight: FontWeight = FontWeight.Normal) =
        TextStyle(fontFamily = AppFonts.sen, fontSize = size.sp, fontWeight = weight)

    /** Inter variable font at [size] sp. */
    fun inter(size: Float, weight: FontWeight = FontWeight.Normal) =
        TextStyle(fontFamily = AppFonts.inter, fontSize = size.sp, fontWeight = weight)

    /** Mirror of `Font.scaledSen` (sp already scales with user preference). */
    fun scaledSen(size: Float, weight: FontWeight = FontWeight.Normal) = sen(size, weight)

    /** Mirror of `Font.scaledInter`. */
    fun scaledInter(size: Float, weight: FontWeight = FontWeight.Normal) = inter(size, weight)
}
