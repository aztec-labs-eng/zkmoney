package xyz.obsidion.nativeui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.models.AvatarPalette
import xyz.obsidion.nativeui.models.asAtHandle
import xyz.obsidion.nativeui.models.contactColorKey
import xyz.obsidion.nativeui.models.isUserWalletLabel
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Components/Rows/ContactRowView.swift.
 *
 * Reusable contact row used in the Receive/New-Payment recents, the Contacts
 * list, and the Add-Contact sheet. Revised Figma (7406-7619, 7446-*): a
 * per-contact colored gradient avatar with the contact's initial, the bold
 * `@handle`, a muted "zk.money" subtitle, and a trailing chevron.
 *
 * @param tag the contact's handle in any form — "@cyphergirl.zk.money",
 *   "@cyphergirl", or "cyphergirl" for L2; the truncated address for L1.
 * @param name saved display label. For an L1 wallet contact this is the
 *   user's wallet name and becomes the bold title; ignored for L2 rows.
 * @param isL1 whether this row is an L1 (ethereum-l1) wallet contact.
 * @param avatarColors optional explicit avatar gradient; defaults to the
 *   deterministic per-tag pair.
 */
@Composable
fun ContactRowView(
    tag: String,
    name: String? = null,
    isL1: Boolean = false,
    avatarColors: List<Color>? = null,
    modifier: Modifier = Modifier,
) {
    val atHandle = tag.asAtHandle
    // L1 wallets show the saved label as the title (address moves to the
    // subtitle); an unlabelled / unknown L1 wallet and all L2 rows keep the
    // @handle title.
    val hasL1Label = isL1 && name != null && isUserWalletLabel(name)
    val titleText = when {
        hasL1Label -> name!!
        // Unknown L1 wallet → the truncated address itself (not the mangled
        // `@0x…` form asAtHandle would produce). L2 → the @handle.
        isL1 -> tag
        else -> atHandle
    }
    val subtitleText = when {
        !isL1 -> "zk.money"
        hasL1Label -> tag
        else -> "Ethereum wallet"
    }
    val initialSource = when {
        hasL1Label -> name!!
        isL1 -> tag
        else -> atHandle.drop(1)
    }
    val colors = avatarColors ?: AvatarPalette.colors(forKey = tag.contactColorKey)

    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp),
    ) {
        GradientInitialAvatar(name = initialSource, colors = colors, size = 44.dp)

        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(
                text = titleText,
                style = TextStyle(
                    fontFamily = AppFonts.inter,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Medium,
                    brush = AppTheme.titleTextGradient,
                ),
            )

            BasicText(
                text = subtitleText,
                style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
            )
        }

        Spacer(modifier = Modifier.weight(1f))

        IconShape(
            path = IconShapes::chevronRightIconShapePath,
            tint = Color.White.copy(alpha = 0.5f),
            modifier = Modifier.size(width = 7.dp, height = 12.dp),
        )
    }
}
