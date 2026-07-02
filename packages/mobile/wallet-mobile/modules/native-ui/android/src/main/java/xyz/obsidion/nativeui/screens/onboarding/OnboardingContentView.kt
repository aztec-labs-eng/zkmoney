package xyz.obsidion.nativeui.screens.onboarding

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.PurpleBlueGradientBackground
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Onboarding/Onboarding/OnboardingContentView.swift.
 *
 * Multi-step onboarding flow driven by the `step` prop pushed from React:
 * splash → page1/page2/page3 (intro carousel) → login → createAccount →
 * claimTag. The three intro pages share one visual identity so stepping
 * between them swaps content without a screen transition.
 */
@Composable
fun OnboardingContentView(
    viewModel: OnboardingViewModel,
    onNext: () -> Unit = {},
    onSkip: () -> Unit = {},
    onCreateAccount: () -> Unit = {},
    onClaimTag: () -> Unit = {},
    onTagInputChanged: (String) -> Unit = {},
    onMaybeLater: () -> Unit = {},
) {
    // Maps steps to visual groups so page1/page2/page3 don't trigger the
    // crossfade between each other (mirrors iOS `visualStep`).
    val visualStep = when (viewModel.step) {
        "page1", "page2", "page3" -> "introPage"
        else -> viewModel.step
    }

    Crossfade(
        targetState = visualStep,
        animationSpec = tween(300),
        label = "onboardingStep",
    ) { stepGroup ->
        when (stepGroup) {
            "introPage" -> IntroPage(viewModel = viewModel, onNext = onNext)
            "login" -> LoginView(onSkip = onSkip)
            "createAccount" -> CreateAccountView(viewModel = viewModel, onCreateAccount = onCreateAccount)
            "claimTag" -> ClaimTagView(
                viewModel = viewModel,
                onClaimTag = onClaimTag,
                onTagInputChanged = onTagInputChanged,
                onMaybeLater = onMaybeLater,
            )
            else -> SplashView(onNext = onNext)
        }
    }
}

private val titleGradient = Brush.linearGradient(
    colors = listOf(Color.White, Color(0xFFDEDEDE)),
    start = Offset.Zero,
    end = Offset(Float.POSITIVE_INFINITY, Float.POSITIVE_INFINITY),
)

// MARK: - Splash

@Composable
private fun SplashView(onNext: () -> Unit) {
    LaunchedEffect(Unit) {
        delay(1500)
        onNext()
    }

    Box(
        modifier = Modifier.fillMaxSize().background(AppTheme.launchBackgroundGradient),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            BasicText(
                text = "zk.money",
                style = AppTypography.appDisplay.copy(
                    fontFamily = AppFonts.sen,
                    fontSize = 72.sp,
                    fontWeight = FontWeight.Normal,
                    letterSpacing = (-1.8).sp,
                    brush = titleGradient,
                ),
            )

            BasicText(
                text = "The waitlist is over. You're in.",
                style = AppTypography.appSectionHead.copy(
                    color = AppTheme.secondaryText,
                    textAlign = TextAlign.Center,
                ),
                modifier = Modifier.widthIn(max = 274.dp),
            )
        }
    }
}

// MARK: - Onboarding Intro Pages (page1/page2/page3)

