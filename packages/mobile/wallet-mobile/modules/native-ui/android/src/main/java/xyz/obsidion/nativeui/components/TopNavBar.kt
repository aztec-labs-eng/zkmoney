package xyz.obsidion.nativeui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Components/NavBars/TopNavBar.swift.
 *
 * Centered-title top nav used across Activity, Notifications, and other tab
 * screens. Leading and trailing slots take any composable — typically a
 * `GlassCircleButton` or `GradientInitialAvatar`. The center is also a slot,
 * so callers can use the String overload for a plain title or pass a custom
 * composable (e.g. [TopNavBarStackedTitle] for a name + handle stack).
 */
@Composable
fun TopNavBar(
    modifier: Modifier = Modifier,
    title: @Composable () -> Unit,
    leading: @Composable () -> Unit = {},
    trailing: @Composable () -> Unit = {},
) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 13.dp),
        contentAlignment = Alignment.Center,
    ) {
        title()

        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            leading()
            Spacer(modifier = Modifier.weight(1f))
            trailing()
        }
    }
}

/** String-title convenience overload. */
@Composable
fun TopNavBar(
    title: String,
    modifier: Modifier = Modifier,
    leading: @Composable () -> Unit = {},
    trailing: @Composable () -> Unit = {},
) {
    TopNavBar(
        modifier = modifier,
        title = { TopNavBarTitle(text = title) },
        leading = leading,
        trailing = trailing,
    )
}

/** Default text title rendered by the String-title [TopNavBar] overload. */
@Composable
fun TopNavBarTitle(text: String, modifier: Modifier = Modifier) {
    BasicText(
        text = text,
        style = AppTypography.appSectionHead.copy(
            letterSpacing = 0.3.sp,
            color = Color.White,
        ),
        modifier = modifier,
    )
}

/**
 * Two-line center title — bold name on top, faint @handle below. Used by
 * the contact-detail screen.
 */
@Composable
fun TopNavBarStackedTitle(
    name: String,
    handle: String,
    modifier: Modifier = Modifier,
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier.widthIn(max = 220.dp),
    ) {
        BasicText(
            text = name,
            style = AppTypography.appSectionHead.copy(
                letterSpacing = 0.3.sp,
                color = Color.White,
            ),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        BasicText(
            text = handle,
            style = AppTypography.appCaptionMedium.copy(color = AppTheme.secondaryText),
            maxLines = 1,
            // SwiftUI truncates in the middle here; Compose only supports tail ellipsis.
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** Common icon button helper — a glass circle hosting an SF-symbol placeholder. */
@Composable
fun TopNavIconButton(
    systemName: String,
    accessibilityLabel: String,
    modifier: Modifier = Modifier,
    action: () -> Unit,
) {
    GlassCircleButton(onClick = action, modifier = modifier) {
        SFSymbol(name = systemName, tint = Color.White, fontSize = 16.sp)
    }
}
