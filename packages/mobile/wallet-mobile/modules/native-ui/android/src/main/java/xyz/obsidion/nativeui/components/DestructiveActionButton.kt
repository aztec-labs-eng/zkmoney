package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Components/Buttons/DestructiveActionButton.swift.
 *
 * Full-width destructive action button (pink text + trailing icon on a
 * translucent pink background). Used for "Delete transaction", "Cancel &
 * reclaim funds", "Cancel request", and similar irreversible actions at the
 * bottom of detail sheets.
 *
 * [identifier] maps the iOS accessibilityIdentifier to a Compose testTag.
 */
@Composable
fun DestructiveActionButton(
    title: String,
    icon: String = "trash.fill",
    identifier: String? = null,
    modifier: Modifier = Modifier,
    action: () -> Unit,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(AppTheme.pinkSurface)
            .scaleClickable(onClick = action)
            .padding(16.dp)
            .then(if (identifier != null) Modifier.testTag(identifier) else Modifier),
    ) {
        BasicText(
            text = title,
            style = AppTypography.appCardTitle.copy(color = AppTheme.accentPink),
        )
        Spacer(modifier = Modifier.weight(1f))
        SFSymbol(name = icon, tint = AppTheme.accentPink, fontSize = 14.sp)
    }
}
