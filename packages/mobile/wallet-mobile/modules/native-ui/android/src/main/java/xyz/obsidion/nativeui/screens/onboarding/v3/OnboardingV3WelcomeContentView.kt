package xyz.obsidion.nativeui.screens.onboarding.v3

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.PurpleBlueGradientBackground
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.SheetSurface
import xyz.obsidion.nativeui.screens.onboarding.OnboardingPrimaryButton
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of
 * ios/Screens/OnboardingV3/Welcome/OnboardingV3WelcomeContentView.swift
 * (Figma 6987:10917 welcome; 7434:2461 create-account explainer;
 * 6986:10565 progress sheet; log-in flow 6987:10671).
 *
 * Drives the single "Get started" button: React opens the account picker when
 * `savedUsertags` is non-empty (log back in) and shows the create-account
 * explainer sheet otherwise. `phase != Idle` dims the screen and presents a
 * dark bottom sheet. When React raises `showSecurityKeyWarning` post-detect,
 * the no-backup acknowledgement sheet overlays everything (including the
 * progress sheet) before any on-chain deploy.
 */
@Composable
fun OnboardingV3WelcomeContentView(
    viewModel: OnboardingV3WelcomeViewModel,
    onLetsGo: () -> Unit = {},
    onCreateAccount: () -> Unit = {},
    onJoinWaitlist: () -> Unit = {},
    onLogIn: () -> Unit = {},
    onSelectAccount: (String) -> Unit = {},
    onTypeTagManually: () -> Unit = {},
    onSubmitTag: (String) -> Unit = {},
    onClaimTag: () -> Unit = {},
    onDismissAccountPicker: () -> Unit = {},
    onShowAllPasskeys: () -> Unit = {},
    onSecurityKeyWarningAck: () -> Unit = {},
    onSecurityKeyWarningDecline: () -> Unit = {},
) {
    val isBusy = when (viewModel.phase) {
        OnboardingV3Phase.IntroCreate,
        OnboardingV3Phase.CreatingAccount,
        OnboardingV3Phase.PreparingWallet,
        OnboardingV3Phase.LoggingIn,
        -> true
        else -> false
    }

    // Backdrop tap dismisses the interactive sheets; in-flight sheets ignore it.
    val backdropIsDismissible = when (viewModel.phase) {
        OnboardingV3Phase.ChooseAccount,
        OnboardingV3Phase.IntroCreate,
        OnboardingV3Phase.TypeTag,
        OnboardingV3Phase.NoAccountFound,
        -> true
        else -> false
    }

    Box(modifier = Modifier.fillMaxSize()) {
        PurpleBlueGradientBackground()

        // Base welcome screen.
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
                    brush = v3TitleGradient,
                ),
                modifier = Modifier.padding(top = 13.dp),
            )

            Spacer(modifier = Modifier.weight(1f))

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(24.dp),
            ) {
                if (viewModel.variant == OnboardingV3WelcomeVariant.Waitlist) {
                    BasicText(
                        text = "JOIN THE WAITLIST TO GET EARLY ACCESS",
                        style = AppTypography.appDisplay.copy(
                            fontSize = 38.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = (-0.95).sp,
                            brush = v3TitleGradient,
                            textAlign = TextAlign.Center,
                            lineHeight = 44.sp,
                        ),
                    )
                } else {
                    BasicText(
                        text = "YOU'RE ONE OF THE FIRST USERS!",
                        style = AppTypography.appDisplay.copy(
                            fontSize = 48.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = (-1.2).sp,
                            brush = v3TitleGradient,
                            textAlign = TextAlign.Center,
                            lineHeight = 54.sp,
                        ),
                    )
                }

                Image(
                    painter = painterResource(R.drawable.onboarding_v3_tag_lock),
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.width(268.dp),
                )
            }

            Spacer(modifier = Modifier.weight(1f))

            if (viewModel.variant == OnboardingV3WelcomeVariant.Waitlist) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(24.dp),
                    modifier = Modifier.widthIn(max = 354.dp),
                ) {
                    OnboardingPrimaryButton(
                        title = "Join waitlist",
                        trailingIconPath = IconShapes::shareBoxLineIconShapePath,
                        onClick = onJoinWaitlist,
                    )

                    FootnoteLink(
                        prefix = "I already have an account ",
                        emphasis = "Log in",
                        onClick = onLogIn,
                    )
                }
            } else {
                OnboardingPrimaryButton(
                    title = "Get started",
                    trailingIconPath = IconShapes::arrowRightShapePath,
                    isLoading = isBusy,
                    onClick = onLetsGo,
                    modifier = Modifier.widthIn(max = 354.dp),
                )
            }
        }

        // Error banner (welcome screen only, not while a sheet is up).
        if (viewModel.errorMessage.isNotEmpty() && viewModel.phase == OnboardingV3Phase.Idle) {
            BasicText(
                text = viewModel.errorMessage,
                style = AppTypography.appBodyMedium.copy(
                    fontFamily = AppFonts.sen,
                    color = Color(0xFFFF8080),
                    textAlign = TextAlign.Center,
                ),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(horizontal = 24.dp)
                    .padding(bottom = 140.dp)
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(8.dp))
                    .background(Color(red = 1f, green = 0.25f, blue = 0.25f).copy(alpha = 0.15f))
                    .padding(12.dp),
            )
        }

        // Phase sheets over a dimmed backdrop.
        AnimatedVisibility(
            visible = viewModel.phase != OnboardingV3Phase.Idle,
            enter = fadeIn(tween(250)),
            exit = fadeOut(tween(250)),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.75f))
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                    ) {
                        if (backdropIsDismissible) onDismissAccountPicker()
                    },
            )
        }

        AnimatedVisibility(
            visible = viewModel.phase != OnboardingV3Phase.Idle,
            enter = fadeIn(tween(250)) + slideInVertically(tween(250)) { it / 3 },
            exit = fadeOut(tween(250)) + slideOutVertically(tween(250)) { it / 3 },
            modifier = Modifier.align(Alignment.BottomCenter),
        ) {
            Box(
                modifier = Modifier
                    .padding(horizontal = 24.dp)
                    .padding(bottom = 32.dp),
            ) {
                when (viewModel.phase) {
                    OnboardingV3Phase.ChooseAccount ->
                        OnboardingV3AccountPickerSheet(
                            usertags = viewModel.savedUsertags,
                            onSelect = onSelectAccount,
                            onTypeTagManually = onTypeTagManually,
                            onShowAllPasskeys = onShowAllPasskeys,
                        )
                    OnboardingV3Phase.IntroCreate, OnboardingV3Phase.CreatingAccount ->
                        OnboardingV3IntroSheet(
                            usertag = viewModel.usertag,
                            isCreating = viewModel.phase == OnboardingV3Phase.CreatingAccount,
                            onCreateAccount = onCreateAccount,
                        )
                    OnboardingV3Phase.TypeTag ->
                        OnboardingV3TypeTagSheet(
                            onContinue = onSubmitTag,
                            onShowAllPasskeys = onShowAllPasskeys,
                        )
                    OnboardingV3Phase.NoAccountFound ->
                        OnboardingV3NoAccountFoundSheet(onClaimTag = onClaimTag)
                    else ->
                        OnboardingV3ProgressSheet(
                            phase = viewModel.phase,
                            usertag = viewModel.usertag,
                            loginUsertag = viewModel.loginUsertag,
                        )
                }
            }
        }

        // Post-detect no-backup warning: overlays the progress sheet, so it
        // is NOT gated on `phase == Idle`.
        AnimatedVisibility(
            visible = viewModel.showSecurityKeyWarning,
            enter = fadeIn(tween(250)),
            exit = fadeOut(tween(250)),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.85f))
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                    ) { onSecurityKeyWarningDecline() },
            )
        }

        AnimatedVisibility(
            visible = viewModel.showSecurityKeyWarning,
            enter = fadeIn(tween(250)) + slideInVertically(tween(250)) { it / 3 },
            exit = fadeOut(tween(250)) + slideOutVertically(tween(250)) { it / 3 },
            modifier = Modifier.align(Alignment.BottomCenter),
        ) {
            Box(
                modifier = Modifier
                    .padding(horizontal = 24.dp)
                    .padding(bottom = 32.dp),
            ) {
                SecurityKeyWarningSheet(
                    onContinue = onSecurityKeyWarningAck,
                    onCancel = onSecurityKeyWarningDecline,
                )
            }
        }
    }
}

