package xyz.obsidion.nativeui.screens.onboarding.boot

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.EaseIn
import androidx.compose.animation.core.EaseOut
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import xyz.obsidion.nativeui.components.RadialAnchor
import xyz.obsidion.nativeui.components.RadialPurpleBackground
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Boot/BootLoadingContentView.swift.
 *
 * Boot / unlock loading screen shown between native launch and authenticated
 * home. Uses `RadialPurpleBackground(anchor = Bottom)` — the same purple→cyan
 * radial glow as the V2 onboarding screens, flipped so the bright pool sits
 * under the foot of the canvas.
 *
 * When [BootLoadingViewModel.errorMessage] is non-empty an inline error block
 * + Reset App CTA replaces the tagline. When `isDismissing` flips true the
 * dismiss timeline plays (content exits fast, background scales 1.0→4.5×
 * anchored at the bottom, then fades) and `onDismissComplete` fires at 1.45s.
 */
@Composable
fun BootLoadingContentView(
    viewModel: BootLoadingViewModel,
    onResetTap: () -> Unit = {},
    onDismissComplete: () -> Unit = {},
    onRetryUnlock: () -> Unit = {},
) {
    val hasError = viewModel.errorMessage.isNotEmpty()
    val hasStage = viewModel.loadingStage.isNotEmpty()
    val hasUnlockError = viewModel.unlockErrorMessage.isNotEmpty()

    // Dismiss animation timeline (3 coordinated tracks) — see the iOS source
    // for the full rationale. Content motion: 0.8s; background scale: 1.2s;
    // background fade: 0.5s delayed 0.95s → total 1.45s.
    val backgroundScale = remember { Animatable(1f) }
    val backgroundOpacity = remember { Animatable(1f) }
    val contentOpacity = remember { Animatable(1f) }
    val topContentOffset = remember { Animatable(0f) } // dp
    val bottomContentOffset = remember { Animatable(0f) } // dp
    var dismissTriggered by remember { mutableStateOf(false) }

    LaunchedEffect(viewModel.isDismissing) {
        if (!viewModel.isDismissing || dismissTriggered) return@LaunchedEffect
        dismissTriggered = true

        // Foreground exits FAST and fades while moving.
        launch { topContentOffset.animateTo(-700f, tween(800, easing = EaseOut)) }
        launch { bottomContentOffset.animateTo(400f, tween(800, easing = EaseOut)) }
        launch { contentOpacity.animateTo(0f, tween(800, easing = EaseOut)) }

        // Background scales the full duration so the gradient peaks AFTER the
        // foreground has cleared, then fades to reveal the home screen.
        launch { backgroundScale.animateTo(4.5f, tween(1200, easing = EaseOut)) }
        launch {
            backgroundOpacity.animateTo(0f, tween(500, delayMillis = 950, easing = EaseIn))
        }

        delay(1450)
        onDismissComplete()
    }

    val titleGradient = Brush.linearGradient(
        colors = listOf(Color.White, Color(0xFFDEDEDE)),
        start = Offset.Zero,
        end = Offset(Float.POSITIVE_INFINITY, Float.POSITIVE_INFINITY),
    )

    Box(modifier = Modifier.fillMaxSize()) {
        RadialPurpleBackground(
            anchor = RadialAnchor.Bottom,
            modifier = Modifier.graphicsLayer {
                scaleX = backgroundScale.value
                scaleY = backgroundScale.value
                transformOrigin = TransformOrigin(0.5f, 1f)
                alpha = backgroundOpacity.value
            },
        )

        // Wordmark + tagline / error block, centered.
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier
                .align(Alignment.Center)
                .padding(horizontal = 24.dp)
                .offset { IntOffset(0, topContentOffset.value.dp.roundToPx()) }
                .alpha(contentOpacity.value),
        ) {
            BasicText(
                text = "zk.money",
                style = AppTypography.appDisplay.copy(
                    fontFamily = AppFonts.sen,
                    fontSize = 65.sp,
                    fontWeight = FontWeight.Normal,
                    letterSpacing = (-1.8).sp,
                    brush = titleGradient,
                ),
            )

            if (hasError) {
                ErrorBlock(message = viewModel.errorMessage, onResetTap = onResetTap)
            } else {
                BasicText(
                    text = "Private money made simple",
                    style = AppTypography.appTitleSmall.copy(
                        fontWeight = FontWeight.Normal,
                        color = AppTheme.secondaryText,
                        textAlign = TextAlign.Center,
                    ),
                )
            }
        }

        // Bottom-anchored retry / progress block.
        if (!hasError && (hasUnlockError || hasStage)) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 80.dp)
                    .padding(horizontal = 32.dp)
                    .offset { IntOffset(0, bottomContentOffset.value.dp.roundToPx()) }
                    .alpha(contentOpacity.value),
            ) {
                if (hasUnlockError) {
                    RetryBlock(
                        message = viewModel.unlockErrorMessage,
                        onRetryUnlock = onRetryUnlock,
                    )
                } else {
                    ProgressBlock(stage = viewModel.loadingStage)
                }
            }
        }
    }
}

