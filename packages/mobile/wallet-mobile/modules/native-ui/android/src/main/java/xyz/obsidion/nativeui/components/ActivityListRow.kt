package xyz.obsidion.nativeui.components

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
import androidx.compose.foundation.layout.height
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Components/Shared/ActivityListRow.swift.
 */
@Composable
fun ActivityListRow(
    transaction: HomeTransaction,
    modifier: Modifier = Modifier,
) {
    val shape = RoundedCornerShape(12.dp)
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(Color.White.copy(alpha = 0.05f))
            .border(1.dp, Color.White.copy(alpha = 0.1f), shape)
            .padding(12.dp),
    ) {
        TopRow(transaction)
        if (transaction.actions.isNotEmpty()) {
            ActionRow(transaction.actions)
        }
    }
}

@Composable
private fun TopRow(transaction: HomeTransaction) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(modifier = Modifier.size(44.dp)) {
            AvatarView(transaction.avatar)
        }

        Column(
            verticalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.weight(1f),
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(
                    text = transaction.counterparty,
                    style = AppTypography.appCardTitleMedium.copy(color = AppTheme.primaryText),
                )

                val badge = transaction.counterpartyBadge
                if (badge != null) {
                    BasicText(
                        text = badge,
                        style = AppTypography.appCaptionMedium.copy(color = AppTheme.accentGold),
                    )
                }
            }
            // The row's secondary line is always the timestamp; status is a
            // coloured badge under the amount on the trailing side.
            BasicText(
                text = TimestampDisplay.rowLabel(transaction.timestamp),
                style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
            )
        }

        Column(
            horizontalAlignment = Alignment.End,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            // Sign-driven: incoming (+) is green, outgoing (−) is white.
            val amountColor =
                if (transaction.amount.startsWith("+")) AppTheme.accentGreen else AppTheme.primaryText
            BasicText(
                text = transaction.amount,
                style = AppTypography.appCardTitleMedium.copy(color = amountColor),
            )

            val badge = statusBadge(transaction)
            if (badge != null) {
                StatusBadgeView(label = badge.first, style = badge.second)
            }
        }
    }
}

/**
 * Trailing status badge derived from the row's pending flag, terminal phase
 * label, and kind. Settled successful rows return `null` (no badge, matching
 * the Figma). Money-request rows ("Owes you" / "You owe") render in gold;
 * generic in-flight rows render "Pending" in orange; terminal non-success
 * states render in their status colour. Sent-paylink rows carry the claim
 * lifecycle ("Awaiting claim" / "Claimed" / "Refunded" / "Expired") in
 * `phaseLabel`.
 */
private fun statusBadge(transaction: HomeTransaction): Pair<String, StatusBadgeStyle>? {
    val label = transaction.phaseLabel
    if (label != null) {
        when (label) {
            "Failed" -> return "Failed" to StatusBadgeStyle.Failed
            "Cancelled" -> return "Cancelled" to StatusBadgeStyle.Cancelled
            "Replaced" -> return "Replaced" to StatusBadgeStyle.Replaced
            "Owes you", "You owe" -> return label to StatusBadgeStyle.Request
            "Pending", "Awaiting claim" -> return "Pending" to StatusBadgeStyle.Pending
            "Claimed", "Complete" -> return null // settled success — no badge
            "Refunded" -> return "Refunded" to StatusBadgeStyle.Cancelled
            "Expired" -> return "Expired" to StatusBadgeStyle.Failed
            else -> Unit // bridge phase sublines fall through to "Pending"
        }
    }
    if (transaction.kind == HomeTransactionKind.IncomingRequest) return "You owe" to StatusBadgeStyle.Request
    if (transaction.pending) return "Pending" to StatusBadgeStyle.Pending
    return null
}

@Composable
private fun AvatarView(avatar: HomeTransactionAvatar) {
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
            // Match the avatar used in the tx-details + contact-profile heroes
            // so a row and its sheet share one visual identity.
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
            // iOS renders the template image "icon-wallet-line"; that imageset
            // is SVG-only, so no drawable could be copied — fall back to the
            // placeholder glyph until a vector asset lands.
            SFSymbol(name = "wallet", tint = Color.White, fontSize = 18.sp) // TODO(asset: icon-wallet-line)
        }
    }
}

@Composable
private fun ActionRow(actions: List<TransactionRowAction>) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        actions.forEach { action ->
            val base = Modifier
                .weight(1f)
                .height(38.dp)
                .clip(CircleShape)

            val background = when (action.style) {
                TransactionRowAction.Style.Neutral -> base
                    .background(Color.White.copy(alpha = 0.1f))
                    .border(1.dp, Color.White.copy(alpha = 0.1f), CircleShape)
                TransactionRowAction.Style.Gradient -> base.background(AppTheme.purpleCyanGradient)
            }

            Box(
                modifier = background.scaleClickable(onClick = action.onTap),
                contentAlignment = Alignment.Center,
            ) {
                BasicText(
                    text = action.title,
                    style = AppTypography.appBodySemibold.copy(color = Color.White),
                )
            }
        }
    }
}

/**
 * Visual style for the trailing status badge. Pending (generic in-flight,
 * orange) and Request (a money request's owe state, gold) carry the Figma
 * clock glyph; the terminal styles are text-only.
 */
enum class StatusBadgeStyle { Pending, Request, Failed, Cancelled, Replaced }

/**
 * The small amber/status pill rendered under a row's amount. Subtle
 * `colour@3%` fill + coloured label, matching the Figma "verifier_wrapper".
 */
@Composable
private fun StatusBadgeView(label: String, style: StatusBadgeStyle) {
    val color = when (style) {
        StatusBadgeStyle.Pending -> Color(0xFFEE9B4E)
        StatusBadgeStyle.Request -> AppTheme.accentGold
        StatusBadgeStyle.Failed -> AppTheme.accentPink
        StatusBadgeStyle.Cancelled, StatusBadgeStyle.Replaced -> AppTheme.secondaryText
    }
    val showsClock = style == StatusBadgeStyle.Pending || style == StatusBadgeStyle.Request

    Row(
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .shadow(
                5.dp,
                CircleShape,
                ambientColor = Color.Black.copy(alpha = 0.1f),
                spotColor = Color.Black.copy(alpha = 0.1f),
            )
            .clip(CircleShape)
            .background(color.copy(alpha = 0.03f))
            .padding(horizontal = 8.dp, vertical = 2.dp),
    ) {
        BasicText(
            text = label,
            style = AppTypography.appMicro.copy(color = color),
        )
        if (showsClock) {
            IconShape(
                path = IconShapes::clockIconShapePath,
                tint = color,
                evenOdd = true,
                modifier = Modifier.size(12.dp),
            )
        }
    }
}
