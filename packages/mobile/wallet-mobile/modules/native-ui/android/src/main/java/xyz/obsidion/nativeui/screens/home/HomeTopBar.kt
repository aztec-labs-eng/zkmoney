package xyz.obsidion.nativeui.screens.home

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.GradientInitialAvatar
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Home/HomeTopBar.swift.
 *
 * Avatar + split tag/handle on the leading side, history + notifications
 * glass buttons trailing, all over an [AuroraTopBarBackdrop] so scroll
 * content fades out under the bar.
 */
@Composable
fun HomeTopBar(
    userName: String,
    userHandle: String,
    hasUnviewedStory: Boolean = true,
    hasUnreadNotifications: Boolean = false,
    onAvatarTap: () -> Unit = {},
    onNotificationTap: () -> Unit,
    /** History / clock icon → Activity (frame 1 top bar). */
    onHistoryTap: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val nameGradient = Brush.horizontalGradient(
        colors = listOf(Color.White, Color(0xFFDEDEDE)),
    )

    // `userHandle` is the full tag, e.g. `@honktheg00se.zk.money`. Show the raw
    // tag (`@honktheg00se`) on the first line and the domain suffix
    // (`.zk.money`) underneath. Split at the first dot so the suffix isn't
    // hardcoded — it stays correct if the network domain ever differs.
    val dotIndex = userHandle.indexOf('.')
    val tagName = if (dotIndex >= 0) userHandle.substring(0, dotIndex) else userHandle
    val tagSuffix = if (dotIndex >= 0) userHandle.substring(dotIndex) else ""

    Box(modifier = modifier.fillMaxWidth()) {
        // Backdrop behind the bar content (iOS: `.background(alignment: .top)`).
        AuroraTopBarBackdrop(
            maskFadeStart = 0.7f,
            modifier = Modifier.matchParentSize(),
        )

        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(top = 20.dp, bottom = 16.dp),
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // Plain gradient avatar (frame 1). The Story ring was dropped —
                // the avatar now opens Profile, not the story.
                Box(modifier = Modifier.scaleClickable(onClick = onAvatarTap)) {
                    GradientInitialAvatar(
                        name = userName,
                        colors = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
                        size = 40.dp,
                    )
                }

                Column {
                    BasicText(
                        text = tagName,
                        style = AppTypography.appTitleSmall.copy(brush = nameGradient),
                    )
                    BasicText(
                        text = tagSuffix,
                        style = TextStyle(
                            fontFamily = AppFonts.sen,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Medium,
                            color = AppTheme.secondaryText,
                        ),
                    )
                }
            }

            Spacer(modifier = Modifier.weight(1f))

            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                GlassCircleButton(onClick = onHistoryTap) {
                    IconShape(
                        path = IconShapes::historyClockIconShapePath,
                        tint = Color.White,
                        evenOdd = true,
                        modifier = Modifier.size(24.dp),
                    )
                }

                Box {
                    GlassCircleButton(onClick = onNotificationTap) {
                        IconShape(
                            path = IconShapes::bellIconShapePath,
                            tint = Color.White,
                            modifier = Modifier.size(24.dp),
                        )
                    }
                    if (hasUnreadNotifications) {
                        Box(
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .offset(x = (-2).dp, y = 2.dp)
                                .size(8.dp)
                                .clip(CircleShape)
                                .background(AppTheme.accentPink)
                                .border(1.5.dp, AppTheme.surfaceDark, CircleShape),
                        )
                    }
                }
            }
        }
    }
}
