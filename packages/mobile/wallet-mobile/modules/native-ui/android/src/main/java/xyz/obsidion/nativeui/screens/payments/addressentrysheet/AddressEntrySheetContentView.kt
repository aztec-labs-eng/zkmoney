package xyz.obsidion.nativeui.screens.payments.addressentrysheet

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.SheetSurface
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.TitleGradientText
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/AddressEntrySheet/AddressEntrySheetContentView.swift
 * (wrapper + content, matching the Swift file layout).
 */

// MARK: - Wrapper view (scrim + bottom sheet, mirrors AddFundsSheetWrapperView)

@Composable
fun AddressEntrySheetWrapperView(
    viewModel: AddressEntrySheetViewModel,
    onDismiss: (() -> Unit)? = null,
    onSubmit: ((address: String, alias: String) -> Unit)? = null,
) {
    val configuration = LocalConfiguration.current
    val density = LocalDensity.current
    val keyboard = LocalSoftwareKeyboardController.current
    val screenHeightPx = with(density) { configuration.screenHeightDp.dp.toPx() }

    val scrimOpacity = remember { Animatable(0f) }
    val sheetOffset = remember { Animatable(screenHeightPx) }
    var dragOffset by remember { mutableFloatStateOf(0f) }
    val scope = rememberCoroutineScope()

    fun animateDismiss() {
        // Dismiss the system keyboard *before* the sheet animates out. This
        // covers scrim taps, drag-down dismissals, and the wrapper-level
        // cancel path — none of which go through the inner Continue button's
        // explicit focus drop.
        keyboard?.hide()
        scope.launch { scrimOpacity.animateTo(0f, tween(200)) }
        scope.launch {
            sheetOffset.animateTo(screenHeightPx, spring(dampingRatio = 0.95f, stiffness = 500f))
            dragOffset = 0f
        }
        scope.launch {
            delay(350)
            onDismiss?.invoke()
        }
    }

    LaunchedEffect(viewModel.visible) {
        if (viewModel.visible) {
            launch { scrimOpacity.animateTo(0.85f, tween(300)) }
            launch { sheetOffset.animateTo(0f, spring(dampingRatio = 0.92f, stiffness = 300f)) }
        } else if (scrimOpacity.value > 0f) {
            animateDismiss()
        }
    }

    val hitTestable = scrimOpacity.value > 0f
    if (!hitTestable && !viewModel.visible) return

    Box(modifier = Modifier.fillMaxSize()) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = scrimOpacity.value))
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                ) { animateDismiss() },
        )

        Column(modifier = Modifier.fillMaxSize()) {
            Spacer(modifier = Modifier.weight(1f))

            Box(
                modifier = Modifier
                    .graphicsLayer {
                        translationY = sheetOffset.value + maxOf(dragOffset, 0f)
                    }
                    .pointerInput(Unit) {
                        detectVerticalDragGestures(
                            onDragEnd = {
                                if (dragOffset > 250f) {
                                    animateDismiss()
                                } else {
                                    dragOffset = 0f
                                }
                            },
                            onDragCancel = { dragOffset = 0f },
                        ) { _, dragAmount ->
                            dragOffset = maxOf(0f, dragOffset + dragAmount)
                        }
                    },
            ) {
                AddressEntrySheetContentView(
                    viewModel = viewModel,
                    onSubmit = { address, alias ->
                        onSubmit?.invoke(address, alias)
                        animateDismiss()
                    },
                    onCancel = { animateDismiss() },
                )
            }
        }
    }
}

// MARK: - Content

