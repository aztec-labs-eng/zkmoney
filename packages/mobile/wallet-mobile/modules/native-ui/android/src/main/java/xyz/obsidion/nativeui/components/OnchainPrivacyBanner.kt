package xyz.obsidion.nativeui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of ios/Components/Cards/OnchainPrivacyBanner.swift.
 *
 * Gradient "Privacy by default" info banner shown at the top of the
 * "Receive money via link" screens (Figma nodes 7406:7050 / 7406:7051).
 * Asset mapping: iOS imageset "privacy-shield-eye" → R.drawable.privacy_shield_eye.
 */
@Composable
fun OnchainPrivacyBanner(modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(12.dp)
    Row(
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(
                Brush.horizontalGradient(
                    colors = listOf(
                        AppTheme.cardGradientStart.copy(alpha = 0.82f),
                        AppTheme.cardGradientEnd.copy(alpha = 0.82f),
                    ),
                ),
            )
            .border(1.dp, AppTheme.cardGradientStart, shape)
            .padding(24.dp),
    ) {
        Image(
            painter = painterResource(R.drawable.privacy_shield_eye),
            contentDescription = null,
            contentScale = ContentScale.Fit,
            modifier = Modifier.size(84.dp),
        )

        Column(verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.weight(1f)) {
            BasicText(
                text = "Privacy by default",
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = (-0.22).sp,
                    color = AppTheme.primaryText,
                ),
            )
            BasicText(
                text = "This is a one-time unique address. It can't be linked to your zk.money @tag.",
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 12.sp,
                    color = AppTheme.primaryText,
                ),
            )
        }
    }
}
