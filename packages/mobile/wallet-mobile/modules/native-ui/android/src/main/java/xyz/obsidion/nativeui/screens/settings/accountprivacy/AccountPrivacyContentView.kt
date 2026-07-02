package xyz.obsidion.nativeui.screens.settings.accountprivacy

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AvatarHeaderView
import xyz.obsidion.nativeui.components.GradientToggle
import xyz.obsidion.nativeui.components.PencilIcon
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.components.SettingsRow
import xyz.obsidion.nativeui.components.StatusPill
import xyz.obsidion.nativeui.screens.profile.GlassRowCard
import xyz.obsidion.nativeui.screens.profile.TitledGlassRowCard
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.RowChevron
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Settings/AccountPrivacy/AccountPrivacyContentView.swift
 * (ViewModel + content, matching the Swift file layout).
 */

class AccountPrivacyViewModel {
    var visible by mutableStateOf(false)
    var tag by mutableStateOf<String?>(null)
    var emailMasked by mutableStateOf<String?>(null)
    var zkPassportState by mutableStateOf("unverified")
    var xAccountState by mutableStateOf("unlinked")
    var xHandle by mutableStateOf<String?>(null)
    var discoverable by mutableStateOf(false)
}

@Composable
fun AccountPrivacyContentView(
    viewModel: AccountPrivacyViewModel,
    onBack: (() -> Unit)? = null,
    onEditAvatar: (() -> Unit)? = null,
    onEditTag: (() -> Unit)? = null,
    onEditEmail: (() -> Unit)? = null,
    onZkPassportTap: (() -> Unit)? = null,
    onLinkXAccount: (() -> Unit)? = null,
    onUnlinkXAccount: (() -> Unit)? = null,
    onDiscoverabilityToggle: ((Boolean) -> Unit)? = null,
) {
    if (!viewModel.visible) return

    Box(modifier = Modifier.fillMaxSize()) {
        AuroraBackground()

        // Same pattern as Profile and Security screens: 32dp column gap +
        // 24dp horizontal padding.
        Column(
            verticalArrangement = Arrangement.spacedBy(32.dp),
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                ScreenNavBar(
                    title = "Account & Privacy",
                    onLeading = { onBack?.invoke() },
                    modifier = Modifier.padding(top = 8.dp),
                )
                AvatarHeaderView(
                    tag = viewModel.tag,
                    showNameAndTag = false,
                    showEditButton = true,
                    onEditAvatarTap = { onEditAvatar?.invoke() },
                )
            }

            ProfileSection(viewModel, onEditTag, onEditEmail, onZkPassportTap)
            PrivacySection(viewModel, onDiscoverabilityToggle)
            SocialsSection(viewModel, onLinkXAccount, onUnlinkXAccount)
            PreferencesSection()

            Spacer(modifier = Modifier.height(100.dp))
        }
    }
}

// MARK: - Sections

@Composable
private fun ProfileSection(
    viewModel: AccountPrivacyViewModel,
    onEditTag: (() -> Unit)?,
    onEditEmail: (() -> Unit)?,
    onZkPassportTap: (() -> Unit)?,
) {
    TitledGlassRowCard(title = "Profile", horizontalPadding = 16, verticalPadding = 12) {
        SettingsRow(
            label = "zk.money tag",
            labelSize = 14,
            onTap = if (viewModel.tag != null) ({ onEditTag?.invoke() }) else null,
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val tag = viewModel.tag
                if (tag != null) {
                    BasicText(
                        text = "@$tag",
                        style = inter14Medium.copy(color = AppTheme.secondaryText),
                    )
                }
                PencilIcon()
            }
        }

        SettingsRow(
            label = "Email",
            labelSize = 14,
            onTap = { onEditEmail?.invoke() },
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val email = viewModel.emailMasked
                if (!email.isNullOrEmpty()) {
                    BasicText(
                        text = email,
                        style = inter14Medium.copy(color = AppTheme.secondaryText),
                    )
                }
                PencilIcon()
            }
        }

        SettingsRow(
            label = "ZKPassport Verification",
            labelSize = 14,
            onTap = { onZkPassportTap?.invoke() },
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (viewModel.zkPassportState == "verified") {
                    StatusPill(
                        label = "Verified",
                        icon = "checkmark.seal.fill",
                        iconColor = AppTheme.accentGold,
                    )
                } else {
                    StatusPill(label = "Unverified", labelColor = AppTheme.accentPink)
                    RowChevron()
                }
            }
        }
    }
}

