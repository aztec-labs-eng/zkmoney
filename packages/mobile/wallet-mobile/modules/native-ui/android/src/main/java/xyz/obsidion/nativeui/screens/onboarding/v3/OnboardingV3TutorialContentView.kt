package xyz.obsidion.nativeui.screens.onboarding.v3

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.PurpleBlueGradientBackground
import xyz.obsidion.nativeui.screens.onboarding.OnboardingPrimaryButton
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

private class OnboardingV3Slide(val imageRes: Int, val title: String)

/**
 * Kotlin port of
 * ios/Screens/OnboardingV3/Tutorial/OnboardingV3TutorialContentView.swift
 * (Figma 7227:1366 / 7006:11992 / 7006:12034).
 *
 * Post-onboarding tutorial carousel. The active indicator pill fills over 5s
 * then auto-advances; any manual navigation (swipe, indicator tap, Next
 * button) permanently disables auto-advance. The last slide never auto-exits
 * — only "Let's go!" does.
 */
@Composable
fun OnboardingV3TutorialContentView(
    viewModel: OnboardingV3TutorialViewModel,
    onComplete: () -> Unit = {},
) {
    val slides = remember {
        listOf(
            OnboardingV3Slide(
                imageRes = R.drawable.onboarding_v3_shield,
                title = "Your @tag is public, but not your money",
            ),
            OnboardingV3Slide(
                imageRes = R.drawable.onboarding_v3_lock,
                title = "Privacy by default in every payment",
            ),
            OnboardingV3Slide(
                imageRes = R.drawable.onboarding_v3_lock,
                title = "Privacy by default in every payment",
            ),
        )
    }

    var index by remember { mutableIntStateOf(0) }
    var progress by remember { mutableStateOf(0.0) }
    var autoAdvanceEnabled by remember { mutableStateOf(true) }

    val slideDuration = 5.0
    val isLast = index == slides.lastIndex

    // Any manual navigation disables auto-advance for good — even an
    // out-of-range target (e.g. swiping back on the first slide).
    fun manualGo(target: Int) {
        autoAdvanceEnabled = false
        progress = 0.0
        if (target in slides.indices && target != index) {
            index = target
        }
    }

    // 30fps auto-advance timer (mirrors the iOS Timer.publish loop).
    LaunchedEffect(autoAdvanceEnabled) {
        while (autoAdvanceEnabled) {
            delay(33)
            progress += (1.0 / 30.0) / slideDuration
            if (progress >= 1.0) {
                if (index == slides.lastIndex) {
                    progress = 1.0
                } else {
                    progress = 0.0
                    index += 1
                }
            }
        }
    }

    val titleGradient = Brush.linearGradient(
        colors = listOf(Color.White, Color(0xFFDEDEDE)),
        start = Offset(0f, Float.POSITIVE_INFINITY),
        end = Offset(Float.POSITIVE_INFINITY, 0f),
    )

    Box(
        modifier = Modifier
            .fillMaxSize()
            .pointerInput(Unit) {
                var total = 0f
                val threshold = 40.dp.toPx()
                detectHorizontalDragGestures(
                    onDragStart = { total = 0f },
                    onHorizontalDrag = { _, dragAmount -> total += dragAmount },
                    onDragEnd = {
                        if (total < -threshold) {
                            manualGo(index + 1)
                        } else if (total > threshold) {
                            manualGo(index - 1)
                        }
                    },
                )
            },
    ) {
        PurpleBlueGradientBackground()

        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(32.dp),
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 24.dp)
                .padding(bottom = 32.dp),
        ) {
            BasicText(
                text = "zk.money",
                style = AppTypography.appTitleMedium.copy(
                    fontWeight = FontWeight.Normal,
                    letterSpacing = (-0.6).sp,
                    brush = titleGradient,
                ),
                modifier = Modifier.padding(top = 13.dp),
            )

            Spacer(modifier = Modifier.weight(1f))

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(24.dp),
            ) {
                // Image AND text crossfade together on slide changes — slides
                // use distinct images (shield vs lock), so a swap that skipped
                // the image would hard-cut it while the text faded.
                Crossfade(
                    targetState = index,
                    animationSpec = tween(200),
                    label = "tutorialSlide",
                ) { i ->
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Image(
                            painter = painterResource(slides[i].imageRes),
                            contentDescription = null,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.width(268.dp),
                        )

                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            BasicText(
                                text = slides[i].title,
                                style = AppTypography.appDisplay.copy(
                                    letterSpacing = 0.3.sp,
                                    brush = titleGradient,
                                    textAlign = TextAlign.Center,
                                    lineHeight = 38.sp,
                                ),
                            )

                            BasicText(
                                text = bodyText(i, viewModel.usertag),
                                style = AppTypography.appSectionHeadMedium.copy(
                                    fontWeight = FontWeight.Normal,
                                    textAlign = TextAlign.Center,
                                ),
                                modifier = Modifier.padding(horizontal = 12.dp),
                            )
                        }
                    }
                }

                // Indicator pills.
                Row(
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                    modifier = Modifier.width(168.dp).height(8.dp),
                ) {
                    slides.indices.forEach { i ->
                        val fill = when {
                            i < index -> 1.0
                            i > index -> 0.0
                            autoAdvanceEnabled -> progress
                            else -> 1.0
                        }
                        IndicatorPill(
                            fill = fill,
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight()
                                .clickable(
                                    interactionSource = remember { MutableInteractionSource() },
                                    indication = null,
                                ) { manualGo(i) },
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.weight(1f))

            OnboardingPrimaryButton(
                title = if (isLast) "Let's go!" else "Next",
                trailingIconPath = if (isLast) null else IconShapes::arrowRightShapePath,
                onClick = {
                    if (isLast) {
                        onComplete()
                    } else {
                        manualGo(index + 1)
                    }
                },
                modifier = Modifier.widthIn(max = 354.dp),
            )
        }
    }
}

/**
 * Slide bodies. The first names the user's public address with the
 * "@<tag>.zk.money" run emphasized in white; the rest are plain secondary
 * text. Built as an AnnotatedString so the mid-sentence emphasis flows with
 * wrapping.
 */
private fun bodyText(i: Int, usertag: String) = buildAnnotatedString {
    when (i) {
        0 -> {
            withStyle(SpanStyle(color = AppTheme.secondaryText)) { append("Anyone can send to ") }
            withStyle(SpanStyle(color = Color.White)) { append("@$usertag.zk.money") }
            withStyle(SpanStyle(color = AppTheme.secondaryText)) {
                append(", but no one can see the amount, or who sent it.")
            }
        }
        1 -> withStyle(SpanStyle(color = AppTheme.secondaryText)) {
            append("We guarantee full privacy by generating a fresh address for each new payment.")
        }
        else -> withStyle(SpanStyle(color = AppTheme.secondaryText)) {
            append("Only you and the sender can see a transaction. Not the blockchain. Not us.")
        }
    }
}

@Composable
private fun IndicatorPill(fill: Double, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .clip(CircleShape)
            .background(Color(0xFFFDFDFD).copy(alpha = 0.25f)),
    ) {
        Box(
            modifier = Modifier
                .fillMaxHeight()
                .fillMaxWidth(fill.coerceIn(0.0, 1.0).toFloat())
                .clip(CircleShape)
                .background(Color(0xFFFDFDFD)),
        )
    }
}