// MARK: - Shared pieces

private val v3TitleGradient = Brush.linearGradient(
    colors = listOf(Color.White, Color(0xFFDEDEDE)),
    start = Offset(0f, Float.POSITIVE_INFINITY),
    end = Offset(Float.POSITIVE_INFINITY, 0f),
)

/**
 * Android analogue of the iOS `onboardingV3Icon` helper: the Figma-exported
 * template glyphs render through the nearest traced [IconShapes] paths.
 * Mapping (TODOs = approximations until exact traces land):
 *  - onboarding-v3-icon-key          → key2FillIconShapePath
 *  - onboarding-v3-icon-user-search  → userSearchLineIconShapePath
 *  - onboarding-v3-icon-share-box    → shareBoxLineIconShapePath
 *  - onboarding-v3-icon-chevron-right→ chevronRightIconShapePath
 *  - onboarding-v3-icon-user-follow  → solidUserIconShapePath  // TODO(asset: onboarding-v3-icon-user-follow)
 *  - onboarding-v3-icon-user-shared  → solidUserIconShapePath  // TODO(asset: onboarding-v3-icon-user-shared)
 *  - onboarding-v3-icon-install      → uploadCloudFillIconShapePath // TODO(asset: onboarding-v3-icon-install)
 *  - onboarding-v3-icon-shield-check → microDoubleCheckIconShapePath // TODO(asset: onboarding-v3-icon-shield-check)
 */
