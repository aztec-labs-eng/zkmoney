package xyz.obsidion.nativeui.screens.payments.receivefrometh

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.SheetDragHandle
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/ReceiveFromEth/OneTimeAddressWarningSheet.swift.
 *
 * First-tap warning sheet for the Receive-from-an-Ethereum-address flow
 * (Figma node 7458:8078). Presented over Screen A the first time the user
 * taps Copy / Share / Connect, reminding them the address is single-use
 * before the action proceeds.
 *
 * Content only — the host presents it via [xyz.obsidion.nativeui.components.FloatingSheet],
 * which draws the sheet-surface card + scrim + swipe-to-dismiss. The content
 * hugs its height and draws only its own floating drag handle.
 */
@Composable
fun OneTimeAddressWarningSheet(
    onGotIt: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier.fillMaxWidth()) {
        Column(
            verticalArrangement = Arrangement.spacedBy(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .fillMaxWidth()
                .padding(24.dp),
        ) {
            Column(
                verticalArrangement = Arrangement.spacedBy(12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(
                    modifier = Modifier
                        .size(64.dp)
                        .clip(CircleShape)
                        .background(AppTheme.purpleCyanGradient),
                    contentAlignment = Alignment.Center,
                ) {
                    // TODO(svg-asset: icon-alert-line) — glyph placeholder.
                    BasicText(
                        text = "!",
                        style = TextStyle(
                            fontSize = 26.sp,
                            fontWeight = FontWeight.Bold,
                            color = Color.White,
                        ),
                    )
                }

                BasicText(
                    text = "This is a unique\none-time address",
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 24.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 0.3.sp,
                        textAlign = TextAlign.Center,
                        brush = AppTheme.titleTextGradient,
                    ),
                )
            }

            OneTimeAddressInfoCard()

            Box(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(AppTheme.purpleCyanGradient)
                    .scaleClickable { onGotIt() }
                    .padding(horizontal = 58.dp, vertical = 12.dp),
            ) {
                BasicText(
                    text = "Got it!",
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Color.White,
                    ),
                )
            }
        }

        SheetDragHandle(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .padding(top = 8.dp),
        )
    }
}