@Composable
private fun IntroPage(viewModel: OnboardingViewModel, onNext: () -> Unit) {
    val imageRes = when (viewModel.step) {
        "page2" -> R.drawable.onboarding_coin
        "page3" -> R.drawable.onboarding_safe
        else -> R.drawable.onboarding_shield
    }
    val title = when (viewModel.step) {
        "page2" -> "You own your assets,\nnot the bank"
        "page3" -> "Pay anyone and\nanywhere, privately"
        else -> "The first private\nspending account"
    }
    val description = when (viewModel.step) {
        "page2" -> "Full ownership of your funds. No freezes, no limits, no permission needed."
        "page3" -> "Send to friends, receive salary, split bills without exposing your financial life."
        else -> "Balances and transactions visible only to you — not the blockchain, not strangers, not anyone."
    }
    val buttonText = if (viewModel.step == "page3") "Let's go" else "Next"
    val showArrow = viewModel.step != "page3"
    val currentPage = when (viewModel.step) {
        "page2" -> 1
        "page3" -> 2
        else -> 0
    }

    OnboardingBackground {
        Column(modifier = Modifier.fillMaxSize()) {
            Spacer(modifier = Modifier.weight(1f))

            Image(
                painter = painterResource(imageRes),
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(280.dp)
                    .padding(horizontal = 24.dp),
            )

            Spacer(modifier = Modifier.height(24.dp))

            Column(
                verticalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp),
            ) {
                BasicText(
                    text = title,
                    style = AppTypography.appDisplay.copy(
                        brush = titleGradient,
                        letterSpacing = 0.3.sp,
                        lineHeight = 36.sp,
                    ),
                )

                BasicText(
                    text = description,
                    style = AppTypography.appBody.copy(
                        color = AppTheme.secondaryText,
                        lineHeight = 18.sp,
                    ),
                    modifier = Modifier.padding(top = 4.dp),
                )
            }

            Spacer(modifier = Modifier.height(32.dp))

            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp)
                    .padding(bottom = 40.dp),
            ) {
                // Pagination dots
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    for (i in 0 until 3) {
                        val active = i == currentPage
                        Box(
                            modifier = Modifier
                                .size(if (active) 8.dp else 6.dp)
                                .clip(CircleShape)
                                .background(if (active) Color.White else Color(0xFF3D3F3E)),
                        )
                    }
                }

                Spacer(modifier = Modifier.weight(1f))

                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(AppTheme.purpleCyanGradient)
                        .scaleClickable { onNext() }
                        .padding(vertical = 16.dp, horizontal = 58.dp),
                ) {
                    BasicText(
                        text = buttonText,
                        style = AppTypography.appSectionHead.copy(color = Color.White),
                    )
                    if (showArrow) {
                        IconShape(
                            path = IconShapes::arrowRightShapePath,
                            tint = Color.White,
                            modifier = Modifier.size(14.dp),
                        )
                    }
                }
            }
        }
    }
}

// MARK: - Login

@Composable
private fun LoginView(onSkip: () -> Unit) {
    OnboardingBackground {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.fillMaxSize(),
        ) {
            Spacer(modifier = Modifier.weight(1f))

            BasicText(
                text = "Powering your\nprivacy with\nzk.money",
                style = AppTypography.appDisplay.copy(
                    fontSize = 40.sp,
                    fontWeight = FontWeight.Medium,
                    letterSpacing = (-1.5).sp,
                    brush = titleGradient,
                    textAlign = TextAlign.Center,
                    lineHeight = 46.sp,
                ),
            )

            Spacer(modifier = Modifier.height(48.dp))

            Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp)) {
                SocialButton(icon = "𝕏", label = "Sign in with X")

                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(24.dp),
                    modifier = Modifier.fillMaxWidth().padding(vertical = 16.dp),
                ) {
                    Box(Modifier.weight(1f).height(1.dp).background(Color(0xFF2A2A2A)))
                    BasicText(
                        text = "or",
                        style = AppTypography.appBody.copy(color = Color(0xFFB3B3B3)),
                    )
                    Box(Modifier.weight(1f).height(1.dp).background(Color(0xFF2A2A2A)))
                }

                SocialButton(icon = "G", label = "Continue with Google")

                Spacer(modifier = Modifier.height(12.dp))

                // TODO(asset: apple.logo) — SF Symbol has no Android
                // equivalent; label-only button until a vector is added.
                SocialButton(icon = "", label = "Continue with Apple")
            }

            Spacer(modifier = Modifier.height(24.dp))

            Box(
                modifier = Modifier
                    .scaleClickable { onSkip() }
                    .padding(vertical = 12.dp, horizontal = 32.dp),
            ) {
                BasicText(
                    text = "Skip",
                    style = AppTypography.appCardTitle.copy(color = Color.White),
                )
            }

            Spacer(modifier = Modifier.weight(1f))

            Row(modifier = Modifier.padding(bottom = 40.dp)) {
                BasicText(
                    text = "I'll connect my email later. ",
                    style = AppTypography.appCaption.copy(color = Color(0xFFB3B3B3)),
                )
                BasicText(
                    text = "Skip for now",
                    style = AppTypography.appCaptionMedium.copy(color = Color(0xFFB3B3B3)),
                )
            }
        }
    }
}

