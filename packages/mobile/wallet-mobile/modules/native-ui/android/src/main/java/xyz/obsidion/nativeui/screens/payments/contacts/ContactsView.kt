package xyz.obsidion.nativeui.screens.payments.contacts

import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.ContactRowView
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.components.cardContainer
import xyz.obsidion.nativeui.models.ContactOption
import xyz.obsidion.nativeui.screens.payments.shared.GradientMethodIconCircle
import xyz.obsidion.nativeui.screens.payments.shared.QrCodeLineIconPlaceholder
import xyz.obsidion.nativeui.screens.payments.shared.TagSearchBar
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/Contacts/ContactsView.swift.
 *
 * Full-screen list of saved contacts. Reachable from "Go to contacts" on the
 * New Payment screen. Shows a search field, a QR scan button, and the full
 * contact list under an "All contacts" header — matches Figma 5603:2222.
 */
@Composable
fun ContactsView(
    viewModel: ContactsViewModel,
    onBack: (() -> Unit)? = null,
    onContactTap: ((ContactOption) -> Unit)? = null,
    onAddContactTap: (() -> Unit)? = null,
    /**
     * Top-right QR button (Figma 7446-*): the "show my QR / @tag" entry.
     * Optional — wired from the bridge when a destination exists; the button
     * renders regardless so the header matches the design.
     */
    onShowMyCode: (() -> Unit)? = null,
) {
    // Tab-root pattern matching `NewPaymentContentView` /
    // `ContactDetailContentView` — gate on `viewModel.visible` so the screen
    // uses the shared `AuroraBackground`.
    if (!viewModel.visible) return

    val keyboard = LocalSoftwareKeyboardController.current
    var searchText by remember { mutableStateOf("") }

    val filteredContacts = run {
        val q = searchText.trim().lowercase()
        if (q.isEmpty()) viewModel.contacts
        else viewModel.contacts.filter {
            val name = it.name.lowercase()
            val tag = it.tag.lowercase()
            val address = (it.address ?: "").lowercase()
            val tagNoAt = tag.removePrefix("@")
            name.contains(q) || tag.contains(q) || tagNoAt.contains(q) || address.contains(q)
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            // Tap outside any interactive element dismisses the keyboard.
            .pointerInput(Unit) { detectTapGestures { keyboard?.hide() } },
    ) {
        AuroraBackground()

        Column(
            verticalArrangement = Arrangement.spacedBy(24.dp),
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp)
                // Matches `NewPaymentContentView` — clears the floating
                // tab-bar overlay so the last row is fully visible.
                .padding(top = 100.dp, bottom = 140.dp),
        ) {
            TagSearchBar(
                searchText = searchText,
                onSearchTextChange = { searchText = it },
                placeholder = "Search @tag",
            )

            // MARK: contacts section (header + list / empty / no-match)
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                BasicText(
                    text = "All contacts",
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        color = AppTheme.secondaryText,
                    ),
                )

                when {
                    viewModel.contacts.isEmpty() -> ContactsEmptyState()
                    filteredContacts.isEmpty() -> NoMatchState()
                    else -> ContactsList(
                        contacts = filteredContacts,
                        onContactTap = {
                            keyboard?.hide()
                            onContactTap?.invoke(it)
                        },
                    )
                }
            }
        }

        // Sticky nav bar with aurora backdrop.
        Box(modifier = Modifier.align(Alignment.TopCenter).fillMaxWidth()) {
            AuroraTopBarBackdrop(maskFadeStart = 0.5f, modifier = Modifier.matchParentSize())
            ScreenNavBar(
                title = "Contacts",
                onLeading = {
                    keyboard?.hide()
                    onBack?.invoke()
                },
                trailing = {
                    // Figma 7446-*: 40pt purple→cyan gradient circle with the
                    // qr-code-line glyph.
                    GradientMethodIconCircle(
                        size = 40.dp,
                        modifier = Modifier.scaleClickable {
                            keyboard?.hide()
                            onShowMyCode?.invoke()
                        },
                    ) {
                        QrCodeLineIconPlaceholder(
                            tint = Color.White,
                            modifier = Modifier.size(24.dp),
                        )
                    }
                },
                modifier = Modifier.padding(horizontal = 16.dp),
            )
        }
    }
}

@Composable
private fun ContactsList(
    contacts: List<ContactOption>,
    onContactTap: (ContactOption) -> Unit,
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
                modifier = Modifier.scaleClickable { onContactTap(contact) },
            )
        }
    }
}

@Composable
private fun NoMatchState() {
    BasicText(
        text = "No contacts match",
        style = AppTypography.appBodyMedium.copy(
            color = AppTheme.secondaryText,
            textAlign = TextAlign.Center,
        ),
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 24.dp),
    )
}