/**
 * Shown when the biometric unlock failed: a brief message + "Try again"
 * button anchored at the bottom (in place of [ProgressBlock]).
 */
@Composable
private fun RetryBlock(message: String, onRetryUnlock: () -> Unit) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        BasicText(
            text = message,
            style = AppTypography.appBody.copy(
                color = AppTheme.secondaryText,
                textAlign = TextAlign.Center,
            ),
            modifier = Modifier.widthIn(max = 300.dp),
        )

        Box(
            modifier = Modifier
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.16f))
                .border(1.dp, Color.White.copy(alpha = 0.32f), CircleShape)
                .scaleClickable { onRetryUnlock() }
                .padding(vertical = 14.dp, horizontal = 36.dp),
        ) {
            BasicText(
                text = "Try again",
                style = AppTypography.appCardTitle.copy(color = Color.White),
            )
        }
    }
}

/**
 * Indeterminate progress bar + dim stage label anchored near the bottom of
 * the screen. The bar's traveling highlight provides continuous motion so the
 * user sees the app is still alive even when the stage label hasn't changed.
 */
@Composable
private fun ProgressBlock(stage: String) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        IndeterminateProgressBar()

        BasicText(
            text = stage,
            style = AppTypography.appBody.copy(
                color = AppTheme.secondaryText,
                textAlign = TextAlign.Center,
            ),
        )
    }
}

@Composable
private fun ErrorBlock(message: String, onResetTap: () -> Unit) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(20.dp),
        modifier = Modifier.padding(top = 12.dp),
    ) {
        BasicText(
            text = "Failed to initialize wallet",
            style = AppTypography.appSectionHead.copy(
                color = AppTheme.accentPink,
                textAlign = TextAlign.Center,
            ),
        )

        BasicText(
            text = message,
            style = AppTypography.appBody.copy(
                color = AppTheme.secondaryText,
                textAlign = TextAlign.Center,
            ),
            modifier = Modifier.widthIn(max = 300.dp),
        )

        Box(
            modifier = Modifier
                .clip(CircleShape)
                .border(1.dp, AppTheme.accentPink, CircleShape)
                .scaleClickable { onResetTap() }
                .padding(vertical = 12.dp, horizontal = 32.dp),
        ) {
            BasicText(
                text = "Reset App",
                style = AppTypography.appCardTitle.copy(color = AppTheme.accentPink),
            )
        }
    }
}

/**
 * Material-style indeterminate progress bar: a short bright capsule slides
 * continuously left-to-right across a dim track, looping forever.
 */
@Composable
private fun IndeterminateProgressBar() {
    val trackWidth = 200.dp
    val barWidth = 80.dp
    val trackHeight = 3.dp

    val transition = rememberInfiniteTransition(label = "bootProgress")
    val offsetDp by transition.animateFloat(
        initialValue = -80f,
        targetValue = 200f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1400, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "bootProgressOffset",
    )

    Box(
        modifier = Modifier
            .size(width = trackWidth, height = trackHeight)
            .clip(CircleShape)
            .background(Color.White.copy(alpha = 0.08f)),
    ) {
        Box(
            modifier = Modifier
                .offset { IntOffset(offsetDp.dp.roundToPx(), 0) }
                .size(width = barWidth, height = trackHeight)
                .background(
                    Brush.horizontalGradient(
                        colors = listOf(
                            Color.White.copy(alpha = 0f),
                            Color.White.copy(alpha = 0.75f),
                            Color.White.copy(alpha = 0f),
                        ),
                    ),
                ),
        )
    }
}
