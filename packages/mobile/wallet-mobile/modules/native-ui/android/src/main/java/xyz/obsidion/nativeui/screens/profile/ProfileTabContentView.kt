package xyz.obsidion.nativeui.screens.profile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.ExternalLinkIcon
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.components.SettingsRow
import xyz.obsidion.nativeui.components.cardContainer
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.IconCircleChrome
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Profile/ProfileTabContentView.swift
 * (ViewModel + content, matching the Swift file layout).
 */

class ProfileTabViewModel {
    var visible by mutableStateOf(false)
    var tag by mutableStateOf<String?>(null)
    var referralEnabled by mutableStateOf(false)
    var referralAmountLabel by mutableStateOf("")
    var referralPerInviteLabel by mutableStateOf("")
    var notificationsEnabled by mutableStateOf(false)
    var appVersion by mutableStateOf("")
    var securityHasIssues by mutableStateOf(false)
}

@Composable
fun ProfileTabContentView(
    viewModel: ProfileTabViewModel,
    /** Pops the Profile screen. Profile is a stack screen pushed over the tabs
     * (reached from the Home avatar), so the nav bar shows a back chevron. */
    onBack: (() -> Unit)? = null,
    onShowTagQR: (() -> Unit)? = null,
    onReferralTap: (() -> Unit)? = null,
    onAccountPrivacyTap: (() -> Unit)? = null,
    onSecurityPrivacyTap: (() -> Unit)? = null,
    /** Tap on the "Secret key" backup-methods row. */
    onSecretKeyTap: (() -> Unit)? = null,
    /** Called with the new intended toggle value. */
    onNotificationsToggle: ((Boolean) -> Unit)? = null,
    /** Called with the external-URL kind:
     * "twitter" | "app-store" | "support" | "report-bug" | "suggest-feature" | "about". */
    onOpenExternalUrl: ((String) -> Unit)? = null,
    /** Wipes all local data and reloads the app (confirmation prompt lives on
     * the React side in `resetApp`). */
    onResetTap: (() -> Unit)? = null,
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
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                ScreenNavBar(
                    title = "Profile",
                    onLeading = onBack,
                    trailing = {
                        // Figma 7585-11951: the QR entry now lives in the nav
                        // bar (it moved out of the header). Hidden until the
                        // user has a tag to share.
                        val tag = viewModel.tag
                        if (!tag.isNullOrEmpty()) {
                            QrNavButton(onTap = { onShowTagQR?.invoke() })
                        }
                    },
                    modifier = Modifier.padding(top = 8.dp),
                )

                ProfileHeader(
                    tag = viewModel.tag,
                    onShowTagQR = onShowTagQR,
                )
            }

            SocialLinksCard(onOpenExternalUrl)
            SupportCard(appVersion = viewModel.appVersion, onOpenExternalUrl = onOpenExternalUrl)
            LogOutButton(onResetTap)

            Spacer(modifier = Modifier.height(100.dp))
        }
    }
}

// MARK: - Header

/**
 * Centered avatar + tag, matching the Figma profile redesign (node
 * 7585-11951). The QR entry moved to the nav-bar trailing slot.
 */
@Composable
private fun ProfileHeader(tag: String?, onShowTagQR: (() -> Unit)?) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        AvatarRing(tag)
        TagBlock(tag, onShowTagQR)
    }
}

/** 120dp avatar with the faint white "story" ring from Figma. */
@Composable
private fun AvatarRing(tag: String?) {
    Box(
        modifier = Modifier
            .size(120.dp)
            .border(4.6.dp, Color.White.copy(alpha = 0.1f), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(110.dp)
                .clip(CircleShape)
                .background(
                    Brush.linearGradient(
                        colors = listOf(Color(0xFF7B3FFF), AppTheme.cyanAccent),
                    ),
                ),
            contentAlignment = Alignment.Center,
        ) {
            // Figma 7585-11951: gradient avatar shows the handle's initial;
            // fall back to the person glyph pre-claim.
            val first = tag?.firstOrNull()
            if (first != null) {
                BasicText(
                    text = first.uppercase(),
                    style = TextStyle(
                        fontSize = 46.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Color.White,
                    ),
                )
            } else {
                SFSymbol(
                    name = "person.fill",
                    tint = Color.White.copy(alpha = 0.9f),
                    fontSize = 46.sp,
                )
            }
        }
    }
}

@Composable
private fun TagBlock(tag: String?, onShowTagQR: (() -> Unit)?) {
    if (!tag.isNullOrEmpty()) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            BasicText(
                text = "@$tag",
                style = TextStyle(
                    fontSize = 28.sp,
                    fontWeight = FontWeight.SemiBold,
                    brush = Brush.horizontalGradient(
                        colors = listOf(Color.White, Color(0xFFDEDEDE)),
                    ),
                ),
            )
            BasicText(
                text = ".zk.money",
                style = TextStyle(
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Medium,
                    color = AppTheme.secondaryText,
                ),
            )
        }
    } else {
        Box(
            modifier = Modifier
                .clip(CircleShape)
                .background(AppTheme.purpleCyanGradient)
                .scaleClickable(enabled = onShowTagQR != null) { onShowTagQR?.invoke() }
                .padding(horizontal = 16.dp, vertical = 8.dp),
        ) {
            BasicText(
                text = "Claim your @tag",
                style = AppTypography.appCardTitle.copy(color = Color.White),
            )
        }
    }
}

/**
 * Nav-bar trailing QR button — 40dp purple→cyan gradient circle. iOS renders
 * the Figma `icon-qr-code-line` glyph; that imageset is SVG-only, so the
 * traced scan shape is used as the closest bundled stand-in.
 * TODO(asset: icon-qr-code-line) — replace with a traced path.
 */