@Composable
private fun SocialButton(icon: String, label: String) {
    // Mirrors the iOS socialButton: dark capsule, decorative (empty action).
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
        modifier = Modifier
            .fillMaxWidth()
            .clip(CircleShape)
            .background(Color(0xFF1A1A1A))
            .border(1.dp, Color(0xFF2A2A2A), CircleShape)
            .scaleClickable { /* decorative — no-op, same as iOS */ }
            .padding(vertical = 16.dp),
    ) {
        if (icon.isNotEmpty()) {
            BasicText(
                text = icon,
                style = AppTypography.appCardTitle.copy(
                    color = Color.White,
                    textAlign = TextAlign.Center,
                ),
                modifier = Modifier.width(20.dp),
            )
        }
        BasicText(
            text = label,
            style = AppTypography.appCardTitle.copy(color = Color.White),
        )
    }
}

// MARK: - Create Account

@Composable
private fun CreateAccountView(viewModel: OnboardingViewModel, onCreateAccount: () -> Unit) {
    OnboardingBackground {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.fillMaxSize(),
        ) {
            Spacer(modifier = Modifier.weight(1f))

            Image(
                painter = painterResource(R.drawable.onboarding_shield),
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(260.dp)
                    .padding(horizontal = 24.dp),
            )

            Spacer(modifier = Modifier.height(32.dp))

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.padding(horizontal = 24.dp),
            ) {
                BasicText(
                    text = "Your wallet,\nyour rules",
                    style = AppTypography.appDisplay.copy(
                        brush = titleGradient,
                        letterSpacing = 0.3.sp,
                        textAlign = TextAlign.Center,
                        lineHeight = 36.sp,
                    ),
                )

                BasicText(
                    text = "Create a private wallet powered by\nzero-knowledge proofs. No email,\nno phone number required.",
                    style = AppTypography.appBody.copy(
                        color = AppTheme.secondaryText,
                        textAlign = TextAlign.Center,
                        lineHeight = 19.sp,
                    ),
                )
            }

            Spacer(modifier = Modifier.height(40.dp))

            when {
                viewModel.isCreating -> {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                        modifier = Modifier
                            .padding(horizontal = 24.dp)
                            .padding(bottom = 40.dp),
                    ) {
                        RotatingSpinnerIcon(size = 24.dp, color = Color.White)
                        if (viewModel.creationStatus.isNotEmpty()) {
                            BasicText(
                                text = viewModel.creationStatus,
                                style = AppTypography.appBodyMedium.copy(
                                    color = AppTheme.secondaryText,
                                    textAlign = TextAlign.Center,
                                ),
                            )
                        }
                    }
                }
                viewModel.creationError.isNotEmpty() -> {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(16.dp),
                        modifier = Modifier.padding(bottom = 40.dp),
                    ) {
                        BasicText(
                            text = viewModel.creationError,
                            style = AppTypography.appBody.copy(
                                color = Color.Red,
                                textAlign = TextAlign.Center,
                            ),
                            modifier = Modifier.padding(horizontal = 24.dp),
                        )

                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 24.dp)
                                .clip(CircleShape)
                                .background(AppTheme.purpleCyanGradient)
                                .scaleClickable { onCreateAccount() }
                                .padding(vertical = 16.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            BasicText(
                                text = "Try Again",
                                style = AppTypography.appSectionHead.copy(color = Color.White),
                            )
                        }
                    }
                }
                else -> {
                    Box(
                        modifier = Modifier
                            .padding(bottom = 40.dp)
                            .clip(CircleShape)
                            .background(AppTheme.purpleCyanGradient)
                            .scaleClickable { onCreateAccount() }
                            .padding(vertical = 16.dp, horizontal = 58.dp),
                    ) {
                        BasicText(
                            text = "Create Account",
                            style = AppTypography.appSectionHead.copy(color = Color.White),
                        )
                    }
                }
            }
        }
    }
}

