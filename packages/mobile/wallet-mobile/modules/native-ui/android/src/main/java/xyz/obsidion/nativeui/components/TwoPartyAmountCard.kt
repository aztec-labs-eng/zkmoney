package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import java.text.NumberFormat
import java.util.Locale

/**
 * Kotlin port of ios/Components/Shared/TwoPartyAmountCard.swift.
 */

/** Stacked-card chip roles; labels and arrow directions match Figma. */
enum class TwoPartyAmountChipRole(val label: String, val iconSystemName: String) {
    YouSend("You send", "arrowshape.right.fill"),
    Receive("Receive", "arrowshape.left.fill"),
    Send("Send", "arrowshape.right.fill"),
    YouRequest("You request", "arrowshape.left.fill"),
}

/**
 * Person shown in a [TwoPartyAmountCard]: gradient avatar (with optional
 * white "story" ring), name, and @handle. Callers resolve which person to
 * render — the card itself is identity-agnostic.
 */
data class TwoPartyAmountPerson(
    val name: String,
    val handle: String,
    val avatarColors: List<Color>,
    val ringed: Boolean = false,
)

enum class TwoPartyCardCornerStyle {
    /** tight bottom — top of a stacked pair */
    RoundedTop,

    /** tight top — bottom of a stacked pair */
    RoundedBottom,

    /** standalone */
    AllRounded,
}

/**
 * Reusable amount-entry card used by the send/request flows. Renders a
 * glass role chip on top, an optional `Balance: $X` row, then the person +
 * amount slot. Corner style controls which corners stay tight when two cards
 * stack with a 4dp seam.
 */
@Composable
fun TwoPartyAmountCard(
    role: TwoPartyAmountChipRole,
    person: TwoPartyAmountPerson,
    balance: Double? = null,
    cornerStyle: TwoPartyCardCornerStyle = TwoPartyCardCornerStyle.AllRounded,
    modifier: Modifier = Modifier,
    amount: @Composable () -> Unit,
) {
    val shape = twoPartyCardShape(cornerStyle)

    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = modifier
            .fillMaxWidth()
            .shadow(
                22.4.dp,
                shape,
                ambientColor = Color.Black.copy(alpha = 0.05f),
                spotColor = Color.Black.copy(alpha = 0.05f),
            )
            .clip(shape)
            .background(Color.White.copy(alpha = 0.1f))
            .padding(16.dp),
    ) {
        // Chip row
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            LiquidGlassPill(
                label = role.label,
                icon = role.iconSystemName,
                labelTracking = (-0.11).sp,
                shadowRadius = 10.9.dp,
            )
            Spacer(modifier = Modifier.weight(1f))
            if (balance != null) {
                Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                    BasicText(
                        text = "Balance:",
                        style = AppTypography.appCaptionMedium.copy(
                            letterSpacing = (-0.132).sp,
                            color = AppTheme.secondaryText,
                        ),
                    )
                    BasicText(
                        text = formatTwoPartyBalance(balance),
                        style = AppTypography.appCaptionMedium.copy(
                            letterSpacing = (-0.132).sp,
                            color = AppTheme.secondaryText,
                        ),
                    )
                }
            }
        }

        // Person + amount row
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .height(40.dp),
        ) {
            GradientInitialAvatar(
                name = person.name,
                colors = person.avatarColors,
                size = 32.dp,
                ringed = person.ringed,
            )
            Column {
                BasicText(
                    text = person.name,
                    style = AppTypography.appCardTitle.copy(
                        letterSpacing = 0.3.sp,
                        color = AppTheme.primaryText,
                    ),
                )
                BasicText(
                    text = person.handle,
                    style = AppTypography.appCaptionMedium.copy(color = AppTheme.secondaryText),
                )
            }
            Spacer(modifier = Modifier.weight(1f))
            amount()
        }
    }
}

/** Corner radii per corner style (12dp round corners, 4dp tight seam corners). */
internal fun twoPartyCardShape(cornerStyle: TwoPartyCardCornerStyle): RoundedCornerShape =
    when (cornerStyle) {
        TwoPartyCardCornerStyle.RoundedTop ->
            RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp, bottomStart = 4.dp, bottomEnd = 4.dp)
        TwoPartyCardCornerStyle.RoundedBottom ->
            RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp, bottomStart = 12.dp, bottomEnd = 12.dp)
        TwoPartyCardCornerStyle.AllRounded -> RoundedCornerShape(12.dp)
    }

/** Mirrors the iOS currency formatting ($ symbol, 0 or 2 fraction digits). */
internal fun formatTwoPartyBalance(value: Double): String {
    val formatter = NumberFormat.getCurrencyInstance(Locale.US)
    formatter.maximumFractionDigits = if (value % 1.0 == 0.0) 0 else 2
    return formatter.format(value)
}
