package xyz.obsidion.nativeui.screens.payments.addcontactsheet

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import xyz.obsidion.nativeui.components.ContactRowView
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.ScrollableSheetBody
import xyz.obsidion.nativeui.components.SheetSurface
import xyz.obsidion.nativeui.components.cardContainer
import xyz.obsidion.nativeui.components.liquidGlassCircle
import xyz.obsidion.nativeui.models.ContactOption
import xyz.obsidion.nativeui.models.colorFromHex
import xyz.obsidion.nativeui.screens.payments.shared.TagSearchBar
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.TitleGradientText
import xyz.obsidion.nativeui.theme.scaleClickable
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign

/**
 * Kotlin port of ios/Screens/Payments/AddContactSheet/AddContactSheetView.swift
 * (ViewModel + wrapper + content, matching the Swift file layout).
 */

class AddContactSheetViewModel {
    var visible by mutableStateOf(false)
        private set
    var initialTag by mutableStateOf("")
        private set
    var isResolving by mutableStateOf(false)
    var errorMessage by mutableStateOf("")
    var savedContacts by mutableStateOf<List<ContactOption>>(emptyList())
    var directoryContacts by mutableStateOf<List<ContactOption>>(emptyList())

    var searchText by mutableStateOf("")

    /** Mirrors the Swift `visible.didSet`: seed / clear the search text. */
    fun setVisibleFromProp(value: Boolean) {
        if (value == visible) return
        visible = value
        searchText = if (value) initialTag else ""
    }

    fun applyInitialTag(value: String) {
        val trimmed = value.trim()
        initialTag = trimmed
        // Always mirror to `searchText`. Both `initialTag` and `visible`
        // arrive in the same render from TS's `open(tag)` call, but the order
        // in which the Prop closures run is non-deterministic. If `visible`
        // lands first, its setter reads a still-empty `initialTag` and clears
        // `searchText`; the subsequent `setInitialTag` then has to (re-)apply
        // the prefilled value unconditionally.
        searchText = trimmed
    }
}

// MARK: - Wrapper (scrim + sheet animation, mirrors AddressEntrySheetWrapperView)

@Composable
fun AddContactSheetView(
    viewModel: AddContactSheetViewModel,
    onDismiss: (() -> Unit)? = null,
    onContactTap: ((id: String, name: String, tag: String) -> Unit)? = null,
    onDirectoryTap: ((id: String, name: String, tag: String) -> Unit)? = null,
    onSubmit: ((tag: String, name: String) -> Unit)? = null,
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
        // Resign the keyboard before the sheet animates away, otherwise a
        // stuck keyboard sits on top of the screen we're returning to.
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
                ) {
                    if (!viewModel.isResolving) animateDismiss()
                },
        )

        Column(modifier = Modifier.fillMaxSize()) {
            Spacer(modifier = Modifier.weight(1f))

            Box(
                modifier = Modifier.graphicsLayer {
                    translationY = sheetOffset.value + maxOf(dragOffset, 0f)
                },
            ) {
                AddContactSheetContentView(
                    viewModel = viewModel,
                    onContactTap = { id, name, tag ->
                        onContactTap?.invoke(id, name, tag)
                        animateDismiss()
                    },
                    onDirectoryTap = { id, name, tag ->
                        onDirectoryTap?.invoke(id, name, tag)
                        animateDismiss()
                    },
                    onSubmit = { tag, name ->
                        // Don't animate-dismiss here: the TS hook drives
                        // `visible=false` on success, which routes through the
                        // LaunchedEffect above. Dismissing optimistically
                        // would hide the in-flight resolve and any error state
                        // surfaced inside the manual-add card.
                        onSubmit?.invoke(tag, name)
                    },
                    dragOffset = dragOffset,
                    onDragOffsetChange = { dragOffset = it },
                    onDismiss = ::animateDismiss,
                )
            }
        }
    }
}

// MARK: - Content
//
// Bottom-sheet for finding/adding a contact. Same four-state machine:
//   • empty search + zero saved   → "You have no contacts yet"
//   • empty search + saved        → Recent (first 2) + Contacts (rest)
//   • search has matches          → "{N} Contact(s)" + "Not in your contacts"
//   • search has no matches       → "No results found" + "Add @<q>" CTA