// MARK: - Claim Tag

@Composable
private fun ClaimTagView(
    viewModel: OnboardingViewModel,
    onClaimTag: () -> Unit,
    onTagInputChanged: (String) -> Unit,
    onMaybeLater: () -> Unit,
) {
    val focusRequester = remember { FocusRequester() }

    LaunchedEffect(Unit) {
        // Delay focus past the screen transition, mirroring iOS.
        delay(300)
        runCatching { focusRequester.requestFocus() }
    }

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
            ) {
                ClaimTagHeroView()

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    BasicText(
                        text = "Claim your free @tag",
                        style = AppTypography.appDisplay.copy(
                            brush = titleGradient,
                            letterSpacing = 0.3.sp,
                            textAlign = TextAlign.Center,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    )

                    Column(
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        BasicText(
                            text = "Payment tag",
                            style = AppTypography.appBodyMedium.copy(
                                fontFamily = AppFonts.sen,
                                color = AppTheme.secondaryText,
                            ),
                        )

                        TagInputField(
                            viewModel = viewModel,
                            focusRequester = focusRequester,
                            onTagInputChanged = onTagInputChanged,
                        )

                        if (viewModel.tagError.isNotEmpty()) {
                            BasicText(
                                text = viewModel.tagError,
                                style = AppTypography.appBodySmall.copy(color = AppTheme.accentPink),
                            )
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.weight(1f))

            val claimDisabled = viewModel.tagInput.length < 3 || viewModel.isRegistering
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                modifier = Modifier
                    .widthIn(max = 354.dp)
                    .fillMaxWidth()
                    .height(56.dp)
                    .alpha(if (claimDisabled) 0.4f else 1f)
                    .clip(CircleShape)
                    .background(AppTheme.purpleCyanGradient)
                    .scaleClickable(enabled = !claimDisabled) { onClaimTag() },
            ) {
                if (viewModel.isRegistering) {
                    RotatingSpinnerIcon(size = 16.dp, color = Color.White)
                }
                BasicText(
                    text = if (viewModel.isRegistering) "Claiming..." else "Claim tag",
                    style = AppTypography.appSectionHead.copy(color = Color.White),
                )
            }
        }

        // Top-right close button — skips the tag-claim step.
        Box(
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(horizontal = 16.dp)
                .padding(top = 13.dp),
        ) {
            GlassCircleButton(onClick = { onMaybeLater() }) {
                SFSymbol(name = "xmark", tint = Color.White, fontSize = 14.sp)
            }
        }
    }
}

@Composable
private fun TagInputField(
    viewModel: OnboardingViewModel,
    focusRequester: FocusRequester,
    onTagInputChanged: (String) -> Unit,
) {
    val hasError = viewModel.tagError.isNotEmpty()
    val tagColor = if (hasError) AppTheme.accentPink else AppTheme.primaryText
    val shape = RoundedCornerShape(12.dp)

    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(if (hasError) AppTheme.accentPink.copy(alpha = 0.1f) else Color.White.copy(alpha = 0.05f))
            .border(1.dp, if (hasError) AppTheme.accentPink else Color.Transparent, shape)
            .padding(horizontal = 12.dp, vertical = 16.dp),
    ) {
        BasicText(
            text = "@",
            style = AppTypography.appCardTitleMedium.copy(color = tagColor),
        )

        BasicTextField(
            value = viewModel.tagInput,
            onValueChange = { onTagInputChanged(it.lowercase()) },
            singleLine = true,
            textStyle = AppTypography.appCardTitleMedium.copy(color = tagColor),
            cursorBrush = SolidColor(AppTheme.cardGradientStart),
            keyboardOptions = KeyboardOptions(
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
            ),
            modifier = Modifier
                .weight(1f)
                .padding(start = 4.dp)
                .focusRequester(focusRequester),
        )

        BasicText(
            text = ".zk.money",
            style = AppTypography.appCardTitleMedium.copy(color = AppTheme.secondaryText),
        )
    }
}

