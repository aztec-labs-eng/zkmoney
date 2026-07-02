package xyz.obsidion.nativeui.screens.onboarding

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.R
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of
 * ios/Screens/Onboarding/AccountCreation/AccountCreationContentView.swift
 * (which colocates its ViewModel — mirrored here 1:1).
 */
class AccountCreationViewModel {
    var isCreating by mutableStateOf(false)
    var status by mutableStateOf("")
    var progress by mutableStateOf(0.0)
    var error by mutableStateOf("")
}

@Composable
fun AccountCreationContentView(
    viewModel: AccountCreationViewModel,
    onCreateTap: () -> Unit = {},
) {
    Box(modifier = Modifier.fillMaxSize().background(AppTheme.backgroundGradient)) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.fillMaxSize(),
        ) {
            Spacer(modifier = Modifier.weight(1f))

            // Logo / illustration area.
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(24.dp),
            ) {
                // TODO(sf-symbol: shield.checkered) — no Android vector;
                // the shared error-state shield asset stands in.
                Image(
                    painter = painterResource(R.drawable.error_state_shield),
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(64.dp),
                )

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    BasicText(
                        text = "zk.money",
                        style = AppTypography.appDisplay.copy(
                            fontFamily = AppFonts.sen,
                            fontSize = 36.sp,
                            fontWeight = FontWeight.Bold,
                            brush = AppTheme.purpleCyanGradient,
                        ),
                    )

                    BasicText(
                        text = "Private by default",
                        style = AppTypography.appCardTitleMedium.copy(color = AppTheme.secondaryText),
                    )
                }
            }

            Spacer(modifier = Modifier.weight(1f))

            // Status area.
            when {
                viewModel.isCreating -> {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(16.dp),
                        modifier = Modifier.padding(bottom = 40.dp),
                    ) {
                        RotatingSpinnerIcon(size = 32.dp, color = AppTheme.purpleAccent)

                        BasicText(
                            text = viewModel.status,
                            style = AppTypography.appBodyMedium.copy(
                                color = AppTheme.secondaryText,
                                textAlign = TextAlign.Center,
                            ),
                            modifier = Modifier.padding(horizontal = 32.dp),
                        )
                    }
                }
                viewModel.error.isNotEmpty() -> {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                        modifier = Modifier.padding(bottom = 40.dp),
                    ) {
                        BasicText(
                            text = viewModel.error,
                            style = AppTypography.appBodyMedium.copy(
                                color = Color.Red,
                                textAlign = TextAlign.Center,
                            ),
                            modifier = Modifier.padding(horizontal = 32.dp),
                        )

                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 24.dp)
                                .clip(RoundedCornerShape(16.dp))
                                .background(AppTheme.purpleCyanGradient)
                                .scaleClickable { onCreateTap() }
                                .padding(vertical = 16.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            BasicText(
                                text = "Try Again",
                                style = AppTypography.appCardTitle.copy(color = Color.White),
                            )
                        }
                    }
                }
                else -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 24.dp)
                            .padding(bottom = 40.dp)
                            .clip(RoundedCornerShape(16.dp))
                            .background(AppTheme.purpleCyanGradient)
                            .scaleClickable { onCreateTap() }
                            .padding(vertical = 18.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        BasicText(
                            text = "Create Wallet",
                            style = AppTypography.appSectionHead.copy(color = Color.White),
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(80.dp))
        }
    }
}