@Composable
private fun AddContactSheetContentView(
    viewModel: AddContactSheetViewModel,
    onContactTap: (id: String, name: String, tag: String) -> Unit,
    onDirectoryTap: (id: String, name: String, tag: String) -> Unit,
    onSubmit: (tag: String, name: String) -> Unit,
    dragOffset: Float,
    onDragOffsetChange: (Float) -> Unit,
    onDismiss: () -> Unit,
) {
    val keyboard = LocalSoftwareKeyboardController.current
    val focusRequester = remember { FocusRequester() }

    val query = viewModel.searchText.trim().lowercase()

    fun match(c: ContactOption, q: String): Boolean {
        val nameMatch = c.name.lowercase().contains(q)
        val tag = c.tag.lowercase()
        val tagNoAt = tag.removePrefix("@")
        return nameMatch || tag.contains(q) || tagNoAt.contains(q)
    }

    val savedMatches = if (query.isEmpty()) emptyList()
    else viewModel.savedContacts.filter { match(it, query) }

    val directoryMatches = if (query.isEmpty()) emptyList()
    else {
        val savedIds = viewModel.savedContacts.map { it.id }.toSet()
        viewModel.directoryContacts
            .filter { !savedIds.contains(it.id) }
            .filter { match(it, query) }
    }

    val hasAnyMatches = savedMatches.isNotEmpty() || directoryMatches.isNotEmpty()

    // Autofocus the search field shortly after the sheet opens (mirrors the
    // iOS 0.4s DispatchQueue delay so the slide-in has mostly played).
    LaunchedEffect(viewModel.visible) {
        if (viewModel.visible) {
            delay(400)
            runCatching { focusRequester.requestFocus() }
        } else {
            keyboard?.hide()
        }
    }

    Box(
        // Float above the bottom (rounded all corners, side + bottom margins).
        modifier = Modifier
            .padding(horizontal = 12.dp)
            .padding(bottom = 12.dp)
            // Tap on any empty area of the sheet dismisses the search keyboard.
            .pointerInput(Unit) { detectTapGestures { keyboard?.hide() } },
    ) {
        SheetSurface {
            // Shared scrollable body: hugs short content, caps + scrolls when
            // the contact list is long, coordinates the scroll ↔
            // drag-to-dismiss handoff.
            ScrollableSheetBody(
                dragOffset = dragOffset,
                onDragOffsetChange = onDragOffsetChange,
                isDismissing = viewModel.isResolving,
                topInset = 24.dp,
                onDismiss = onDismiss,
            ) {
                Column(
                    verticalArrangement = Arrangement.spacedBy(24.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 24.dp)
                        .padding(bottom = 32.dp),
                ) {
                    TitleBlock()

                    TagSearchBar(
                        searchText = viewModel.searchText,
                        onSearchTextChange = { viewModel.searchText = it },
                        placeholder = "@tag or email",
                        textStyle = AppTypography.appBodyMedium,
                        focusRequester = focusRequester,
                    )

                    // MARK: content (state machine)
                    when {
                        query.isEmpty() && viewModel.savedContacts.isEmpty() -> EmptyState()
                        query.isEmpty() -> SavedContactsState(
                            savedContacts = viewModel.savedContacts,
                            onContactTap = { c ->
                                keyboard?.hide()
                                onContactTap(c.id, c.name, c.tag)
                            },
                        )
                        hasAnyMatches -> SearchResultsState(
                            savedMatches = savedMatches,
                            directoryMatches = directoryMatches,
                            onContactTap = { c ->
                                keyboard?.hide()
                                onContactTap(c.id, c.name, c.tag)
                            },
                            onDirectoryTap = { c ->
                                keyboard?.hide()
                                onDirectoryTap(c.id, c.name, c.tag)
                            },
                        )
                        else -> NoResultsState(
                            query = query,
                            isResolving = viewModel.isResolving,
                            errorMessage = viewModel.errorMessage,
                            onSubmit = {
                                val trimmed = viewModel.searchText.trim()
                                if (trimmed.isNotEmpty()) {
                                    keyboard?.hide()
                                    onSubmit(trimmed, "")
                                }
                            },
                        )
                    }
                }
            }
        }
    }
}

// MARK: - Title

@Composable
private fun TitleBlock() {
    Column(
        verticalArrangement = Arrangement.spacedBy(4.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        TitleGradientText(
            text = "Add new contact",
            style = AppTypography.appDisplay.copy(letterSpacing = 0.3.sp),
        )

        BasicText(
            text = buildAnnotatedString {
                append("Search by ")
                withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append("tag or email") }
                append(" or scan their ")
                withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append("QR code") }
            },
            style = AppTypography.appBody.copy(color = AppTheme.secondaryText),
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 4.dp),
        )
    }
}

// MARK: - Empty (no contacts yet)

@Composable
private fun EmptyState() {
    BasicText(
        text = "You have no contacts yet",
        style = AppTypography.appCaptionMedium.copy(
            color = AppTheme.secondaryText,
            textAlign = TextAlign.Center,
        ),
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 8.dp),
    )
}