@Composable
private fun SheetHeaderIcon(iconPath: (Size) -> Path) {
    Box(
        modifier = Modifier
            .size(64.dp)
            .clip(CircleShape)
            .background(AppTheme.purpleCyanGradient),
        contentAlignment = Alignment.Center,
    ) {
        IconShape(path = iconPath, tint = Color.White, modifier = Modifier.size(30.dp))
    }
}

@Composable
private fun SheetTitle(text: String, modifier: Modifier = Modifier) {
    BasicText(
        text = text,
        style = AppTypography.appTitleMedium.copy(
            fontWeight = FontWeight.Bold,
            letterSpacing = 0.3.sp,
            brush = v3TitleGradient,
            textAlign = TextAlign.Center,
        ),
        modifier = modifier,
    )
}

/** "Can't find your account? Show passkeys" / "…Log in" footnote button. */
@Composable
private fun FootnoteLink(prefix: String, emphasis: String, onClick: () -> Unit) {
    BasicText(
        text = buildAnnotatedString {
            withStyle(SpanStyle(color = AppTheme.secondaryText)) { append(prefix) }
            withStyle(SpanStyle(color = Color.White, fontWeight = FontWeight.Bold)) {
                append(emphasis)
            }
        },
        style = AppTypography.appCaption.copy(
            fontFamily = AppFonts.sen,
            textAlign = TextAlign.Center,
        ),
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 44.dp)
            .scaleClickable { onClick() }
            .padding(vertical = 14.dp),
    )
}

/** Tappable translucent list row with a trailing chevron. */
@Composable
private fun PickerRow(
    onClick: () -> Unit,
    content: @Composable () -> Unit,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 48.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(Color.White.copy(alpha = 0.05f))
            .scaleClickable { onClick() }
            .padding(12.dp),
    ) {
        content()
        Spacer(modifier = Modifier.weight(1f))
        // Chevron is tall + narrow (≈6×10), sized by height like iOS.
        IconShape(
            path = IconShapes::chevronRightIconShapePath,
            tint = AppTheme.secondaryText,
            modifier = Modifier.size(width = 6.dp, height = 10.dp),
        )
    }
}

// MARK: - Progress bottom sheet