@Composable
fun AddressEntrySheetContentView(
    viewModel: AddressEntrySheetViewModel,
    onSubmit: ((address: String, alias: String) -> Unit)? = null,
    onCancel: (() -> Unit)? = null,
) {
    val keyboard = LocalSoftwareKeyboardController.current
    val clipboard = LocalClipboardManager.current
    val addressFocus = remember { FocusRequester() }
    val aliasFocus = remember { FocusRequester() }

    var addressError by remember { mutableStateOf<String?>(null) }
    var pasteHint by remember { mutableStateOf<String?>(null) }
    var addressFocused by remember { mutableStateOf(false) }

    val isValidAddress = validateL1Address(viewModel.address) == null

    val truncatedFallback = run {
        val a = viewModel.address
        if (a.length < 10) "L1 address" else "${a.take(6)}…${a.takeLast(4)}"
    }

    Box(
        // Float above the bottom (rounded all corners, side + bottom margins).
        modifier = Modifier
            .padding(horizontal = 12.dp)
            .padding(bottom = 46.dp),
    ) {
        SheetSurface {
            Column(
                verticalArrangement = Arrangement.spacedBy(20.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp)
                    // Clears the floating drag handle (SheetSurface overlays it
                    // 8dp from the top; content needs ≥ ~20dp so the title
                    // isn't crowded).
                    .padding(top = 24.dp, bottom = 32.dp),
            ) {
                // Title
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    TitleGradientText(
                        text = viewModel.title,
                        style = TextStyle(
                            fontSize = 28.sp,
                            fontWeight = FontWeight.SemiBold,
                        ),
                    )
                    if (viewModel.subtitle.isNotEmpty()) {
                        BasicText(
                            text = viewModel.subtitle,
                            style = AppTypography.appBody.copy(color = AppTheme.secondaryText),
                        )
                    }
                }

                // Address field
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    BasicText(
                        text = "L1 address",
                        style = AppTypography.appBodySmall.copy(color = AppTheme.secondaryText),
                    )

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(Color.White.copy(alpha = 0.04f))
                            .border(
                                1.dp,
                                if (addressError != null) {
                                    Color(0xFFFF6B6B).copy(alpha = 0.9f)
                                } else {
                                    Color.White.copy(alpha = 0.06f)
                                },
                                RoundedCornerShape(12.dp),
                            )
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                    ) {
                        SheetTextField(
                            value = viewModel.address,
                            onValueChange = {
                                viewModel.address = it
                                // Clear stale errors as the user edits.
                                if (addressError != null) addressError = null
                                if (pasteHint != null) pasteHint = null
                            },
                            placeholder = "0x…",
                            textStyle = TextStyle(
                                fontFamily = FontFamily.Monospace,
                                fontSize = 15.sp,
                                color = Color.White,
                            ),
                            keyboardType = KeyboardType.Ascii,
                            imeAction = ImeAction.Next,
                            onImeAction = { runCatching { aliasFocus.requestFocus() } },
                            modifier = Modifier
                                .weight(1f)
                                .focusRequester(addressFocus)
                                .onFocusChanged { state ->
                                    // Validate on blur (focus leaves the field).
                                    if (addressFocused && !state.isFocused &&
                                        viewModel.address.isNotEmpty()
                                    ) {
                                        addressError = validateL1Address(viewModel.address)
                                    }
                                    addressFocused = state.isFocused
                                },
                        )

                        if (viewModel.address.isNotEmpty()) {
                            SFSymbol(
                                name = "xmark.circle.fill",
                                tint = Color.White.copy(alpha = 0.4f),
                                fontSize = 16.sp,
                                modifier = Modifier.scaleClickable { viewModel.address = "" },
                            )
                        }

                        BasicText(
                            text = "Paste",
                            style = AppTypography.appBodySmall.copy(color = Color.White),
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .background(Color.White.copy(alpha = 0.1f))
                                .scaleClickable {
                                    val pasted = clipboard.getText()?.text?.trim().orEmpty()
                                    if (pasted.isEmpty()) {
                                        pasteHint = "Nothing to paste — clipboard is empty."
                                    } else {
                                        viewModel.address = pasted
                                        addressError = validateL1Address(pasted)
                                        pasteHint = null
                                        // Move focus into the address field so
                                        // the user sees the paste happened.
                                        runCatching { addressFocus.requestFocus() }
                                    }
                                }
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                        )
                    }

                    val err = addressError
                    val hint = pasteHint
                    if (err != null) {
                        BasicText(
                            text = err,
                            style = AppTypography.appCaption.copy(color = Color(0xFFFF6B6B)),
                        )
                    } else if (hint != null) {
                        BasicText(
                            text = hint,
                            style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
                        )
                    }
                }

                // Alias field
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    BasicText(
                        text = "Alias (optional)",
                        style = AppTypography.appBodySmall.copy(color = AppTheme.secondaryText),
                    )

                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(Color.White.copy(alpha = 0.04f))
                            .border(
                                1.dp,
                                Color.White.copy(alpha = 0.06f),
                                RoundedCornerShape(12.dp),
                            )
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                    ) {
                        SheetTextField(
                            value = viewModel.alias,
                            onValueChange = { value ->
                                viewModel.alias = if (value.length > 32) value.take(32) else value
                            },
                            placeholder = if (viewModel.address.isEmpty()) {
                                "e.g. Coinbase, Cold wallet"
                            } else {
                                truncatedFallback
                            },
                            textStyle = TextStyle(fontSize = 15.sp, color = Color.White),
                            keyboardType = KeyboardType.Text,
                            imeAction = ImeAction.Done,
                            onImeAction = { keyboard?.hide() },
                            modifier = Modifier
                                .fillMaxWidth()
                                .focusRequester(aliasFocus),
                        )
                    }

                    BasicText(
                        text = "Shown instead of the truncated address in your activity.",
                        style = AppTypography.appMicro.copy(
                            color = AppTheme.secondaryText.copy(alpha = 0.8f),
                        ),
                    )
                }

                // Continue button
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(52.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(
                            if (isValidAddress) {
                                AppTheme.purpleCyanGradient
                            } else {
                                // Disabled-state fill (fixed 12% white).
                                SolidColor(Color.White.copy(alpha = 0.12f))
                            },
                        )
                        .graphicsLayer { alpha = if (isValidAddress) 1f else 0.45f }
                        .scaleClickable(enabled = isValidAddress) {
                            val err = validateL1Address(viewModel.address)
                            if (err != null) {
                                addressError = err
                                runCatching { addressFocus.requestFocus() }
                            } else {
                                keyboard?.hide()
                                onSubmit?.invoke(
                                    viewModel.address.trim(),
                                    viewModel.alias.trim(),
                                )
                            }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText(
                        text = "Continue",
                        style = AppTypography.appSectionHead.copy(color = Color.White),
                    )
                }
            }
        }
    }
}