// MARK: - Shared Background

/**
 * The intro/login/create-account backdrop: `surfaceDark` base with a large,
 * heavily-blurred purple→blue radial blob hanging off the upper-left corner
 * (`.blur` is a no-op below Android 12, where the blob renders unblurred —
 * the gradient stops already fade to the background color, so it degrades
 * gracefully).
 */
@Composable
private fun OnboardingBackground(content: @Composable BoxScope.() -> Unit) {
    Box(modifier = Modifier.fillMaxSize().background(AppTheme.surfaceDark)) {
        Box(
            modifier = Modifier
                .offset(x = (-249).dp, y = (-254).dp)
                .size(width = 650.dp, height = 729.dp)
                .blur(130.dp)
                .clip(RoundedCornerShape(percent = 50))
                .background(
                    Brush.radialGradient(
                        colorStops = arrayOf(
                            0f to Color(0xFF9907FF),
                            0.25f to Color(0xFF8718FF),
                            0.5f to Color(0xFF7529FF),
                            0.78f to Color(0xFF2E6DFE),
                            1f to AppTheme.background,
                        ),
                    ),
                ),
        )

        content()
    }
}

// MARK: - Claim Tag Hero (glassy @ speech bubble)

/**
 * The Figma claim-tag hero: a clear-glass speech bubble — a faintly lifted
 * translucent fill, a bright top-left edge, and a white `@` glyph in its
 * upper-left. Natural size 261.858 × 104.805 (Figma design space), drawn as
 * scaled Compose paths transcribed from the SwiftUI shapes.
 */
@Composable
private fun ClaimTagHeroView() {
    Canvas(modifier = Modifier.size(width = 261.86.dp, height = 104.81.dp)) {
        val bubble = claimTagBubblePath(size)

        // Clear glass: faint white lift so the gradient shows through.
        drawPath(bubble, Color.White.copy(alpha = 0.10f))

        // Bright top-left → faint bottom-right glass edge.
        drawPath(
            bubble,
            Brush.linearGradient(
                colors = listOf(Color.White.copy(alpha = 0.45f), Color.White.copy(alpha = 0.08f)),
                start = Offset.Zero,
                end = Offset(size.width, size.height),
            ),
            style = Stroke(width = 1.dp.toPx()),
        )

        // White `@` glyph, upper-left (Figma offset within the bubble).
        val sx = size.width / 261.858f
        val sy = size.height / 104.805f
        val atSize = Size(39.7039f * sx, 41.0611f * sy)
        translate(left = 21.7f * sx, top = 19.2f * sy) {
            drawPath(
                claimTagAtPath(atSize),
                Color.White,
                style = Stroke(
                    width = 3.2151f * sx,
                    cap = StrokeCap.Round,
                    join = StrokeJoin.Round,
                ),
            )
        }
    }
}

/**
 * Speech-bubble outline (rounded rect + bottom-right tail), transcribed from
 * the Figma vector. Coordinates are in the 261.858 × 104.805 design space and
 * scaled to fit [size].
 */