@Composable
private fun QrNavButton(onTap: () -> Unit) {
    Box(
        modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .background(AppTheme.purpleCyanGradient)
            .scaleClickable(onClick = onTap),
        contentAlignment = Alignment.Center,
    ) {
        IconShape(
            path = IconShapes::scanIconShapePath,
            tint = Color.White,
            modifier = Modifier.size(24.dp),
        )
    }
}

// MARK: - Section cards

@Composable
private fun SocialLinksCard(onOpenExternalUrl: ((String) -> Unit)?) {
    TitledGlassRowCard(title = "Socials") {
        SettingsRow(
            customIcon = {
                IconCircleChrome {
                    IconShape(
                        path = IconShapes::xLogoIconShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(20.dp),
                    )
                }
            },
            label = "Follow us on X",
            onTap = { onOpenExternalUrl?.invoke("twitter") },
        ) { ExternalLinkIcon() }

        SettingsRow(
            customIcon = {
                IconCircleChrome {
                    // TODO(sf-symbol: apple.logo) — no bundled Apple-logo glyph;
                    // the SFSymbol fallback renders a placeholder.
                    SFSymbol(
                        name = "apple.logo",
                        tint = Color.White,
                        fontSize = 20.sp,
                    )
                }
            },
            label = "Rate us on App Store",
            onTap = { onOpenExternalUrl?.invoke("app-store") },
        ) { ExternalLinkIcon() }
    }
}

@Composable
private fun SupportCard(appVersion: String, onOpenExternalUrl: ((String) -> Unit)?) {
    TitledGlassRowCard(title = "More options") {
        SettingsRow(
            customIcon = {
                IconCircleChrome {
                    IconShape(
                        path = IconShapes::solidChatBubbleIconShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(width = 20.dp, height = 19.dp),
                    )
                }
            },
            label = "Support",
            onTap = { onOpenExternalUrl?.invoke("support") },
        ) { ExternalLinkIcon() }

        SettingsRow(
            customIcon = {
                IconCircleChrome {
                    IconShape(
                        path = IconShapes::bugFillIconShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(20.dp),
                    )
                }
            },
            label = "Report a bug",
            onTap = { onOpenExternalUrl?.invoke("report-bug") },
        ) { ExternalLinkIcon() }

        SettingsRow(
            customIcon = {
                IconCircleChrome {
                    IconShape(
                        path = IconShapes::vipDiamondFillIconShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(20.dp),
                    )
                }
            },
            label = "Suggest a feature",
            onTap = { onOpenExternalUrl?.invoke("suggest-feature") },
        ) { ExternalLinkIcon() }

        SettingsRow(
            customIcon = {
                IconCircleChrome {
                    IconShape(
                        path = IconShapes::miniInfoCircleIconShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(20.dp),
                    )
                }
            },
            label = "About us",
            onTap = { onOpenExternalUrl?.invoke("about") },
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (appVersion.isNotEmpty()) {
                    BasicText(
                        text = "V $appVersion",
                        style = AppTypography.appBodySmall.copy(color = AppTheme.secondaryText),
                    )
                }
                ExternalLinkIcon()
            }
        }
    }
}

/**
 * Destructive "Log out" affordance (Figma 7585-11951). Reuses the shared
 * reset machinery — the wipe preserves the passkey, so the user can sign
 * back in with it. The confirmation prompt lives on the React side.
 */
@Composable
private fun LogOutButton(onResetTap: (() -> Unit)?) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(AppTheme.pinkSurface)
            .scaleClickable { onResetTap?.invoke() }
            .padding(vertical = 16.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            text = "Log out",
            style = AppTypography.appCardTitle.copy(color = AppTheme.accentPink),
        )
    }
}

// MARK: - Card wrappers (local ports of ios/Theme/ProfileBackgroundView.swift's
// GlassRowCard / TitledGlassRowCard — no shared Android equivalent yet)

/**
 * Reusable card wrapper: a `cardContainer()`-styled column of rows used on
 * profile/security screens. Defaults mirror the Figma spec — `px-16 py-12`
 * interior padding (iOS default is 20/16) and 16dp gap between rows.
 */
@Composable
internal fun GlassRowCard(
    rowSpacing: Int = 16,
    horizontalPadding: Int = 20,
    verticalPadding: Int = 16,
    cornerRadius: Int = 12,
    content: @Composable () -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(rowSpacing.dp),
        modifier = Modifier
            .fillMaxWidth()
            .cardContainer(cornerRadius = cornerRadius.dp)
            .padding(horizontal = horizontalPadding.dp, vertical = verticalPadding.dp),
    ) {
        content()
    }
}

/**
 * Same as [GlassRowCard] but with a small Inter-medium section title above
 * (e.g. "Authentication methods", "Profile", "Privacy", "Socials"). The
 * title uses the Figma's `#BFC2D7` text color.
 */
@Composable
internal fun TitledGlassRowCard(
    title: String,
    rowSpacing: Int = 16,
    horizontalPadding: Int = 20,
    verticalPadding: Int = 16,
    cornerRadius: Int = 12,
    content: @Composable () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        BasicText(
            text = title,
            style = TextStyle(
                fontFamily = AppFonts.inter,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                color = AppTheme.secondaryText,
            ),
            modifier = Modifier.padding(start = 4.dp),
        )
        GlassRowCard(
            rowSpacing = rowSpacing,
            horizontalPadding = horizontalPadding,
            verticalPadding = verticalPadding,
            cornerRadius = cornerRadius,
            content = content,
        )
    }
}
