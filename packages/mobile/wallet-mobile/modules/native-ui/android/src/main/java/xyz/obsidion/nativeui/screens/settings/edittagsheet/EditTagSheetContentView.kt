package xyz.obsidion.nativeui.screens.settings.edittagsheet

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import xyz.obsidion.nativeui.components.FloatingSheet
import xyz.obsidion.nativeui.components.SheetDragHandle
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaylinkSpinner
import xyz.obsidion.nativeui.theme.AppFontStyles
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Settings/EditTagSheet/EditTagSheetContentView.swift
 * (view model + content view, colocated exactly like the iOS file).
 */
class EditTagSheetViewModel {
    private var visibleState by mutableStateOf(false)

    /** Mirrors the iOS `visible` didSet: a visibility flip re-seeds the input. */
    var visible: Boolean
        get() = visibleState
        set(value) {
            if (value != visibleState) {
                visibleState = value
                input = initialTag
            }
        }

    var initialTag by mutableStateOf("")
    var input by mutableStateOf("")
    var isSubmitting by mutableStateOf(false)
    var errorMessage by mutableStateOf("")

    /** Mirrors the iOS `setInitialTag(_:)` prop handler. */
    fun applyInitialTag(tag: String) {
        initialTag = tag
        if (!visible || input.isEmpty()) input = tag
    }
}

/**
 * "Choose a new tag" floating bottom sheet: an @-prefixed tag field, an
 * optional inline error, and a Confirm CTA that shows a spinner while the
 * update is in flight. The scrim tap is inert while submitting.
 */
@Composable
fun EditTagSheetContentView(
    viewModel: EditTagSheetViewModel,
    onDismiss: (() -> Unit)? = null,
    onSubmit: ((String) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val keyboard = LocalSoftwareKeyboardController.current
    val focusRequester = remember { FocusRequester() }

    val trimmedInput = viewModel.input.trim().lowercase()
    val submitDisabled = viewModel.isSubmitting ||
        trimmedInput.isEmpty() ||
        trimmedInput == viewModel.initialTag.lowercase()

    fun submitIfEligible() {
        if (submitDisabled) return
        // Drop focus first so the keyboard dismisses immediately — React
        // closing the sheet can lag behind the tap.
        keyboard?.hide()
        onSubmit?.invoke(trimmedInput)
    }

    // Focus (and open the keyboard on) the field shortly after the sheet
    // opens, mirroring the iOS 0.2s asyncAfter.
    LaunchedEffect(viewModel.visible) {
        if (viewModel.visible) {
            delay(200)
            runCatching { focusRequester.requestFocus() }
        } else {
            keyboard?.hide()
        }
    }

    FloatingSheet(
        isPresented = viewModel.visible,
        dismissible = !viewModel.isSubmitting,
        onDismissRequest = { onDismiss?.invoke() },
        modifier = modifier,
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 8.dp, bottom = 16.dp),
            ) {
                SheetDragHandle()
            }

            Column(
                verticalArrangement = Arrangement.spacedBy(20.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp)
                    .padding(bottom = 20.dp),
            ) {
                BasicText(
                    text = "Choose a new tag",
                    style = AppFontStyles.sen(26f, FontWeight.Bold).copy(color = Color.White),
                    modifier = Modifier.padding(top = 4.dp),
                )

                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    BasicText(
                        text = "Tag",
                        style = AppTypography.appBodySmall.copy(color = Color.White.copy(alpha = 0.6f)),
                    )

                    val fieldShape = RoundedCornerShape(12.dp)
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(fieldShape)
                            .background(Color.White.copy(alpha = 0.06f))
                            .border(1.dp, Color.White.copy(alpha = 0.1f), fieldShape)
                            .padding(vertical = 14.dp, horizontal = 16.dp),
                    ) {
                        BasicText(
                            text = "@",
                            style = AppTypography.appSectionHead.copy(color = Color.White.copy(alpha = 0.6f)),
                        )
                        BasicTextField(
                            value = viewModel.input,
                            onValueChange = { viewModel.input = it },
                            singleLine = true,
                            textStyle = AppTypography.appSectionHeadMedium.copy(color = Color.White),
                            cursorBrush = SolidColor(AppTheme.purpleAccent),
                            keyboardOptions = KeyboardOptions(
                                capitalization = KeyboardCapitalization.None,
                                autoCorrectEnabled = false,
                                imeAction = ImeAction.Done,
                            ),
                            keyboardActions = KeyboardActions(onDone = { submitIfEligible() }),
                            modifier = Modifier
                                .weight(1f)
                                .focusRequester(focusRequester),
                        )
                    }
                }

                if (viewModel.errorMessage.isNotEmpty()) {
                    BasicText(
                        text = viewModel.errorMessage,
                        style = AppTypography.appBodySmall.copy(color = Color(0xFFFF6B6B)),
                    )
                }

                // Submit button
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 4.dp, bottom = 24.dp)
                        .clip(CircleShape)
                        .then(
                            if (submitDisabled) Modifier.background(Color.White.copy(alpha = 0.1f))
                            else Modifier.background(AppTheme.purpleCyanGradient),
                        )
                        .alpha(if (submitDisabled) 0.5f else 1f)
                        .scaleClickable(enabled = !submitDisabled) { submitIfEligible() }
                        .padding(vertical = 16.dp),
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (viewModel.isSubmitting) {
                            PaylinkSpinner(size = 18.dp)
                        }
                        BasicText(
                            text = if (viewModel.isSubmitting) "Updating..." else "Confirm",
                            style = AppTypography.appSectionHead.copy(color = Color.White),
                        )
                    }
                }
            }
        }
    }
}