// MARK: - Saved contacts (no search)

@Composable
private fun SavedContactsState(
    savedContacts: List<ContactOption>,
    onContactTap: (ContactOption) -> Unit,
) {
    val recents = savedContacts.take(2)
    val rest = savedContacts.drop(2)

    Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
        Section(label = "Recent contacts") {
            ContactsCard(recents, onContactTap)
        }

        if (rest.isNotEmpty()) {
            Section(label = "Contacts") {
                ContactsCard(rest, onContactTap)
            }
        }
    }
}

// MARK: - Search results

@Composable
private fun SearchResultsState(
    savedMatches: List<ContactOption>,
    directoryMatches: List<ContactOption>,
    onContactTap: (ContactOption) -> Unit,
    onDirectoryTap: (ContactOption) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
        if (savedMatches.isNotEmpty()) {
            Section(label = pluralize(savedMatches.size, "Contact")) {
                ContactsCard(savedMatches, onContactTap)
            }
        }

        if (directoryMatches.isNotEmpty()) {
            Section(label = "Not in your contacts") {
                ContactsCard(directoryMatches, onDirectoryTap)
            }
        }
    }
}

// MARK: - No results

@Composable
private fun NoResultsState(
    query: String,
    isResolving: Boolean,
    errorMessage: String,
    onSubmit: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
        PaymentCardBox {
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .liquidGlassCircle(
                            fallbackColor = Color.White.copy(alpha = 0.03f),
                            shadowColor = Color.Black.copy(alpha = 0.1f),
                            shadowRadius = 8.6.dp,
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    SFSymbol(
                        name = "xmark",
                        tint = Color.White,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }

                TitleGradientText(
                    text = "No results found",
                    style = AppTypography.appCardTitleMedium,
                )
            }
        }

        // Manual add path — fills the gap left by the directory not having an
        // entry for the typed query. Fires `onSubmit`; TS routes through
        // TagService.resolveL2.
        Box(modifier = Modifier.scaleClickable(enabled = !isResolving, onClick = onSubmit)) {
            PaymentCardBox {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Box(
                        modifier = Modifier
                            .size(44.dp)
                            .liquidGlassCircle(
                                fallbackColor = Color.White.copy(alpha = 0.2f),
                                shadowColor = Color.Black.copy(alpha = 0.1f),
                                shadowRadius = 8.6.dp,
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (isResolving) {
                            RotatingSpinnerIcon(size = 15.dp, color = Color.White)
                        } else {
                            IconShape(
                                path = IconShapes::plusIconShapePath,
                                tint = Color.White,
                                modifier = Modifier.size(15.dp),
                            )
                        }
                    }

                    Column(
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        TitleGradientText(
                            text = "Add @$query as a new contact",
                            style = TextStyle(
                                fontFamily = AppFonts.inter,
                                fontSize = 16.sp,
                                fontWeight = FontWeight.Medium,
                            ),
                        )
                        if (errorMessage.isNotEmpty()) {
                            BasicText(
                                text = errorMessage,
                                style = AppTypography.appCaption.copy(color = colorFromHex("#FF6B6B")),
                            )
                        } else {
                            BasicText(
                                text = "We'll resolve the tag for you",
                                style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
                            )
                        }
                    }

                    SFSymbol(
                        name = "chevron.right",
                        tint = Color.White.copy(alpha = 0.5f),
                        fontSize = 12.sp,
                    )
                }
            }
        }
    }
}

// MARK: - Helpers

@Composable
private fun Section(label: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        BasicText(
            text = label,
            style = AppTypography.appCaptionMedium.copy(color = AppTheme.secondaryText),
        )
        content()
    }
}

@Composable
private fun ContactsCard(
    contacts: List<ContactOption>,
    onTap: (ContactOption) -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        modifier = Modifier
            .fillMaxWidth()
            .cardContainer()
            .padding(12.dp),
    ) {
        for (contact in contacts) {
            ContactRowView(
                tag = contact.tag,
                name = contact.name,
                isL1 = contact.addressKind == "ethereum-l1",
                modifier = Modifier.scaleClickable { onTap(contact) },
            )
        }
    }
}

/** The standard semi-transparent card chrome used by the state cards. */
@Composable
private fun PaymentCardBox(content: @Composable () -> Unit) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .cardContainer()
            .padding(12.dp)
            .padding(vertical = 4.dp),
    ) {
        content()
    }
}

private fun pluralize(count: Int, singular: String): String =
    "$count $singular${if (count == 1) "" else "s"}"
