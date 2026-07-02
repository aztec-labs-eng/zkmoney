package xyz.obsidion.nativeui.screens.onboarding.v2

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.PurpleBlueGradientBackground
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.screens.onboarding.OnboardingPrimaryButton
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Screens/OnboardingV2/OnboardingV2VerifyPasskeyView.swift
 * (which colocates its ViewModel — mirrored here 1:1).
 */
class OnboardingV2VerifyViewModel {
    var isLoading by mutableStateOf(false)
}

@Composable
fun OnboardingV2VerifyPasskeyView(
    viewModel: OnboardingV2VerifyViewModel,
    onUsePasskey: () -> Unit = {},
    onExit: () -> Unit = {},
) {
    val titleGradient = Brush.linearGradient(
        colors = listOf(Color.White, Color(0xFFDEDEDE)),
        start = Offset.Zero,
        end = Offset(Float.POSITIVE_INFINITY, Float.POSITIVE_INFINITY),
    )

    Box(modifier = Modifier.fillMaxSize()) {
        PurpleBlueGradientBackground()

        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 24.dp)
                .padding(top = 64.dp, bottom = 40.dp),
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(24.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                // TODO(asset: onboarding-v2-verify-hero) — SVG-only imageset
                // on iOS; translucent placeholder card until a PNG/vector is
                // exported for Android.
                Box(
                    modifier = Modifier
                        .width(242.dp)
                        .aspectRatio(242f / 197f)
                        .clip(RoundedCornerShape(24.dp))
                        .background(Color.White.copy(alpha = 0.05f)),
                    contentAlignment = Alignment.Center,
                ) {
                    IconShape(
                        path = IconShapes::key2FillIconShapePath,
                        tint = Color.White.copy(alpha = 0.3f),
                        modifier = Modifier.size(72.dp),
                    )
                }

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    BasicText(
                        text = "Verify your\nwaitlist spot",
                        style = AppTypography.appDisplay.copy(
                            fontSize = 38.sp,
                            fontWeight = FontWeight.SemiBold,
                            letterSpacing = 0.3.sp,
                            brush = titleGradient,
                            textAlign = TextAlign.Center,
                            lineHeight = 44.sp,
                        ),
                    )

                    BasicText(
                        text = "Use the passkey you saved when you claimed your @tag confirm it's you and create an account.",
                        style = AppTypography.appSectionHeadMedium.copy(
                            fontWeight = FontWeight.Normal,
                            color = AppTheme.secondaryText,
                            textAlign = TextAlign.Center,
                        ),
                        modifier = Modifier.widthIn(max = 330.dp),
                    )
                }

                BulletPanel(modifier = Modifier.padding(top = 4.dp))
            }

            Spacer(modifier = Modifier.weight(1f))

            OnboardingPrimaryButton(
                title = "Use passkey",
                isLoading = viewModel.isLoading,
                onClick = onUsePasskey,
                modifier = Modifier.widthIn(max = 354.dp),
            )
        }

        // Top-right close button overlay.
        Box(
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(horizontal = 16.dp)
                .padding(top = 13.dp),
        ) {
            GlassCircleButton(onClick = onExit) {
                SFSymbol(name = "xmark", tint = Color.White, fontSize = 14.sp)
            }
        }
    }
}

// MARK: - Bullet Panel

private class Bullet(val iconPath: (Size) -> Path, val copy: String)

@Composable
private fun BulletPanel(modifier: Modifier = Modifier) {
    // Icon mapping: the iOS bullets use SVG-only imagesets
    // (onboarding-v2-bullet-{key,lock,shield}); nearest traced IconShapes
    // stand in. TODO(asset: onboarding-v2-bullet-shield) — no shield trace
    // yet, the lock glyph repeats for the self-custody bullet.
    val bullets = listOf(
        Bullet(
            iconPath = IconShapes::key2FillIconShapePath,
            copy = "Use this passkey to enter zk.money. Nothing to remember, nothing to lose.",
        ),
        Bullet(
            iconPath = IconShapes::miniLockClosedIconShapePath,
            copy = "Passkeys can't be phished or stolen the way passwords can.",
        ),
        Bullet(
            iconPath = IconShapes::miniLockClosedIconShapePath,
            copy = "Built for self-custody. Only you can access your account.",
        ),
    )

    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(24.dp))
            .background(AppTheme.background)
            .padding(24.dp),
    ) {
        bullets.forEach { bullet ->
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(16.dp),
                modifier = Modifier.padding(vertical = 4.dp),
            ) {
                IconShape(
                    path = bullet.iconPath,
                    tint = Color.White,
                    modifier = Modifier.size(24.dp),
                )

                BasicText(
                    text = bullet.copy,
                    style = AppTypography.appCaptionMedium.copy(
                        fontFamily = AppFonts.sen,
                        color = AppTheme.primaryText,
                    ),
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}
