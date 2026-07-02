package xyz.obsidion.nativeui.screens.notifications

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.DateGrouping
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.TimestampDisplay
import xyz.obsidion.nativeui.components.TopNavBar
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Notifications/NotificationsView.swift — the
 * date-grouped notifications list under a pinned "Notifications" nav bar.
 */
@Composable
fun NotificationsView(
    notifications: List<AppNotification>,
    onBack: () -> Unit = {},
    onSettings: () -> Unit = {},
    onMarkAsRead: () -> Unit = {},
    onNotificationTap: (String) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val unreadCount = notifications.count { it.isUnread }
    val sections = DateGrouping.group(
        notifications.sortedByDescending { it.timestamp },
        by = { it.timestamp },
    )

    Box(modifier = modifier.fillMaxSize()) {
        AuroraBackground()

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 24.dp, end = 24.dp, top = 80.dp, bottom = 140.dp),
        ) {
            item(key = "unread-header") {
                UnreadHeader(
                    unreadCount = unreadCount,
                    onMarkAsRead = onMarkAsRead,
                )
            }

            sections.forEach { section ->
                item(key = "section-${section.id}") {
                    BasicText(
                        text = section.dateLabel,
                        style = AppTypography.appCaptionMedium.copy(color = AppTheme.secondaryText),
                        modifier = Modifier.padding(top = 24.dp, bottom = 8.dp),
                    )
                }

                items(section.items, key = { it.id }) { notification ->
                    Box(
                        modifier = Modifier
                            .padding(bottom = 8.dp)
                            .scaleClickable(onClick = { onNotificationTap(notification.id) }),
                    ) {
                        NotificationRow(notification)
                    }
                }
            }
        }

        NotificationsTopBar(onBack = onBack, modifier = Modifier.align(Alignment.TopCenter))
    }
}

@Composable
private fun UnreadHeader(unreadCount: Int, onMarkAsRead: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BasicText(
                text = "Unread",
                style = AppTypography.appTitleMedium.copy(color = Color.White),
            )

            if (unreadCount > 0) {
                Box(
                    modifier = Modifier
                        .defaultMinSize(minWidth = 20.dp, minHeight = 20.dp)
                        .clip(CircleShape)
                        .background(AppTheme.purpleCyanGradient)
                        .padding(horizontal = 4.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText(
                        text = "$unreadCount",
                        style = AppTypography.appCaptionMedium.copy(
                            color = Color.White,
                            textAlign = TextAlign.Center,
                        ),
                    )
                }
            }
        }

        Spacer(modifier = Modifier.weight(1f))

        Box(modifier = Modifier.scaleClickable(onClick = onMarkAsRead)) {
            BasicText(
                text = "Mark as read",
                style = AppTypography.appBodyMedium.copy(color = Color.White),
            )
        }
    }
}

@Composable
private fun NotificationsTopBar(onBack: () -> Unit, modifier: Modifier = Modifier) {
    Box(modifier = modifier.fillMaxWidth()) {
        AuroraTopBarBackdrop(
            maskFadeStart = 0.7f,
            modifier = Modifier.matchParentSize(),
        )

        TopNavBar(
            title = "Notifications",
            leading = {
                GlassCircleButton(onClick = onBack) {
                    IconShape(
                        path = IconShapes::backArrowShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(18.dp),
                    )
                }
            },
            trailing = {
                // Settings button intentionally hidden — no notifications
                // settings screen is wired up yet (mirrors iOS).
            },
        )
    }
}

@Composable
private fun NotificationRow(notification: AppNotification) {
    val shape = RoundedCornerShape(12.dp)
    val backgroundModifier = if (notification.isUnread) {
        Modifier
            .clip(shape)
            .background(
                Brush.horizontalGradient(
                    colors = listOf(
                        AppTheme.purpleAccent.copy(alpha = 0.25f),
                        AppTheme.cyanAccent.copy(alpha = 0.25f),
                    ),
                ),
            )
            .border(1.dp, AppTheme.purpleAccent, shape)
    } else {
        Modifier
            .clip(shape)
            .background(Color.White.copy(alpha = 0.05f))
            .border(1.dp, Color.White.copy(alpha = 0.1f), shape)
    }

    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .then(backgroundModifier)
            .padding(12.dp),
    ) {
        Box {
            IconBubble(systemIcon = notification.systemIcon)
            if (notification.isUnread) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 1.dp, y = (-1).dp)
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(AppTheme.accentPink),
                )
            }
        }

        Column(
            verticalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.weight(1f),
        ) {
            BasicText(
                text = notification.title,
                style = AppTypography.appCardTitleMedium.copy(color = AppTheme.primaryText),
            )
            BasicText(
                text = notification.description,
                style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
            )
        }

        Spacer(modifier = Modifier.width(12.dp))

        BasicText(
            text = TimestampDisplay.relativeShort(notification.timestamp),
            style = AppTypography.appCaptionMedium.copy(color = AppTheme.primaryText),
        )
    }
}

@Composable
private fun IconBubble(systemIcon: String) {
    Box(
        modifier = Modifier
            .size(40.dp)
            .shadow(
                4.dp,
                CircleShape,
                ambientColor = Color.Black.copy(alpha = 0.1f),
                spotColor = Color.Black.copy(alpha = 0.1f),
            )
            .clip(CircleShape)
            .background(Color.White.copy(alpha = 0.03f)),
        contentAlignment = Alignment.Center,
    ) {
        SFSymbol(name = systemIcon, tint = Color.White, fontSize = 16.sp)
    }
}
