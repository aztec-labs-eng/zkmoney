package xyz.obsidion.nativeui.screens.activity

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.liquidGlassCapsule
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Activity/ActivitySearchBar.swift — the glass
 * capsule search field pinned in the Activity header. SwiftUI's `@FocusState`
 * becomes the Compose focus system; the search `submitLabel` maps to
 * `ImeAction.Search`.
 */
@Composable
fun ActivitySearchBar(
    text: String,
    onTextChange: (String) -> Unit,
    placeholder: String = "Search",
    modifier: Modifier = Modifier,
) {
    val focusManager = LocalFocusManager.current
    val fieldStyle = TextStyle(
        fontFamily = AppFonts.sen,
        fontSize = 14.sp,
        fontWeight = FontWeight.Medium,
        color = Color.White,
    )

    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .liquidGlassCapsule(
                fallbackColor = Color.White.copy(alpha = 0.03f),
                shadowColor = Color.Black.copy(alpha = 0.1f),
                shadowRadius = 11.dp,
            )
            .height(40.dp)
            .padding(horizontal = 24.dp),
    ) {
        IconShape(
            path = IconShapes::searchIconShapePath,
            tint = AppTheme.secondaryText,
            modifier = Modifier.size(18.dp),
        )

        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (text.isEmpty()) {
                BasicText(
                    text = placeholder,
                    style = fieldStyle.copy(color = AppTheme.secondaryText),
                )
            }
            BasicTextField(
                value = text,
                onValueChange = onTextChange,
                singleLine = true,
                textStyle = fieldStyle,
                cursorBrush = SolidColor(AppTheme.purpleAccent),
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                    imeAction = ImeAction.Search,
                ),
                keyboardActions = KeyboardActions(onSearch = { focusManager.clearFocus() }),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("activity-search-input"),
            )
        }

        if (text.isNotEmpty()) {
            SFSymbol(
                name = "xmark.circle.fill",
                tint = AppTheme.secondaryText,
                fontSize = 14.sp,
                modifier = Modifier.scaleClickable { onTextChange("") },
            )
        }
    }
}