@Composable
private fun OnboardingV3ProgressSheet(
    phase: OnboardingV3Phase,
    usertag: String = "",
    loginUsertag: String = "",
) {
    // The tag to append under "You're almost in", per phase. Empty hides the
    // second line (e.g. show-all-passkeys log-in).
    val displayedUsertag = when (phase) {
        OnboardingV3Phase.PreparingWallet -> usertag
        OnboardingV3Phase.LoggingIn -> loginUsertag
        else -> ""
    }

    val rows = when (phase) {
        OnboardingV3Phase.LoggingIn -> listOf(
            "Account found" to ProgressRowState.Done,
            "Preparing your wallet" to ProgressRowState.Active,
        )
        else -> listOf(
            "Account created" to ProgressRowState.Done,
            "Preparing your wallet" to ProgressRowState.Active,
        )
    }

    SheetSurface {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(24.dp),
            modifier = Modifier.padding(24.dp),
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                SheetHeaderIcon(iconPath = IconShapes::key2FillIconShapePath)

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    SheetTitle(text = "You're almost in")
                    if (displayedUsertag.isNotEmpty()) {
                        SheetTitle(text = "@$displayedUsertag")
                    }
                }
            }

            Column(
                verticalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                rows.forEach { (label, state) -> ProgressRow(label = label, state = state) }
            }
        }
    }
}

private enum class ProgressRowState { Pending, Active, Done }

@Composable
private fun ProgressRow(label: String, state: ProgressRowState) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 48.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(Color.White.copy(alpha = 0.05f))
            .padding(12.dp),
    ) {
        BasicText(
            text = label,
            style = AppTypography.appCardTitleMedium.copy(
                color = when (state) {
                    ProgressRowState.Done -> Color(0xFF56E79D)
                    ProgressRowState.Pending -> Color.White.copy(alpha = 0.5f)
                    ProgressRowState.Active -> Color.White
                },
            ),
        )

        Spacer(modifier = Modifier.weight(1f))

        when (state) {
            ProgressRowState.Done ->
                // TODO(asset: onboarding-v3-icon-shield-check) — the traced
                // double-check glyph stands in for the shield-check.
                IconShape(
                    path = IconShapes::microDoubleCheckIconShapePath,
                    tint = Color(0xFF56E79D),
                    modifier = Modifier.size(20.dp),
                )
            ProgressRowState.Active ->
                RotatingSpinnerIcon(size = 16.dp, color = Color.White)
            ProgressRowState.Pending ->
                IconShape(
                    path = IconShapes::chevronRightIconShapePath,
                    tint = Color.White.copy(alpha = 0.4f),
                    modifier = Modifier.size(width = 7.dp, height = 12.dp),
                )
        }
    }
}

// MARK: - Account picker bottom sheet

/**
 * "Pick an account to continue" sheet — one row per saved usertag, newest
 * first, then an "or" divider, a "Type @tag manually" row, and the
 * show-all-passkeys footer escape hatch.
 */
@Composable
private fun OnboardingV3AccountPickerSheet(
    usertags: List<String>,
    onSelect: (String) -> Unit,
    onTypeTagManually: () -> Unit,
    onShowAllPasskeys: () -> Unit,
) {
    SheetSurface {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(24.dp),
            modifier = Modifier.padding(24.dp),
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                SheetHeaderIcon(iconPath = IconShapes::userSearchLineIconShapePath)
                SheetTitle(text = "Pick an account to continue")
            }

            Column(
                verticalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                usertags.forEach { tag ->
                    PickerRow(onClick = { onSelect(tag) }) {
                        BasicText(
                            text = buildAnnotatedString {
                                append("@$tag")
                                withStyle(SpanStyle(color = AppTheme.secondaryText)) {
                                    append(".zk.money")
                                }
                            },
                            style = AppTypography.appSectionHeadMedium.copy(
                                letterSpacing = 0.3.sp,
                                brush = v3TitleGradient,
                            ),
                        )
                    }
                }

                OrDivider()

                PickerRow(onClick = onTypeTagManually) {
                    BasicText(
                        text = "Type @tag manually",
                        style = AppTypography.appSectionHeadMedium.copy(
                            letterSpacing = 0.3.sp,
                            brush = v3TitleGradient,
                        ),
                    )
                }

                FootnoteLink(
                    prefix = "Can't find your account? ",
                    emphasis = "Show passkeys",
                    onClick = onShowAllPasskeys,
                )
            }
        }
    }
}

