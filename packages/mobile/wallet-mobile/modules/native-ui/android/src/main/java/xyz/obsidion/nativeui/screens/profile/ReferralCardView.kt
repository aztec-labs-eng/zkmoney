package xyz.obsidion.nativeui.screens.profile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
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
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Profile/ReferralCardView.swift — the gradient
 * "Earn up to $X" referral card on the Profile tab.
 */
@Composable
fun ReferralCardView(
    amountLabel: String,
    perInviteLabel: String,
    onTap: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.Top,
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            // Figma: `linear-gradient(85.22deg, #A000FF → #0099FF)`. The ~5°
            // tilt from horizontal is imperceptible at card scale, so we use
            // plain leading→trailing.
            .background(
                Brush.horizontalGradient(
                    colors = listOf(Color(0xFFA000FF), Color(0xFF0099FF)),
                ),
            )
            .scaleClickable { onTap?.invoke() }
            .padding(horizontal = 18.dp, vertical = 26.dp),
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier.weight(1f),
        ) {
            BasicText(
                text = "Earn up to $amountLabel",
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.Medium,
                    letterSpacing = (-0.9).sp,
                    color = Color.White,
                ),
            )
            BasicText(
                text = "Earn $perInviteLabel for each friend you invite.",
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Normal,
                    letterSpacing = (-0.1).sp,
                    lineHeight = 22.sp,
                    color = Color.White,
                ),
            )
        }
        Spacer(modifier = Modifier.width(12.dp))
        IconShape(
            path = IconShapes::shareBoxLineIconShapePath,
            tint = Color.White,
            modifier = Modifier.size(16.dp),
        )
    }
}
