package xyz.obsidion.nativeui.screens.storyonboarding

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.gestures.detectTapGestures
import kotlinx.coroutines.delay
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.NativeUIBundle
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme

/**
 * Kotlin port of the `StorySlide` model + `onboardingReel` data defined in
 * ios/Screens/OnboardingV2/StoryOnboard.swift (reused by StoryReelView).
 */
data class StorySlide(
    val imageName: String,
    val title: String,
    val body: String,
) {
    companion object {
        val onboardingReel: List<StorySlide> = listOf(
            StorySlide(
                imageName = "story-onboarding-1",
                title = "The first private\nspending account",
                body = "Balances and transactions visible only to you not the blockchain, not strangers, not anyone.",
            ),
            StorySlide(
                imageName = "story-onboarding-2",
                title = "You own and\ncontrol your assets",
                body = "Full ownership of your funds. No freezes, no limits, no permission needed.",
            ),
            StorySlide(
                imageName = "story-onboarding-3",
                title = "Pay anyone\nprivately",
                body = "Send funds to friends, receive salary, split bills, all without exposing your financial life.",
            ),
        )
    }
}

private const val SLIDE_DURATION_S = 5.0f
private const val TICK_MS = 16L

/**
 * Kotlin port of ios/Screens/StoryOnboarding/StoryReelView.swift — the
 * Instagram-style onboarding story reel: timed slides with per-slide progress
 * bars, tap left/right to navigate, press-and-hold to pause.
 */
