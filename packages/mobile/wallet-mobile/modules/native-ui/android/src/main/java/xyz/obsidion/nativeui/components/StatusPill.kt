package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Components/Shared/StatusPill.swift.
 *
 * Flat status tag — a small `[icon] [label]` pill with a translucent white
 * background and a 4dp rounded-rectangle clip. Used for transaction status
 * badges (Successful / Awaiting claim / You owe) and similar verification /
 * state indicators.
 *
 * Distinct from `LiquidGlassPill`, which is a capsule with the glass effect —
 * that primitive is for tiny accent badges. `StatusPill` is for prominent
 * state indication where the flat look reads better and labels are larger
 * (14sp vs 10sp).
 *
 * Pass `icon = null` for label-only pills (e.g. an "Unverified" state).
 */
@Composable
fun StatusPill(
    label: String,
    icon: String? = null,
    labelColor: Color = Color.White,
    iconColor: Color = Color.White,
    modifier: Modifier = Modifier,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .clip(RoundedCornerShape(4.dp))
            .background(Color.White.copy(alpha = 0.1f))
            .padding(horizontal = 8.dp, vertical = 4.dp),
    ) {
        if (icon != null) {
            SFSymbol(name = icon, tint = iconColor, fontSize = 12.sp)
        }
        BasicText(
            text = label,
            style = AppTypography.appBodyMedium.copy(color = labelColor),
        )
    }
}