private fun claimTagBubblePath(size: Size): Path {
    val sx = size.width / 261.858f
    val sy = size.height / 104.805f
    fun x(v: Float) = v * sx
    fun y(v: Float) = v * sy

    val p = Path()
    p.moveTo(x(0f), y(9.64532f))
    p.cubicTo(x(0f), y(4.31837f), x(4.31844f), y(0f), x(9.64539f), y(0f))
    p.lineTo(x(252.212f), y(0f))
    p.cubicTo(x(257.539f), y(0f), x(261.858f), y(4.31835f), x(261.858f), y(9.64531f))
    p.lineTo(x(261.858f), y(69.6768f))
    p.cubicTo(x(261.858f), y(75.0038f), x(257.539f), y(79.3221f), x(252.212f), y(79.3221f))
    p.lineTo(x(229.638f), y(79.3221f))
    p.cubicTo(x(227.56f), y(79.3221f), x(226.028f), y(81.2634f), x(226.511f), y(83.2843f))
    p.lineTo(x(230.046f), y(98.083f))
    p.cubicTo(x(230.681f), y(100.742f), x(227.919f), y(102.93f), x(225.476f), y(101.703f))
    p.lineTo(x(182.273f), y(80.0061f))
    p.cubicTo(x(181.378f), y(79.5563f), x(180.39f), y(79.3221f), x(179.387f), y(79.3221f))
    p.lineTo(x(9.6454f), y(79.3221f))
    p.cubicTo(x(4.31844f), y(79.3221f), x(0f), y(75.0038f), x(0f), y(69.6768f))
    p.lineTo(x(0f), y(9.64532f))
    p.close()
    return p
}

/**
 * The `@` glyph as two open stroke subpaths, transcribed from the Figma
 * vector. Design space 39.7039 × 41.0611.
 */
private fun claimTagAtPath(size: Size): Path {
    val sx = size.width / 39.7039f
    val sy = size.height / 41.0611f
    fun x(v: Float) = v * sx
    fun y(v: Float) = v * sy

    val p = Path()
    // Inner hook of the "a".
    p.moveTo(x(26.2828f), y(15.4011f))
    p.cubicTo(x(24.8598f), y(13.3457f), x(22.2052f), y(11.6342f), x(19.7171f), y(11.4095f))
    p.cubicTo(x(17.2289f), y(11.1848f), x(14.627f), y(12.2333f), x(13.0959f), y(14.2083f))
    p.cubicTo(x(11.7589f), y(15.9337f), x(11.2929f), y(18.1916f), x(11.2707f), y(20.3718f))
    p.cubicTo(x(11.2457f), y(22.8933f), x(11.8116f), y(25.5118f), x(13.3816f), y(27.4868f))
    p.cubicTo(x(14.9516f), y(29.4618f), x(17.6173f), y(30.4298f), x(20.086f), y(29.9111f))
    p.cubicTo(x(25.6087f), y(28.7461f), x(25.9194f), y(23.99f), x(26.2828f), y(22.126f))
    // Outer ring + stem.
    p.moveTo(x(27.6367f), y(12.8279f))
    p.cubicTo(x(25.7994f), y(17.9314f), x(25.9667f), y(20.0779f), x(26.5436f), y(23.5202f))
    p.cubicTo(x(26.8876f), y(25.5701f), x(27.6005f), y(27.8031f), x(29.4201f), y(28.81f))
    p.cubicTo(x(31.1177f), y(29.7503f), x(33.3534f), y(29.2677f), x(34.8402f), y(28.0194f))
    p.cubicTo(x(36.327f), y(26.7712f), x(37.1675f), y(24.9044f), x(37.6307f), y(23.0182f))
    p.cubicTo(x(39.026f), y(17.3429f), x(37.2174f), y(11.0157f), x(33.1121f), y(6.86046f))
    p.cubicTo(x(29.0013f), y(2.70245f), x(22.7573f), y(0.82178f), x(17.0154f), y(1.9119f))
    p.cubicTo(x(11.2736f), y(3.00203f), x(6.1863f), y(6.99361f), x(3.66487f), y(12.2667f))
    p.cubicTo(x(1.14344f), y(17.5398f), x(1.00752f), y(23.3288f), x(2.88542f), y(28.8599f))
    p.cubicTo(x(7.03788f), y(41.0926f), x(22.7074f), y(40.438f), x(29.0318f), y(38.0719f))
    return p
}
