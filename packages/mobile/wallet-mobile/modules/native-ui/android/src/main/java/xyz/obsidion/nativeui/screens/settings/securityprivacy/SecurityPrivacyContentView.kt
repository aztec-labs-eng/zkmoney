package xyz.obsidion.nativeui.screens.settings.securityprivacy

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
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.GradientToggle
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.components.SettingsRow
import xyz.obsidion.nativeui.components.WarningDot
import xyz.obsidion.nativeui.screens.profile.TitledGlassRowCard
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.IconCircleChrome
import xyz.obsidion.nativeui.theme.RowChevron

/**
 * Kotlin port of ios/Screens/Settings/SecurityPrivacy/SecurityPrivacyContentView.swift
 * (SecurityLevelValue + ViewModel + content, matching the Swift file layout).
 */

enum class SecurityLevelValue(val rawValue: String) {
    Low("low"),
    Medium("medium"),
    High("high"),
    Unknown("unknown");

    val displayLabel: String
        get() = when (this) {
            Low -> "Low"
            Medium -> "Medium"
            High -> "High"
            Unknown -> "—"
        }

    val displayColor: Color
        get() = when (this) {
            Low -> Color(0xFFFF6B6B)
            Medium -> Color(0xFFF5C518)
            High -> Color(0xFF3DDC84)
            Unknown -> Color.White.copy(alpha = 0.5f)
        }

    /** Number of bars (out of 3) that should appear "filled". */
    val filledBars: Int
        get() = when (this) {
            Low -> 1
            Medium -> 2
            High -> 3
            Unknown -> 0
        }

    companion object {
        fun from(raw: String?): SecurityLevelValue = when (raw) {
            "low" -> Low
            "medium" -> Medium
            "high" -> High
            else -> Unknown
        }
    }
}

class SecurityPrivacyViewModel {
    var visible by mutableStateOf(false)
    var level by mutableStateOf(SecurityLevelValue.Unknown)
    var authenticationItems by mutableStateOf<List<SecurityItemData>>(emptyList())
    var backupItems by mutableStateOf<List<SecurityItemData>>(emptyList())
    var isRecovering by mutableStateOf(false)
    var recoveryStatus by mutableStateOf("")
}

@Composable
fun SecurityPrivacyContentView(
    viewModel: SecurityPrivacyViewModel,
    onBack: (() -> Unit)? = null,
    /** Key values: "passkey" | "email" | "biometrics" | "secret-key" | "signing-key" */
    onItemTap: ((String) -> Unit)? = null,
    onBiometricsToggle: ((Boolean) -> Unit)? = null,
    onBackupAccountTap: (() -> Unit)? = null,
) {
    if (!viewModel.visible) return

    Box(modifier = Modifier.fillMaxSize()) {
        AuroraBackground()

        Column(
            verticalArrangement = Arrangement.spacedBy(32.dp),
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp),
        ) {
            ScreenNavBar(
                title = "Security & Privacy",
                onLeading = { onBack?.invoke() },
                modifier = Modifier.padding(top = 8.dp),
            )

            SecurityMeterView(level = viewModel.level, onTap = { onBackupAccountTap?.invoke() })

            GroupedCard(
                title = "Authentication methods",
                items = viewModel.authenticationItems,
                isRecovering = viewModel.isRecovering,
                onItemTap = onItemTap,
                onBiometricsToggle = onBiometricsToggle,
            )
            GroupedCard(
                title = "Backup methods",
                items = viewModel.backupItems,
                isRecovering = viewModel.isRecovering,
                onItemTap = onItemTap,
                onBiometricsToggle = onBiometricsToggle,
            )

            RecoveryStatusFooter(viewModel.recoveryStatus)

            Spacer(modifier = Modifier.height(100.dp))
        }
    }
}

@Composable
private fun GroupedCard(
    title: String,
    items: List<SecurityItemData>,
    isRecovering: Boolean,
    onItemTap: ((String) -> Unit)?,
    onBiometricsToggle: ((Boolean) -> Unit)?,
) {
    TitledGlassRowCard(title = title, horizontalPadding = 12, verticalPadding = 12) {
        for (item in items) {
            SettingsRow(
                customIcon = { IconCircleChrome { ItemIconShape(item.key) } },
                label = item.displayLabel,
                disabled = item.key == "signing-key" && isRecovering,
                onTap = { onItemTap?.invoke(item.key) },
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (item.needsAttention) WarningDot()
                    if (item.toggleable) {
                        GradientToggle(
                            isOn = item.toggleValue,
                            onToggle = { newValue -> onBiometricsToggle?.invoke(newValue) },
                        )
                    }
                    RowChevron()
                }
            }
        }
    }
}

/**
 * Maps a [SecurityItemData.key] to the matching Figma Streamline Remix shape
 * at 22dp — sized to read like the 24pt Figma glyph inside the 44dp
 * liquid-glass circle.
 */
@Composable
private fun ItemIconShape(key: String) {
    when (key) {
        "passkey" -> IconShape(
            path = IconShapes::adminFillIconShapePath,
            tint = Color.White,
            modifier = Modifier.size(22.dp),
        )
        "email" -> IconShape(
            path = IconShapes::mailFillIconShapePath,
            tint = Color.White,
            modifier = Modifier.size(22.dp),
        )
        "biometrics" -> IconShape(
            path = IconShapes::fingerprintFillIconShapePath,
            tint = Color.White,
            modifier = Modifier.size(22.dp),
        )
        "secret-key" -> IconShape(
            path = IconShapes::uploadCloudFillIconShapePath,
            tint = Color.White,
            modifier = Modifier.size(22.dp),
        )
        "signing-key" -> IconShape(
            path = IconShapes::key2FillIconShapePath,
            tint = Color.White,
            modifier = Modifier.size(22.dp),
        )
        else -> SFSymbol(
            name = "questionmark.circle.fill",
            tint = Color.White,
            fontSize = 18.sp,
            fontWeight = FontWeight.SemiBold,
        )
    }
}

@Composable
private fun RecoveryStatusFooter(recoveryStatus: String) {
    if (recoveryStatus.isEmpty()) return
    val lower = recoveryStatus.lowercase()
    val isFailed = lower.contains("failed")
    val isComplete = lower.contains("complete")
    BasicText(
        text = recoveryStatus,
        style = AppTypography.appBodySmall.copy(
            color = when {
                isFailed -> Color(0xFFFF6B6B)
                isComplete -> Color(0xFF3DDC84)
                else -> Color.White.copy(alpha = 0.7f)
            },
        ),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp),
    )
}
