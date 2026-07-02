package xyz.obsidion.nativeui.theme

import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.TextStyle

/**
 * Kotlin port of ios/Theme/GradientText.swift. SwiftUI masks the gradient with
 * the glyphs; Compose renders the same result natively via TextStyle.brush.
 */

/** Text with a purple → cyan gradient (for card labels like "zk.money"). */
@Composable
fun GradientText(
    text: String,
    style: TextStyle = AppTypography.appCaption,
    modifier: Modifier = Modifier,
) {
    BasicText(
        text = text,
        style = style.copy(brush = AppTheme.purpleCyanGradient),
        modifier = modifier,
    )
}

/** Text with a white → gray gradient (for section titles, card titles). */
@Composable
fun TitleGradientText(
    text: String,
    style: TextStyle = AppTypography.appTitleSmall,
    modifier: Modifier = Modifier,
) {
    BasicText(
        text = text,
        style = style.copy(brush = AppTheme.titleTextGradient),
        modifier = modifier,
    )
}
