package xyz.obsidion.nativeui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Components/Buttons/HomeQuickActions.swift.
 *
 * NOTE on assets: iOS callers pass imageset names ("action-send", …). Those
 * imagesets are SVG-only in Assets.xcassets, so no PNG could be copied to
 * res/drawable — [NativeUIBundle.drawableIdForAssetName] resolves whatever
 * drawable is bundled under the sanitized name (e.g. action_send) and the
 * icon slot falls back to an SF-symbol placeholder when the drawable is
 * missing.
 */
class HomeQuickAction private constructor(
    val title: String,
    val icon: Icon,
    val action: () -> Unit,
) {
    sealed class Icon {
        data class Asset(val name: String) : Icon()
        data class SystemSymbol(val name: String) : Icon()
    }

    companion object {
        fun asset(title: String, assetName: String, action: () -> Unit) =
            HomeQuickAction(title, Icon.Asset(assetName), action)

        fun systemIcon(title: String, systemIcon: String, action: () -> Unit) =
            HomeQuickAction(title, Icon.SystemSymbol(systemIcon), action)
    }
}

@Composable
fun HomeQuickActionsRow(
    actions: List<HomeQuickAction>,
    modifier: Modifier = Modifier,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(24.dp),
        modifier = modifier.fillMaxWidth(),
    ) {
        actions.forEach { action ->
            Column(
                verticalArrangement = Arrangement.spacedBy(8.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier
                    .weight(1f)
                    .scaleClickable(onClick = action.action)
                    .testTag("home-quick-action-${action.title.lowercase()}"),
            ) {
                val tileShape = RoundedCornerShape(15.69.dp)
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(70.5.dp)
                        .shadow(
                            22.dp,
                            tileShape,
                            ambientColor = Color.Black.copy(alpha = 0.05f),
                            spotColor = Color.Black.copy(alpha = 0.05f),
                        )
                        .clip(tileShape)
                        .background(Color.White.copy(alpha = 0.03f))
                        .border(1.dp, Color.White.copy(alpha = 0.06f), tileShape),
                    contentAlignment = Alignment.Center,
                ) {
                    QuickActionIcon(action.icon)
                }

                BasicText(
                    text = action.title,
                    style = AppTypography.appBodyMedium.copy(color = AppTheme.secondaryText),
                )
            }
        }
    }
}

@Composable
private fun QuickActionIcon(icon: HomeQuickAction.Icon) {
    when (icon) {
        is HomeQuickAction.Icon.Asset -> {
            val context = LocalContext.current
            val id = NativeUIBundle.drawableIdForAssetName(context, icon.name)
            if (id != 0) {
                Image(
                    painter = painterResource(id),
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(32.dp),
                )
            } else {
                // Imageset is SVG-only on iOS; no drawable bundled yet.
                SFSymbol(name = icon.name, tint = Color.White, fontSize = 24.sp)
            }
        }
        is HomeQuickAction.Icon.SystemSymbol -> {
            Box(modifier = Modifier.size(32.dp), contentAlignment = Alignment.Center) {
                SFSymbol(name = icon.name, tint = Color.White, fontSize = 24.sp)
            }
        }
    }
}
