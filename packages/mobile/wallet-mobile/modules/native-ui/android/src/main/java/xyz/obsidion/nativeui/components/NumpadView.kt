package xyz.obsidion.nativeui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Components/Numpad/NumpadView.swift.
 */

// MARK: - Format Display Amount

fun formatDisplayAmount(text: String): String {
    if (text == "0" || text.isEmpty()) return "0.00"
    val normalized = text.replace(",", ".")
    val value = normalized.toDoubleOrNull()
    if (value != null) {
        if (text.contains(".") || text.contains(",")) {
            val parts = normalized.split(".", limit = 2)
            val decimals = if (parts.size > 1) parts[1] else ""
            val intPart = if (parts.isNotEmpty()) parts[0] else "0"
            if (decimals.isEmpty()) {
                return "$intPart."
            }
            return normalized
        }
        return String.format(java.util.Locale.US, "%.0f", value)
    }
    return text
}

// MARK: - Numpad View

/**
 * 4×3 amount-entry numpad. [amountText] is the source of truth owned by the
 * caller (SwiftUI `@Binding` → value + [onAmountChange] callback).
 */
@Composable
fun NumpadView(
    amountText: String,
    onAmountChange: (String) -> Unit,
    maxDecimals: Int = 2,
    maxDigits: Int = 10,
    modifier: Modifier = Modifier,
) {
    val buttons: List<List<NumpadKey>> = remember {
        listOf(
            listOf(NumpadKey.Digit("1"), NumpadKey.Digit("2"), NumpadKey.Digit("3")),
            listOf(NumpadKey.Digit("4"), NumpadKey.Digit("5"), NumpadKey.Digit("6")),
            listOf(NumpadKey.Digit("7"), NumpadKey.Digit("8"), NumpadKey.Digit("9")),
            listOf(NumpadKey.Decimal, NumpadKey.Digit("0"), NumpadKey.Backspace),
        )
    }

    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier.fillMaxWidth(),
    ) {
        buttons.forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                row.forEach { key ->
                    NumpadButton(
                        key = key,
                        modifier = Modifier.weight(1f),
                        onTap = {
                            onAmountChange(
                                handleNumpadTap(key, amountText, maxDecimals, maxDigits),
                            )
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun NumpadButton(
    key: NumpadKey,
    modifier: Modifier = Modifier,
    onTap: () -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    Box(
        modifier = modifier
            .height(52.dp)
            .numpadButtonStyle(interactionSource)
            .clip(RoundedCornerShape(8.dp))
            .background(Color.White.copy(alpha = 0.06f))
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                onClick = onTap,
            ),
        contentAlignment = Alignment.Center,
    ) {
        when (key) {
            is NumpadKey.Digit -> Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                BasicText(
                    text = key.value,
                    style = AppTypography.appTitleMedium.copy(color = Color.White),
                )
                val sub = numpadSubtitle(key.value)
                if (sub != null) {
                    BasicText(
                        text = sub,
                        style = TextStyle(
                            fontFamily = AppFonts.inter,
                            fontSize = 9.sp,
                            fontWeight = FontWeight.Medium,
                            letterSpacing = 1.5.sp,
                            color = Color.White.copy(alpha = 0.4f),
                        ),
                    )
                }
            }
            NumpadKey.Decimal -> BasicText(
                text = ",",
                style = AppTypography.appTitleMedium.copy(color = Color.White),
            )
            NumpadKey.Backspace -> SFSymbol(
                name = "delete.left",
                tint = Color.White,
                fontSize = 20.sp,
            )
        }
    }
}

private fun numpadSubtitle(digit: String): String? = when (digit) {
    "2" -> "ABC"
    "3" -> "DEF"
    "4" -> "GHI"
    "5" -> "JKL"
    "6" -> "MNO"
    "7" -> "PQRS"
    "8" -> "TUV"
    "9" -> "WXYZ"
    else -> null
}

private fun handleNumpadTap(
    key: NumpadKey,
    amountText: String,
    maxDecimals: Int,
    maxDigits: Int,
): String = when (key) {
    is NumpadKey.Digit -> {
        if (amountText == "0") {
            key.value
        } else {
            val parts = amountText.split(".", limit = 2)
            when {
                parts.size > 1 && parts[1].length >= maxDecimals -> amountText
                amountText.length >= maxDigits -> amountText
                else -> amountText + key.value
            }
        }
    }
    NumpadKey.Decimal ->
        if (!amountText.contains(".")) "$amountText." else amountText
    NumpadKey.Backspace ->
        if (amountText.length > 1) amountText.dropLast(1) else "0"
}
