package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Components/Shared/AmountChip.swift.
 *
 * Quick-fill amount chip ("$10", "$25", …). Pill-shaped liquid glass
 * (Figma 3717:19269), with the faint white fill as the fallback. Designed to
 * sit in a horizontal row above the keyboard on amount-entry surfaces. Pass
 * `glass = false` for a flat solid pill on surfaces that don't use the aurora
 * (frames 7458-2881/2991).
 */
@Composable
fun AmountChip(
    value: Int,
    glass: Boolean = true,
    modifier: Modifier = Modifier,
    action: () -> Unit,
) {
    // Sen SemiBold 14 per Figma 3717:19269 (matches the Activity filter pills).
    val labelStyle = TextStyle(
        fontFamily = AppFonts.sen,
        fontSize = 14.sp,
        fontWeight = FontWeight.SemiBold,
        color = AppTheme.secondaryText,
        textAlign = TextAlign.Center,
    )

    val chrome = if (glass) {
        Modifier.liquidGlassCapsule(fallbackColor = Color.White.copy(alpha = 0.05f))
    } else {
        // Flat pill: a faint solid fill, no glass — reads cleanly against
        // the solid action-tray panel on the request amount screen.
        Modifier.clip(CircleShape).background(Color.White.copy(alpha = 0.06f))
    }

    Box(
        modifier = modifier
            .then(chrome)
            .scaleClickable(onClick = action)
            .padding(vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            text = "$$value",
            style = labelStyle,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** Convenience row of [AmountChip]s with even spacing. */
@Composable
fun AmountChipRow(
    values: List<Int>,
    glass: Boolean = true,
    modifier: Modifier = Modifier,
    onSelect: (Int) -> Unit,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier.fillMaxWidth(),
    ) {
        values.forEach { value ->
            AmountChip(
                value = value,
                glass = glass,
                modifier = Modifier.weight(1f),
                action = { onSelect(value) },
            )
        }
    }
}
