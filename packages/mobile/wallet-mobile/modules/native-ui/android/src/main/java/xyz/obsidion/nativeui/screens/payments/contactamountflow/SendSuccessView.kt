package xyz.obsidion.nativeui.screens.payments.contactamountflow

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Screens/Payments/ContactAmountFlow/SendSuccessView.swift.
 *
 * Success screen shown after a Send transaction confirms or a request is
 * recorded. Auto-dismisses after [autoDismissSeconds]; the CTA also shows the
 * live countdown.
 * Asset mapping: iOS imageset "home-empty-coins" → R.drawable.home_empty_coins.
 */
@Composable
fun SendSuccessView(
    title: String = "Funds sent!",
    subtitle: String = "Transaction complete, the funds should arrive in seconds",
    autoDismissSeconds: Int = 5,
    onDone: () -> Unit = {},
) {
    var remaining by remember { mutableIntStateOf(autoDismissSeconds) }
    val currentOnDone by rememberUpdatedState(onDone)

    LaunchedEffect(Unit) {
        while (remaining > 0) {
            delay(1000)
            remaining -= 1
            if (remaining == 0) currentOnDone()
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        AuroraBackground()

        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .fillMaxSize()
                .padding(top = 100.dp, bottom = 24.dp)
                .navigationBarsPadding(),
        ) {
            Spacer(modifier = Modifier.weight(1f))

            Column(
                verticalArrangement = Arrangement.spacedBy(32.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Image(
                    painter = painterResource(R.drawable.home_empty_coins),
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(width = 201.dp, height = 207.dp),
                )

                Column(
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    BasicText(
                        text = title,
                        style = AppTypography.appDisplay.copy(
                            letterSpacing = 0.3.sp,
                            textAlign = TextAlign.Center,
                            brush = Brush.linearGradient(
                                colors = listOf(Color.White, Color(0xFFDEDEDE)),
                                start = Offset.Zero,
                                end = Offset(Float.POSITIVE_INFINITY, Float.POSITIVE_INFINITY),
                            ),
                        ),
                    )

                    BasicText(
                        text = subtitle,
                        style = TextStyle(
                            fontFamily = AppFonts.inter,
                            fontSize = 16.sp,
                            color = AppTheme.secondaryText,
                            textAlign = TextAlign.Center,
                        ),
                        modifier = Modifier.widthIn(max = 282.dp),
                    )
                }
            }

            Spacer(modifier = Modifier.weight(1f))

            PrimaryGradientButton(
                title = "Done (${remaining}s)",
                onClick = onDone,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp),
            )
        }
    }
}
