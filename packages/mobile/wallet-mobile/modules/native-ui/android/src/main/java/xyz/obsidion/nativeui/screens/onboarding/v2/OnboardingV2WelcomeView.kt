package xyz.obsidion.nativeui.screens.onboarding.v2

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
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
 * Kotlin port of ios/Screens/OnboardingV2/OnboardingV2WelcomeView.swift
 * (which colocates its ViewModel — mirrored here 1:1).
 */
class OnboardingV2WelcomeViewModel {
    var handle by mutableStateOf("")
    var displayName by mutableStateOf("")
}

@Composable
fun OnboardingV2WelcomeView(
    viewModel: OnboardingV2WelcomeViewModel,
    onContinue: () -> Unit = {},
    onExit: () -> Unit = {},
) {
    Box(modifier = Modifier.fillMaxSize()) {
        PurpleBlueGradientBackground()

        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 24.dp)
                .padding(top = 64.dp, bottom = 40.dp),
        ) {
            Spacer(modifier = Modifier.weight(1f))

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(40.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    BasicText(
                        text = "Waitlist · Early Access",
                        style = AppTypography.appBody.copy(color = AppTheme.secondaryText),
                    )

                    BasicText(
                        text = "Welcome\nto zk.money!",
                        style = AppTypography.appDisplay.copy(
                            fontSize = 40.sp,
                            fontWeight = FontWeight.Normal,
                            letterSpacing = (-1).sp,
                            brush = AppTheme.titleTextGradient,
                            textAlign = TextAlign.Center,
                            lineHeight = 48.sp,
                        ),
                    )
                }

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Avatar()

                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        BasicText(
                            text = "@${viewModel.handle}",
                            style = AppTypography.appDisplay.copy(
                                letterSpacing = 0.3.sp,
                                brush = AppTheme.titleTextGradient,
                                textAlign = TextAlign.Center,
                            ),
                        )

                        BasicText(
                            text = ".zk.money",
                            style = AppTypography.appSectionHeadMedium.copy(
                                fontFamily = AppFonts.sen,
                                letterSpacing = (-0.198).sp,
                                color = AppTheme.secondaryText,
                            ),
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.weight(1f))

            OnboardingPrimaryButton(
                title = "Let's go",
                trailingIconPath = IconShapes::arrowRightShapePath,
                onClick = onContinue,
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

// MARK: - Avatar

/**
 * Gradient-ringed avatar. iOS layers a bundled avatar image over a
 * person-silhouette fallback; the imageset is empty in the asset catalog
 * (TODO(asset: onboarding-v2-welcome-avatar)), so both platforms effectively
 * show the silhouette.
 */
@Composable
private fun Avatar() {
    Box(
        modifier = Modifier
            .size(180.dp)
            .border(
                width = 4.dp,
                brush = Brush.linearGradient(
                    colors = listOf(AppTheme.cardGradientStart, AppTheme.cardGradientEnd),
                ),
                shape = CircleShape,
            ),
        contentAlignment = Alignment.Center,
    ) {
        IconShape(
            path = IconShapes::profileSilhouetteIconShapePath,
            tint = Color.White.copy(alpha = 0.25f),
            evenOdd = true,
            modifier = Modifier.size(166.dp),
        )
    }
}