@Composable
private fun OrDivider() {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(24.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(Modifier.weight(1f).height(1.dp).background(Color.White.copy(alpha = 0.1f)))
        BasicText(
            text = "or",
            style = AppTypography.appBodyMedium.copy(
                fontFamily = AppFonts.sen,
                color = AppTheme.secondaryText,
            ),
        )
        Box(Modifier.weight(1f).height(1.dp).background(Color.White.copy(alpha = 0.1f)))
    }
}

// MARK: - Create-account explainer bottom sheet

/**
 * "Welcome @<tag>" sheet shown after "Get started" on a fresh install, BEFORE
 * the platform passkey system sheet. Once creation is in flight ([isCreating])
 * the button shows a spinner while the system sheet comes up on top.
 */
@Composable
private fun OnboardingV3IntroSheet(
    usertag: String,
    isCreating: Boolean,
    onCreateAccount: () -> Unit,
) {
    SheetSurface {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(24.dp),
            modifier = Modifier.padding(24.dp),
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                // TODO(asset: onboarding-v3-icon-user-follow) — solid user stands in.
                SheetHeaderIcon(iconPath = IconShapes::solidUserIconShapePath)
                SheetTitle(text = "Welcome\n@$usertag")
            }

            Column(
                verticalArrangement = Arrangement.spacedBy(16.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(Color.White.copy(alpha = 0.05f))
                    .padding(12.dp),
            ) {
                InfoRow(
                    iconPath = IconShapes::key2FillIconShapePath,
                    text = "Create your account with passkeys.",
                )
                // TODO(asset: onboarding-v3-icon-install) — upload-cloud stands in.
                InfoRow(
                    iconPath = IconShapes::uploadCloudFillIconShapePath,
                    text = "Backed up automatically via iCloud. Nothing to write down or remember.",
                )
            }

            OnboardingPrimaryButton(
                title = "Create account",
                isLoading = isCreating,
                onClick = onCreateAccount,
            )
        }
    }
}

@Composable
private fun InfoRow(iconPath: (Size) -> Path, text: String) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier.padding(vertical = 4.dp),
    ) {
        IconShape(path = iconPath, tint = Color.White, modifier = Modifier.size(20.dp))

        BasicText(
            text = text,
            style = AppTypography.appCaptionMedium.copy(
                fontFamily = AppFonts.sen,
                color = AppTheme.primaryText,
            ),
            modifier = Modifier.weight(1f),
        )
    }
}

// MARK: - Manual @tag entry bottom sheet

/**
 * "Search account by typing your @tag" sheet — manual log-in for an account
 * missing from the saved picker list. The "@" prefix and ".zk.money" suffix
 * are fixed affixes; "Continue" stays disabled until something is entered.
 */
@Composable
private fun OnboardingV3TypeTagSheet(
    onContinue: (String) -> Unit,
    onShowAllPasskeys: () -> Unit,
) {
    var tag by remember { mutableStateOf("") }
    val focusRequester = remember { FocusRequester() }

    // Tolerate a leading "@" the user types despite the fixed prefix.
    val trimmedTag = tag.trim().removePrefix("@")

    fun submit() {
        if (trimmedTag.isNotEmpty()) onContinue(trimmedTag)
    }

    // Delay focus past the sheet's present transition (0.25s) — requesting it
    // mid-animation drops the request and the keyboard never raises.
    LaunchedEffect(Unit) {
        delay(300)
        runCatching { focusRequester.requestFocus() }
    }

    SheetSurface {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(24.dp),
            modifier = Modifier.padding(24.dp),
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                SheetHeaderIcon(iconPath = IconShapes::userSearchLineIconShapePath)
                SheetTitle(
                    text = "Search account by typing your @tag",
                    modifier = Modifier.widthIn(max = 250.dp),
                )
            }

            Column(
                verticalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                BasicText(
                    text = "Your tag",
                    style = AppTypography.appCaptionMedium.copy(
                        fontFamily = AppFonts.sen,
                        color = AppTheme.secondaryText,
                    ),
                )

                val fieldStyle = AppTypography.appBodyMedium.copy(fontFamily = AppFonts.sen)
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(Color.White.copy(alpha = 0.05f))
                        .padding(12.dp),
                ) {
                    BasicText(
                        text = "@",
                        style = fieldStyle.copy(color = AppTheme.primaryText),
                    )
                    BasicTextField(
                        value = tag,
                        onValueChange = { tag = it },
                        singleLine = true,
                        textStyle = fieldStyle.copy(color = AppTheme.primaryText),
                        cursorBrush = SolidColor(AppTheme.primaryText),
                        keyboardOptions = KeyboardOptions(
                            capitalization = KeyboardCapitalization.None,
                            autoCorrectEnabled = false,
                            imeAction = ImeAction.Go,
                        ),
                        keyboardActions = KeyboardActions(onGo = { submit() }),
                        modifier = Modifier
                            .weight(1f)
                            .padding(end = 4.dp)
                            .focusRequester(focusRequester),
                    )
                    BasicText(
                        text = ".zk.money",
                        style = fieldStyle.copy(color = AppTheme.secondaryText),
                    )
                }
            }

            OnboardingPrimaryButton(
                title = "Continue",
                isDisabled = trimmedTag.isEmpty(),
                onClick = { submit() },
            )

            FootnoteLink(
                prefix = "Can't find your account? ",
                emphasis = "Show passkeys",
                onClick = onShowAllPasskeys,
            )
        }
    }
}

