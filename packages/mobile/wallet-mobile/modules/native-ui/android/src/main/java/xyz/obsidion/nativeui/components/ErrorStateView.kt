package xyz.obsidion.nativeui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Reusable full-screen error surface mirroring
 * ios/Components/ErrorState/ErrorStateView.swift (Figma 3536:6648).
 * When [onDismiss] is null the top-trailing close affordance is hidden.
 */
@Composable
fun ErrorStateView(
    primaryText: String,
    secondaryText: String,
    buttonLabel: String,
    onAction: () -> Unit,
    onDismiss: (() -> Unit)? = null,
) {
    Box(modifier = Modifier.fillMaxSize()) {
        RadialPurpleBackground()

        Column(
            modifier = Modifier.fillMaxSize(),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Spacer(modifier = Modifier.weight(1f))

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(32.dp),
                modifier = Modifier.padding(horizontal = 24.dp),
            ) {
                Image(
                    painter = painterResource(R.drawable.error_state_shield),
                    contentDescription = null,
                    modifier = Modifier.width(189.dp),
                )

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    BasicText(
                        text = primaryText,
                        style = AppTypography.appDisplay.copy(
                            brush = AppTheme.titleTextGradient,
                            textAlign = TextAlign.Center,
                            letterSpacing = 0.3.sp,
                        ),
                        modifier = Modifier.widthIn(max = 280.dp),
                    )

                    if (secondaryText.isNotEmpty()) {
                        BasicText(
                            text = secondaryText,
                            style = AppTypography.appCardTitle.copy(
                                fontWeight = FontWeight.Normal,
                                color = AppTheme.secondaryText,
                                textAlign = TextAlign.Center,
                            ),
                            modifier = Modifier.widthIn(max = 282.dp),
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.weight(1f))

            PrimaryGradientButton(
                title = buttonLabel,
                onClick = onAction,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 0.dp)
                    .padding(bottom = 40.dp),
            )
        }

        if (onDismiss != null) {
            GlassCircleButton(
                onClick = onDismiss,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(top = 16.dp, end = 16.dp),
            ) {
                BasicText(
                    text = "✕",
                    style = AppTypography.appBodySemibold.copy(color = Color.White),
                )
            }
        }
    }
}
