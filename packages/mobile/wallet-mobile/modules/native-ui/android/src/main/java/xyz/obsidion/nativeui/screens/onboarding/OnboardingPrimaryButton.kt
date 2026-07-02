package xyz.obsidion.nativeui.screens.onboarding

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.components.PrimaryButtonStyle
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Onboarding-local extension of the shared PrimaryGradientButton
 * (components/Buttons.kt) mirroring the FULL iOS
 * ios/Components/Buttons/PrimaryGradientButton.swift API surface — the iOS
 * onboarding screens use `isLoading`, `trailingIcon` and `trailingAsset`,
 * which the existing Android component doesn't expose (and shared files must
 * not be modified by this port). Visuals are identical: 56dp capsule,
 * 18sp Sen semibold white label, gradient / dark styles, opaque faint
 * disabled rendering, spinner replacing the label while loading.
 *
 * [trailingIconPath] is the Android analogue of both `trailingIcon` (SF
 * Symbol) and `trailingAsset` (Figma template asset): pass an [IconShape]
 * path builder from `IconShapes` (e.g. `IconShapes::arrowRightShapePath`).
 */
@Composable
fun OnboardingPrimaryButton(
    title: String,
    modifier: Modifier = Modifier,
    style: PrimaryButtonStyle = PrimaryButtonStyle.Gradient,
    trailingIconPath: ((Size) -> Path)? = null,
    isLoading: Boolean = false,
    isDisabled: Boolean = false,
    onClick: () -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    val shape = CircleShape
    val enabled = !isLoading && !isDisabled
    val labelColor = if (isDisabled) Color.White.copy(alpha = 0.5f) else Color.White

    var base = modifier
        .fillMaxWidth()
        .height(56.dp)
        .clip(shape)

    base = when (style) {
        PrimaryButtonStyle.Gradient ->
            if (isDisabled) {
                // Same hue as the enabled gradient at ~30% strength, composited
                // over a solid dark base so the capsule stays opaque (see the
                // iOS comment about transparent bottom bars).
                base
                    .background(Color(0xFF1A1A1A))
                    .background(AppTheme.purpleCyanGradient, alpha = 0.3f)
            } else {
                base.background(AppTheme.purpleCyanGradient)
            }
        PrimaryButtonStyle.Dark ->
            base
                .background(Color(0xFF1A1A1A))
                .border(1.dp, Color(0xFF2A2A2A), shape)
    }

    Box(
        modifier = base.clickable(
            interactionSource = interactionSource,
            indication = null,
            enabled = enabled,
            onClick = onClick,
        ),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.alpha(if (isLoading) 0f else 1f),
        ) {
            BasicText(
                text = title,
                style = AppTypography.appSectionHead.copy(color = labelColor),
            )
            if (trailingIconPath != null) {
                IconShape(
                    path = trailingIconPath,
                    tint = labelColor,
                    modifier = Modifier.size(16.dp),
                )
            }
        }

        if (isLoading) {
            RotatingSpinnerIcon(size = 20.dp, color = Color.White)
        }
    }
}
