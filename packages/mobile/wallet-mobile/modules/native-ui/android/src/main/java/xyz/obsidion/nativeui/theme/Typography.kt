package xyz.obsidion.nativeui.theme

import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.R

/**
 * Semantic typography vocabulary mirroring ios/Theme/Typography.swift.
 * Same token names, same font/size/weight values. Text scales with the
 * user's font-size preference because sizes are in sp.
 */
object AppFonts {
    @OptIn(ExperimentalTextApi::class)
    private fun variable(res: Int, weight: FontWeight) =
        Font(res, weight = weight, variationSettings = FontVariation.Settings(FontVariation.weight(weight.weight)))

    val sen = FontFamily(
        variable(R.font.sen_variable, FontWeight.Normal),
        variable(R.font.sen_variable, FontWeight.Medium),
        variable(R.font.sen_variable, FontWeight.SemiBold),
        variable(R.font.sen_variable, FontWeight.Bold),
    )

    val inter = FontFamily(
        variable(R.font.inter_variable, FontWeight.Normal),
        variable(R.font.inter_variable, FontWeight.Medium),
        variable(R.font.inter_variable, FontWeight.SemiBold),
        variable(R.font.inter_variable, FontWeight.Bold),
    )
}

object AppTypography {
    private fun sen(size: Int, weight: FontWeight) =
        TextStyle(fontFamily = AppFonts.sen, fontSize = size.sp, fontWeight = weight)

    private fun inter(size: Int, weight: FontWeight = FontWeight.Normal) =
        TextStyle(fontFamily = AppFonts.inter, fontSize = size.sp, fontWeight = weight)

    // MARK: Display / hero

    /** 50 Sen semibold — transaction amount on the activity detail sheet. */
    val appHero = sen(50, FontWeight.SemiBold)

    /** 32 Sen semibold — large emphatic numerals (e.g. balance hero). */
    val appDisplay = sen(32, FontWeight.SemiBold)

    // MARK: Title family

    /** 24 Sen semibold — top-level section titles. */
    val appTitleMedium = sen(24, FontWeight.SemiBold)

    /** 20 Sen semibold — secondary section titles. */
    val appTitleSmall = sen(20, FontWeight.SemiBold)

    /** 18 Sen semibold — section headers within a screen. */
    val appSectionHead = sen(18, FontWeight.SemiBold)

    /** 18 Sen medium — section headers when a softer weight reads better. */
    val appSectionHeadMedium = sen(18, FontWeight.Medium)

    /** 16 Sen semibold — card titles, primary CTAs, button labels. */
    val appCardTitle = sen(16, FontWeight.SemiBold)

    /** 16 Sen medium — card titles when a softer weight reads better. */
    val appCardTitleMedium = sen(16, FontWeight.Medium)

    // MARK: Body family

    /** 14 Inter regular — body text. */
    val appBody = inter(14)

    /** 14 Inter medium — body text and inline action labels. */
    val appBodyMedium = inter(14, FontWeight.Medium)

    /** 14 Inter semibold — emphasised body text and secondary CTAs. */
    val appBodySemibold = inter(14, FontWeight.SemiBold)

    /** 13 Inter regular — dense rows and inline labels. */
    val appBodySmall = inter(13)

    // MARK: Caption / micro

    /** 12 Inter regular — small auxiliary copy. */
    val appCaption = inter(12)

    /** 12 Inter medium — labels, captions, pill text. */
    val appCaptionMedium = inter(12, FontWeight.Medium)

    /** 11 Inter regular — smallest auxiliary copy. */
    val appMicro = inter(11)
}