// MARK: - Shared field internals

@Composable
private fun SheetTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    textStyle: TextStyle,
    keyboardType: KeyboardType,
    imeAction: ImeAction,
    onImeAction: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier, contentAlignment = Alignment.CenterStart) {
        if (value.isEmpty()) {
            BasicText(
                text = placeholder,
                style = textStyle.copy(color = AppTheme.secondaryText),
            )
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = textStyle,
            cursorBrush = SolidColor(AppTheme.purpleAccent),
            keyboardOptions = KeyboardOptions(
                keyboardType = keyboardType,
                imeAction = imeAction,
                autoCorrectEnabled = false,
            ),
            keyboardActions = androidx.compose.foundation.text.KeyboardActions(
                onNext = { onImeAction() },
                onDone = { onImeAction() },
            ),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

// MARK: - Validation

/**
 * Returns null if the address is structurally valid (0x + 40 hex). The
 * TypeScript layer runs `viem.isAddress` (EIP-55 checksum) on receive, so
 * this is a fast structural gate, not the source of truth.
 */
internal fun validateL1Address(input: String): String? {
    val trimmed = input.trim()
    if (trimmed.isEmpty()) return "Enter an L1 address."
    if (!trimmed.startsWith("0x")) return "Must start with 0x."
    if (trimmed.length != 42) return "An L1 address is 42 characters."
    val hexPart = trimmed.drop(2)
    val isHex = hexPart.all { it.isDigit() || it in 'a'..'f' || it in 'A'..'F' }
    if (!isHex) return "Contains non-hex characters."
    return null
}