@Composable
fun StoryReelView(
    slides: List<StorySlide>,
    isActive: Boolean = true,
    onExit: (() -> Unit)? = null,
    onComplete: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    var index by remember { mutableIntStateOf(0) }
    var progress by remember { mutableFloatStateOf(0f) }
    var isPaused by remember { mutableStateOf(false) }

    fun advance() {
        if (index + 1 >= slides.size) {
            onComplete?.invoke()
            return
        }
        index += 1
    }

    fun goNext() {
        progress = 0f
        advance()
    }

    fun goPrevious() {
        progress = 0f
        index = maxOf(0, index - 1)
    }

    // 60fps-ish timer driving the active slide's progress. Restarts (and
    // rewinds to the first slide) whenever `isActive` flips true, mirroring
    // the iOS `onChange(of: isActive)` reset. iOS also gates ticks on
    // `scenePhase == .active`; backgrounded Compose UIs stop recomposing /
    // running LaunchedEffects when the host pauses, which covers the same case.
    LaunchedEffect(isActive) {
        if (!isActive) return@LaunchedEffect
        index = 0
        progress = 0f
        val tickFraction = (TICK_MS / 1000f) / SLIDE_DURATION_S
        while (true) {
            delay(TICK_MS)
            if (isPaused) continue
            progress += tickFraction
            if (progress >= 1f) {
                progress = 0f
                advance()
            }
        }
    }

    Box(modifier = modifier.fillMaxSize()) {
        StoryReelBackground()

        // Tap zones: left half rewinds, right half advances; press-and-hold
        // anywhere pauses the timer (iOS uses a 0.2s LongPressGesture; here
        // the pause engages on touch-down, released on lift).
        Row(modifier = Modifier.fillMaxSize()) {
            TapZone(
                onTap = { goPrevious() },
                onPressChanged = { isPaused = it },
                modifier = Modifier.weight(1f).fillMaxHeight(),
            )
            TapZone(
                onTap = { goNext() },
                onPressChanged = { isPaused = it },
                modifier = Modifier.weight(1f).fillMaxHeight(),
            )
        }

        Column(
            verticalArrangement = Arrangement.spacedBy(4.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .align(Alignment.TopCenter)
                .widthIn(max = 402.dp)
                .fillMaxSize()
                .padding(bottom = 40.dp),
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(24.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .padding(top = 8.dp),
            ) {
                slides.indices.forEach { i ->
                    ProgressBar(
                        fill = when {
                            i < index -> 1f
                            i == index -> progress
                            else -> 0f
                        },
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            Row(
                horizontalArrangement = Arrangement.End,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .padding(top = 8.dp),
            ) {
                GlassCircleButton(onClick = { onExit?.invoke() }) {
                    SFSymbol(name = "xmark", tint = Color.White, fontSize = 14.sp)
                }
            }

            // Hero image + title copy crossfade together on slide change,
            // mirroring the iOS `.id(...)` + `.transition(.opacity)` pair.
            if (slides.isNotEmpty()) Crossfade(
                targetState = index.coerceIn(0, slides.size - 1),
                animationSpec = tween(200),
                label = "storySlide",
            ) { slideIdx ->
                val slide = slides[slideIdx]
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    HeroImage(
                        imageName = slide.imageName,
                        modifier = Modifier
                            .padding(top = 37.dp)
                            .padding(horizontal = 24.dp),
                    )

                    Column(
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier
                            .padding(top = 24.dp)
                            .padding(horizontal = 24.dp),
                    ) {
                        BasicText(
                            text = slide.title,
                            style = TextStyle(
                                fontSize = 38.sp,
                                fontWeight = FontWeight.SemiBold,
                                letterSpacing = 0.3.sp,
                                lineHeight = 42.sp,
                                textAlign = TextAlign.Center,
                                brush = Brush.linearGradient(
                                    colors = listOf(Color.White, Color(0xFFDEDEDE)),
                                ),
                            ),
                        )

                        BasicText(
                            text = slide.body,
                            style = TextStyle(
                                fontFamily = AppFonts.sen,
                                fontSize = 18.sp,
                                fontWeight = FontWeight.Normal,
                                color = AppTheme.secondaryText,
                                textAlign = TextAlign.Center,
                            ),
                            modifier = Modifier
                                .padding(horizontal = 24.dp)
                                .padding(vertical = 4.dp),
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.weight(1f))
        }
    }
}

@Composable
private fun TapZone(
    onTap: () -> Unit,
    onPressChanged: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier.pointerInput(Unit) {
            detectTapGestures(
                onPress = {
                    onPressChanged(true)
                    try {
                        tryAwaitRelease()
                    } finally {
                        onPressChanged(false)
                    }
                },
                onTap = { onTap() },
            )
        },
    )
}

@Composable
private fun HeroImage(imageName: String, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val drawableId = NativeUIBundle.drawableIdForAssetName(context, imageName)
    if (drawableId != 0) {
        Image(
            painter = painterResource(drawableId),
            contentDescription = null,
            contentScale = ContentScale.Fit,
            modifier = modifier
                .fillMaxWidth()
                .heightIn(max = 380.dp),
        )
    } else {
        // TODO(asset: story-onboarding-1/2/3) — the imagesets are SVG-only, no
        // PNG to copy. Faint rounded placeholder keeps the reel's layout until
        // vector drawables land.
        Box(
            modifier = modifier
                .fillMaxWidth()
                .height(320.dp)
                .clip(RoundedCornerShape(24.dp))
                .background(Color.White.copy(alpha = 0.05f)),
        )
    }
}

@Composable
private fun ProgressBar(fill: Float, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .height(4.dp)
            .clip(CircleShape)
            .background(AppTheme.primaryText.copy(alpha = 0.25f)),
    ) {
        Box(
            modifier = Modifier
                .fillMaxHeight()
                .fillMaxWidth(fill.coerceIn(0f, 1f))
                .clip(CircleShape)
                .background(AppTheme.primaryText),
        )
    }
}

/**
 * Kotlin port of the `StoryReelBackground` in StoryReelView.swift — dark
 * surface with a violet→blue radial burst anchored near the top-leading corner.
 */
@Composable
fun StoryReelBackground(modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .fillMaxSize()
            .drawBehind {
                drawRect(AppTheme.surfaceDark)
                drawRect(
                    Brush.radialGradient(
                        colorStops = arrayOf(
                            0f to Color(0xFF9907FF),
                            0.35f to Color(0xFF7529FF),
                            0.6f to Color(0xFF2E6DFE),
                            0.85f to AppTheme.background.copy(alpha = 0.7f),
                            1f to AppTheme.surfaceDark,
                        ),
                        center = Offset(0.15f * size.width, 0.05f * size.height),
                        radius = 560.dp.toPx(),
                    ),
                )
            },
    )
}
