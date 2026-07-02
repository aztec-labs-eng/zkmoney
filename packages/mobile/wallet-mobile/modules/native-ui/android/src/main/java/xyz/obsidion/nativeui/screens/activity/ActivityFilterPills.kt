package xyz.obsidion.nativeui.screens.activity

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Activity/ActivityFilterPills.swift.
 */
enum class ActivityFilter(val rawValue: String) {
    Received("received"),
    Sent("sent"),
    Pending("pending"),
    ;

    val displayLabel: String
        get() = rawValue.replaceFirstChar { it.uppercase() }

    companion object {
        fun fromRaw(raw: String): ActivityFilter? = entries.firstOrNull { it.rawValue == raw }
    }
}

@Composable
fun ActivityFilterPills(
    activeFilter: ActivityFilter?,
    onActiveFilterChange: (ActivityFilter?) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 24.dp),
    ) {
        ActivityFilter.entries.forEach { filter ->
            FilterPill(
                filter = filter,
                isActive = activeFilter == filter,
                onTap = { onActiveFilterChange(if (activeFilter == filter) null else filter) },
            )
        }
    }
}

@Composable
private fun FilterPill(
    filter: ActivityFilter,
    isActive: Boolean,
    onTap: () -> Unit,
) {
    // iOS layers the brand-gradient capsule under the LiquidGlassCapsule glass;
    // the Android fallback is the gradient (or the 3% white glass fill) plus the
    // shared hairline border + soft shadow.
    var base = Modifier
        .shadow(
            11.dp,
            CircleShape,
            ambientColor = Color.Black.copy(alpha = 0.1f),
            spotColor = Color.Black.copy(alpha = 0.1f),
        )
        .clip(CircleShape)
    base = if (isActive) {
        base.background(AppTheme.purpleCyanGradient)
    } else {
        base.background(Color.White.copy(alpha = 0.03f))
    }

    BasicText(
        text = filter.displayLabel,
        style = TextStyle(
            fontFamily = AppFonts.sen,
            fontSize = 14.sp,
            fontWeight = FontWeight.Medium,
            color = if (isActive) Color.White else AppTheme.secondaryText,
        ),
        modifier = base
            .border(1.dp, AppTheme.divider, CircleShape)
            .scaleClickable(onClick = onTap)
            .padding(horizontal = 24.dp, vertical = 8.dp)
            .testTag("activity-filter-${filter.rawValue}"),
    )
}
