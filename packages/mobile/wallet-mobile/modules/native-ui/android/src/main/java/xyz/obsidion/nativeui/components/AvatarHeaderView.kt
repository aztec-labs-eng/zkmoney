package xyz.obsidion.nativeui.components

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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Components/Avatars/AvatarHeaderView.swift.
 *
 * Shared header showing the user's profile avatar with optional name/tag
 * content and an optional edit-avatar button overlay.
 *
 * Used by:
 *   - Profile tab — `showNameAndTag = true`, `showEditButton = false`
 *   - Account & Privacy — `showEditButton = true`, name/tag toggle by caller
 *
 * @param tag `null` or empty string indicates the user has not claimed a tag yet.
 * @param onTagAction called when the QR button is tapped (claimed state) or
 *   the "Claim @tag" CTA is tapped (unclaimed state).
 */
@Composable
fun AvatarHeaderView(
    tag: String?,
    showNameAndTag: Boolean,
    showEditButton: Boolean,
    onTagAction: (() -> Unit)? = null,
    onEditAvatarTap: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier.fillMaxWidth(),
    ) {
        AvatarStack(showEditButton, onEditAvatarTap)

        if (showNameAndTag) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (!tag.isNullOrEmpty()) {
                    ClaimedNameStack(tag, onTagAction)
                } else {
                    ClaimTagButton(onTagAction)
                }
            }
        }

        Spacer(modifier = Modifier.weight(1f))
    }
}

@Composable
private fun AvatarStack(
    showEditButton: Boolean,
    onEditAvatarTap: (() -> Unit)?,
) {
    Box {
        Box(
            modifier = Modifier
                .size(100.dp)
                .clip(CircleShape)
                .background(
                    Brush.linearGradient(
                        colors = listOf(Color(0xFF7B3FFF), AppTheme.cyanAccent),
                    ),
                )
                .border(2.dp, Color.White, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            SFSymbol(
                name = "person.fill",
                tint = Color.White.copy(alpha = 0.9f),
                fontSize = 42.sp,
            )
        }

        if (showEditButton) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .offset(x = 4.dp, y = 4.dp)
                    .size(32.dp)
                    .shadow(
                        8.dp,
                        CircleShape,
                        ambientColor = Color.Black.copy(alpha = 0.05f),
                        spotColor = Color.Black.copy(alpha = 0.05f),
                    )
                    .clip(CircleShape)
                    .background(Color.White)
                    .scaleClickable { onEditAvatarTap?.invoke() },
                contentAlignment = Alignment.Center,
            ) {
                SFSymbol(name = "photo", tint = AppTheme.background, fontSize = 14.sp)
            }
        }
    }
}

@Composable
private fun ClaimedNameStack(tag: String, onTagAction: (() -> Unit)?) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(
            text = "Private Money",
            style = TextStyle(
                fontFamily = AppFonts.inter,
                fontSize = 26.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color.White,
            ),
        )
        SFSymbol(name = "checkmark.seal.fill", tint = AppTheme.accentGold, fontSize = 20.sp)
    }

    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(
            text = "@$tag",
            style = AppTypography.appCardTitleMedium.copy(color = Color.White),
            modifier = Modifier
                .clip(RoundedCornerShape(4.dp))
                .background(Color.White.copy(alpha = 0.1f))
                .padding(horizontal = 8.dp, vertical = 4.dp),
        )

        if (onTagAction != null) {
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(5.dp))
                    .background(Color.White.copy(alpha = 0.1f))
                    .scaleClickable(onClick = onTagAction)
                    .padding(6.dp),
            ) {
                SFSymbol(name = "qrcode", tint = Color.White, fontSize = 16.sp)
            }
        }
    }
}

@Composable
private fun ClaimTagButton(onTagAction: (() -> Unit)?) {
    BasicText(
        text = "Claim your @tag",
        style = AppTypography.appCardTitle.copy(color = Color.White),
        modifier = Modifier
            .clip(CircleShape)
            .background(AppTheme.purpleCyanGradient)
            .scaleClickable(enabled = onTagAction != null) { onTagAction?.invoke() }
            .padding(horizontal = 16.dp, vertical = 8.dp),
    )
}