// MARK: - No-account-found bottom sheet

/**
 * "No account found" sheet — shown when a manually-typed @tag has no passkey
 * on this device. "Claim your tag" starts account creation.
 */
@Composable
private fun OnboardingV3NoAccountFoundSheet(onClaimTag: () -> Unit) {
    SheetSurface {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(24.dp),
            modifier = Modifier.padding(24.dp),
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                // TODO(asset: onboarding-v3-icon-user-shared) — solid user stands in.
                SheetHeaderIcon(iconPath = IconShapes::solidUserIconShapePath)
                SheetTitle(text = "No account found")

                BasicText(
                    text = "We couldn't find a saved account on this device.",
                    style = AppTypography.appCardTitleMedium.copy(
                        color = AppTheme.secondaryText,
                        textAlign = TextAlign.Center,
                    ),
                )
            }

            OnboardingPrimaryButton(
                title = "Claim your tag",
                trailingIconPath = IconShapes::shareBoxLineIconShapePath,
                onClick = onClaimTag,
            )
        }
    }
}

// MARK: - Security-key device-bound warning sheet

/**
 * Acknowledgement-gated warning shown before committing a security-key-rooted
 * wallet: the key is the ONLY key (no cloud backup), so losing it loses the
 * funds. The user must explicitly tap "I understand, continue" to proceed —
 * tapping the backdrop or "Cancel" aborts.
 */
@Composable
private fun SecurityKeyWarningSheet(
    onContinue: () -> Unit,
    onCancel: () -> Unit,
) {
    SheetSurface {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(24.dp),
            modifier = Modifier.padding(24.dp),
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.padding(top = 12.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(64.dp)
                        .clip(CircleShape)
                        .background(AppTheme.purpleCyanGradient),
                    contentAlignment = Alignment.Center,
                ) {
                    // TODO(sf-symbol: exclamationmark.shield.fill) — "!" glyph stands in.
                    SFSymbol(
                        name = "exclamationmark.circle.fill",
                        tint = Color.White,
                        fontSize = 26.sp,
                    )
                }

                BasicText(
                    text = "Your security key is the only key",
                    style = AppTypography.appTitleMedium.copy(
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 0.3.sp,
                        color = Color.White,
                        textAlign = TextAlign.Center,
                    ),
                )

                BasicText(
                    text = "There is no backup and no way to recover this wallet without your security key. If you lose it, these funds are gone forever.",
                    style = AppTypography.appBodyMedium.copy(
                        fontFamily = AppFonts.sen,
                        color = AppTheme.secondaryText,
                        textAlign = TextAlign.Center,
                    ),
                )
            }

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                OnboardingPrimaryButton(
                    title = "I understand, continue",
                    onClick = onContinue,
                )

                BasicText(
                    text = "Cancel",
                    style = AppTypography.appCardTitleMedium.copy(
                        color = AppTheme.secondaryText,
                        textAlign = TextAlign.Center,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .defaultMinSize(minHeight = 44.dp)
                        .scaleClickable { onCancel() }
                        .padding(vertical = 12.dp),
                )
            }
        }
    }
}