@Composable
private fun PrivacySection(
    viewModel: AccountPrivacyViewModel,
    onDiscoverabilityToggle: ((Boolean) -> Unit)?,
) {
    TitledGlassRowCard(title = "Privacy", horizontalPadding = 12, verticalPadding = 12) {
        SettingsRow(label = "Allow profile discoverability", labelSize = 14) {
            GradientToggle(
                isOn = viewModel.discoverable,
                onToggle = { newValue -> onDiscoverabilityToggle?.invoke(newValue) },
            )
        }
    }
}

@Composable
private fun SocialsSection(
    viewModel: AccountPrivacyViewModel,
    onLinkXAccount: (() -> Unit)?,
    onUnlinkXAccount: (() -> Unit)?,
) {
    TitledGlassRowCard(title = "Socials", horizontalPadding = 12, verticalPadding = 12) {
        SettingsRow(label = "X Account", labelSize = 14) {
            if (viewModel.xAccountState == "linked") {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.scaleClickable { onUnlinkXAccount?.invoke() },
                ) {
                    BasicText(
                        text = "Linked",
                        style = sen12SemiBold.copy(color = Color(0xFF3DDC84)),
                    )
                    IconShape(
                        path = IconShapes::linkIconShapePath,
                        tint = Color(0xFF3DDC84),
                        modifier = Modifier.size(12.dp),
                    )
                }
            } else {
                Box(
                    modifier = Modifier
                        .height(24.dp)
                        .clip(CircleShape)
                        .background(AppTheme.purpleCyanGradient)
                        .scaleClickable { onLinkXAccount?.invoke() }
                        .padding(horizontal = 12.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText(
                        text = "Link Account",
                        style = sen12SemiBold.copy(color = Color.White),
                    )
                }
            }
        }
    }
}

@Composable
private fun PreferencesSection() {
    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.graphicsLayer { alpha = 0.5f },
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(start = 4.dp),
        ) {
            BasicText(
                text = "Preferences",
                style = TextStyle(
                    fontFamily = AppFonts.inter,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    color = AppTheme.secondaryText,
                ),
            )
            IconShape(
                path = IconShapes::miniLockClosedIconShapePath,
                tint = AppTheme.secondaryText,
                modifier = Modifier.size(width = 10.dp, height = 12.dp),
            )
        }

        GlassRowCard(horizontalPadding = 16, verticalPadding = 12) {
            SettingsRow(label = "Language", labelSize = 14) {
                BasicText(
                    text = "ENG",
                    style = inter14Medium.copy(color = AppTheme.secondaryText),
                )
            }
            SettingsRow(label = "Currency", labelSize = 14) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // TODO(asset: flag-us) — the iOS imageset has no PNG to
                    // copy; render a placeholder circle until the flag asset
                    // is bundled for Android.
                    Box(
                        modifier = Modifier
                            .size(20.dp)
                            .clip(CircleShape)
                            .background(Color.White.copy(alpha = 0.2f)),
                        contentAlignment = Alignment.Center,
                    ) {
                        BasicText(
                            text = "US",
                            style = TextStyle(
                                fontFamily = AppFonts.inter,
                                fontSize = 8.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = Color.White,
                            ),
                        )
                    }
                    BasicText(
                        text = "USD",
                        style = inter14Medium.copy(color = AppTheme.secondaryText),
                    )
                }
            }
            SettingsRow(label = "Theme", labelSize = 14) {
                BasicText(
                    text = "Dark",
                    style = inter14Medium.copy(color = AppTheme.secondaryText),
                )
            }
        }
    }
}

// MARK: - Text styles

private val inter14Medium = TextStyle(
    fontFamily = AppFonts.inter,
    fontSize = 14.sp,
    fontWeight = FontWeight.Medium,
)

private val sen12SemiBold = TextStyle(
    fontFamily = AppFonts.sen,
    fontSize = 12.sp,
    fontWeight = FontWeight.SemiBold,
)
