package xyz.obsidion.nativeui.screens.activity

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.GradientInitialAvatar
import xyz.obsidion.nativeui.components.HomeTransactionAvatar
import xyz.obsidion.nativeui.components.HomeTransactionKind
import xyz.obsidion.nativeui.components.NativeUIBundle
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.TimestampDisplay
import xyz.obsidion.nativeui.components.TransactionKindChip
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable
import java.util.Date

/**
 * Kotlin port of ios/Screens/Activity/ActivityRecoveryCard.swift — the pink
 * "something went wrong" card with a Recover-funds CTA rendered at the top of
 * the Activity list.
 */
data class ActivityRecoveryItem(
    val counterparty: String,
    val timestamp: Date,
    val amount: String,
    val avatar: HomeTransactionAvatar = HomeTransactionAvatar.BrandGradientIcon("arrow.up"),
    val kind: HomeTransactionKind = HomeTransactionKind.OutgoingLink,
    val message: String = "Something went wrong with this transaction. Recover funds",
    val ctaTitle: String = "Recover funds",
    val onRecover: () -> Unit = {},
)

@Composable
fun ActivityRecoveryCard(
    counterparty: String,
    timestamp: Date,
    amount: String,
    avatar: HomeTransactionAvatar = HomeTransactionAvatar.BrandGradientIcon("arrow.up"),
    kind: HomeTransactionKind = HomeTransactionKind.OutgoingLink,
    message: String = "Something went wrong with this transaction. Recover funds",
    ctaTitle: String = "Recover funds",
    onRecover: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val errorPink = AppTheme.accentPink
    val shape = RoundedCornerShape(8.dp)

    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(errorPink.copy(alpha = 0.1f))
            .border(1.dp, errorPink.copy(alpha = 0.1f), shape)
            .padding(10.dp),
    ) {
        TransactionRow(counterparty, timestamp, amount, avatar, kind)
        MessageRow(message, errorPink)
        RecoverButton(ctaTitle, onRecover)
    }
}

@Composable
private fun TransactionRow(
    counterparty: String,
    timestamp: Date,
    amount: String,
    avatar: HomeTransactionAvatar,
    kind: HomeTransactionKind,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(modifier = Modifier.size(44.dp)) {
            RecoveryAvatarView(avatar)
        }

        Column(
            verticalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.weight(1f),
        ) {
            BasicText(
                text = counterparty,
                style = AppTypography.appCardTitleMedium.copy(color = AppTheme.primaryText),
            )
            BasicText(
                text = TimestampDisplay.rowLabel(timestamp),
                style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
            )
        }

        Spacer(modifier = Modifier.width(12.dp))

        Column(
            horizontalAlignment = Alignment.End,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            BasicText(
                text = amount,
                style = AppTypography.appCardTitleMedium.copy(color = AppTheme.primaryText),
            )
            TransactionKindChip(kind = kind)
        }
    }
}

@Composable
private fun MessageRow(message: String, errorPink: Color) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Top,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(modifier = Modifier.size(16.dp).padding(top = 1.dp)) {
            SFSymbol(
                name = "exclamationmark.triangle.fill",
                tint = errorPink,
                fontSize = 14.sp,
            )
        }
        BasicText(
            text = message,
            style = AppTypography.appBodyMedium.copy(color = errorPink),
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun RecoverButton(ctaTitle: String, onRecover: () -> Unit) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .fillMaxWidth()
            .clip(CircleShape)
            .background(AppTheme.purpleCyanGradient)
            .scaleClickable(onClick = onRecover)
            .padding(vertical = 8.dp)
            .testTag("activity-recovery-cta"),
    ) {
        BasicText(
            text = ctaTitle,
            style = AppTypography.appBodySemibold.copy(color = Color.White),
        )
    }
}

/**
 * Screen-local mirror of `ActivityListRow.avatarView` (private in the shared
 * component, so re-implemented here per the port rules) — one gradient-initial
 * avatar treatment shared with the row list and detail heroes.
 */
@Composable
private fun RecoveryAvatarView(avatar: HomeTransactionAvatar) {
    val brandGradient = AppTheme.purpleCyanGradient
    when (avatar) {
        HomeTransactionAvatar.BrandGradient -> Box(
            modifier = Modifier.fillMaxSize().clip(CircleShape).background(brandGradient),
        )

        is HomeTransactionAvatar.BrandGradientIcon -> Box(
            modifier = Modifier.fillMaxSize().clip(CircleShape).background(brandGradient),
            contentAlignment = Alignment.Center,
        ) {
            SFSymbol(name = avatar.systemName, tint = Color.White, fontSize = 18.sp)
        }

        is HomeTransactionAvatar.Image -> {
            val context = LocalContext.current
            val id = NativeUIBundle.drawableIdForAssetName(context, avatar.assetName)
            if (id != 0) {
                Image(
                    painter = painterResource(id),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize().clip(CircleShape),
                )
            } else {
                Box(modifier = Modifier.fillMaxSize().clip(CircleShape).background(brandGradient))
            }
        }

        is HomeTransactionAvatar.Contact ->
            GradientInitialAvatar(name = avatar.name, colors = avatar.colors, size = 44.dp)

        HomeTransactionAvatar.LinkGlyph -> Box(
            modifier = Modifier.fillMaxSize().clip(CircleShape).background(brandGradient),
            contentAlignment = Alignment.Center,
        ) {
            IconShape(
                path = IconShapes::chainLinkIconShapePath,
                tint = Color.White,
                modifier = Modifier.size(20.dp),
            )
        }

        HomeTransactionAvatar.WalletGlyph -> Box(
            modifier = Modifier.fillMaxSize().clip(CircleShape).background(brandGradient),
            contentAlignment = Alignment.Center,
        ) {
            // "icon-wallet-line" is SVG-only on iOS — placeholder glyph until a
            // vector asset lands. TODO(asset: icon-wallet-line)
            SFSymbol(name = "wallet", tint = Color.White, fontSize = 18.sp)
        }
    }
}
