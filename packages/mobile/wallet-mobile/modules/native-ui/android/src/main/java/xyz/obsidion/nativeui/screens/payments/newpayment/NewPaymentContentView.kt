package xyz.obsidion.nativeui.screens.payments.newpayment

import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import xyz.obsidion.nativeui.components.ComingSoonPill
import xyz.obsidion.nativeui.components.DimMethodIconChrome
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.ContactRowView
import xyz.obsidion.nativeui.components.ListRow
import xyz.obsidion.nativeui.components.PaymentCard
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.components.cardContainer
import xyz.obsidion.nativeui.components.liquidGlassCircle
import xyz.obsidion.nativeui.models.ContactOption
import xyz.obsidion.nativeui.models.colorFromHex
import xyz.obsidion.nativeui.screens.payments.shared.GradientMethodIconCircle
import xyz.obsidion.nativeui.screens.payments.shared.TagSearchBar
import xyz.obsidion.nativeui.screens.payments.shared.WalletLineIconPlaceholder
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.TitleGradientText
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/NewPayment/NewPaymentContentView.swift.
 *
 * Tab-root "Send money" / "Receive money" screen: tag search with debounced
 * on-chain resolve, recents / matches / add-contact state machine, and the
 * two "other ways" payment-method cards.
 */
@Composable
fun NewPaymentContentView(
    viewModel: NewPaymentViewModel,
    onBack: (() -> Unit)? = null,
    onContactTap: ((ContactOption) -> Unit)? = null,
    onAddContactTap: ((String) -> Unit)? = null,
    onResolveTagRequest: ((String) -> Unit)? = null,
    onGoToContactsTap: (() -> Unit)? = null,
    onPaymentMethodTap: ((String) -> Unit)? = null,
    onDepositTap: (() -> Unit)? = null,
) {
    // Tab-root pattern (matches the iOS view): just gate the content on
    // `viewModel.visible` — no modal wrapper. Note: unlike SwiftUI @State,
    // leaving composition discards the remembered search text; the screen
    // comes back with a fresh search when the tab is re-entered.
    if (!viewModel.visible) return

    val keyboard = LocalSoftwareKeyboardController.current
    var searchText by remember { mutableStateOf("") }

    val contacts = viewModel.contacts

    /**
     * Most-recently-added contacts, newest first, capped at 5. Contacts are
     * appended on add (see `ContactStorage.addEntry`), so the tail of the
     * list is newest.
     */
    val recentContacts = contacts.takeLast(5).reversed()

    val trimmedQuery = searchText.trim().lowercase()

    val filteredContacts = if (trimmedQuery.isEmpty()) contacts else contacts.filter {
        val name = it.name.lowercase()
        val tag = it.tag.lowercase()
        val address = (it.address ?: "").lowercase()
        val tagNoAt = tag.removePrefix("@")
        name.contains(trimmedQuery) ||
            tag.contains(trimmedQuery) ||
            tagNoAt.contains(trimmedQuery) ||
            address.contains(trimmedQuery)
    }

    /**
     * True if any existing L2 contact's bare tag (case-insensitive, with both
     * the leading `@` and the trailing `.zk.money` stripped) equals the typed
     * query. Substring matches don't count — `jo` doesn't exactly match
     * `joseph`, so the user is still allowed to add `@jo`. L1 contacts are
     * skipped: their "tag" is a truncated address, not a registrable @tag.
     */
    val hasExactTagMatch = run {
        val needle = trimmedQuery.removePrefix("@")
        if (needle.isEmpty()) false
        else contacts.any { contact ->
            if (contact.addressKind == "ethereum-l1") return@any false
            val bareTag = contact.tag.lowercase().removePrefix("@").removeSuffix(".zk.money")
            bareTag == needle
        }
    }

    // When this surface becomes visible (tab switch or initial mount), drop
    // whatever keyboard was up from a prior screen.
    LaunchedEffect(Unit) { keyboard?.hide() }

    Box(
        modifier = Modifier
            .fillMaxSize()
            // Tap anywhere outside an interactive element dismisses the
            // search keyboard (children consume their own taps first).
            .pointerInput(Unit) { detectTapGestures { keyboard?.hide() } },
    ) {
        AuroraBackground()

        Column(
            verticalArrangement = Arrangement.spacedBy(24.dp),
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp)
                .padding(top = 100.dp, bottom = 140.dp),
        ) {
            TagSearchBar(
                searchText = searchText,
                onSearchTextChange = { searchText = it },
                placeholder = "Search @tag",
            )

            // MARK: contacts section (state-aware)
            if (trimmedQuery.isEmpty()) {
                if (contacts.isEmpty()) {
                    EmptyContactsState(onGoToContactsTap = {
                        keyboard?.hide()
                        onGoToContactsTap?.invoke()
                    })
                } else {
                    RecentContactsState(
                        recentContacts = recentContacts,
                        onContactTap = {
                            keyboard?.hide()
                            onContactTap?.invoke(it)
                        },
                        onGoToContactsTap = {
                            keyboard?.hide()
                            onGoToContactsTap?.invoke()
                        },
                    )
                }
            } else {
                // Partial matches are still shown (so the user can tap an
                // existing contact whose tag/name contains the typed string),
                // but the Add panel is also rendered whenever there's no
                // *exact* tag match.
                Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                    if (filteredContacts.isNotEmpty()) {
                        SectionLabel(if (filteredContacts.size == 1) "Contact" else "Contacts")
                        ContactsCard(filteredContacts) {
                            keyboard?.hide()
                            onContactTap?.invoke(it)
                        }
                    }
                    if (!hasExactTagMatch) {
                        NoMatchesState(
                            viewModel = viewModel,
                            trimmedQuery = trimmedQuery,
                            searchText = searchText,
                            onAddContactTap = {
                                keyboard?.hide()
                                onAddContactTap?.invoke(it)
                            },
                            onResolveTagRequest = onResolveTagRequest,
                        )
                    }
                }
            }

            // MARK: other payment methods
            if (viewModel.variant == "receive") {
                ReceiveOtherWaysSection(onPaymentMethodTap)
            } else {
                SendOtherMethodsSection(onPaymentMethodTap)
            }
        }

        // Sticky nav bar with aurora backdrop.
        Box(modifier = Modifier.align(Alignment.TopCenter).fillMaxWidth()) {
            AuroraTopBarBackdrop(maskFadeStart = 0.5f, modifier = Modifier.matchParentSize())
            ScreenNavBar(
                title = if (viewModel.variant == "receive") "Receive money" else "Send money",
                // Receive (frame 7406-7619) is a tab root with a centered title
                // and NO back chevron; Send/New-payment keeps its back affordance.
                onLeading = if (viewModel.variant != "receive" && viewModel.showBack) {
                    {
                        keyboard?.hide()
                        onBack?.invoke()
                    }
                } else null,
                modifier = Modifier.padding(horizontal = 16.dp),
            )
        }
    }
}

// MARK: - Contacts (state-aware)

@Composable
private fun SectionLabel(text: String) {
    BasicText(
        text = text,
        style = TextStyle(
            fontFamily = AppFonts.sen,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
            color = AppTheme.secondaryText,
        ),
    )
}

@Composable
private fun RecentContactsState(
    recentContacts: List<ContactOption>,
    onContactTap: (ContactOption) -> Unit,
    onGoToContactsTap: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionLabel("Recent contacts")

        ContactsCard(recentContacts, onContactTap)

        // Figma 7406-7619: underlined, centered, white.
        BasicText(
            text = "View all contacts",
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                color = AppTheme.primaryText,
                textDecoration = TextDecoration.Underline,
                textAlign = TextAlign.Center,
            ),
            modifier = Modifier
                .fillMaxWidth()
                .scaleClickable(onClick = onGoToContactsTap)
                .padding(vertical = 4.dp),
        )
    }
}

/**
 * No-contacts state. Per Figma (node 5895-4669) this is a CTA card that
 * routes to the Contacts page so the user can find a friend by @tag.
 */
@Composable
private fun EmptyContactsState(onGoToContactsTap: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionLabel("Contacts")

        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .scaleClickable(onClick = onGoToContactsTap)
                .cardContainer()
                .padding(12.dp)
                .padding(vertical = 4.dp),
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
                IconShape(
                    path = IconShapes::userSearchLineIconShapePath,
                    tint = Color.White,
                    evenOdd = true,
                    modifier = Modifier.size(width = 21.dp, height = 24.dp),
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                MethodCardTitle("zk.money @tag")
                BasicText(
                    text = "Find your friends unique payment tag",
                    style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
                )
            }

            Spacer(modifier = Modifier.weight(1f))

            SmallChevron()
        }
    }
}

@Composable
private fun NoMatchesState(
    viewModel: NewPaymentViewModel,
    trimmedQuery: String,
    searchText: String,
    onAddContactTap: (String) -> Unit,
    onResolveTagRequest: ((String) -> Unit)?,
) {
    // Resolution status for the current `trimmedQuery`. We only trust the
    // VM's `resolveStatus` when its `resolvedTag` matches the on-screen
    // query — otherwise treat as "still resolving".
    val resolvedTag = viewModel.resolvedTag
    val uiState = if (resolvedTag != null && resolvedTag == trimmedQuery) {
        when (viewModel.resolveStatus) {
            "found" -> ResolveUIState.Found
            "not_found" -> ResolveUIState.NotFound
            else -> ResolveUIState.Resolving
        }
    } else {
        ResolveUIState.Resolving
    }
    val isSaving = viewModel.isSavingContact
    val saveError = viewModel.saveErrorMessage

    // Tag the view has most recently dispatched `onResolveTagRequest` for —
    // guards against duplicate dispatches when the effect re-runs.
    var resolveRequestedForTag by remember { mutableStateOf("") }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        when (uiState) {
            ResolveUIState.Resolving -> ResolveLookupCard(trimmedQuery)
            ResolveUIState.Found -> AddContactCard(
                trimmedQuery = trimmedQuery,
                isSaving = isSaving,
                onTap = { onAddContactTap(searchText) },
            )
            ResolveUIState.NotFound -> NoUserFoundCard(trimmedQuery)
        }

        if (!saveError.isNullOrEmpty()) {
            BasicText(
                text = saveError,
                style = AppTypography.appCaption.copy(color = Color(0xFFFF0000)),
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }
    }

    // Debounce typing → ask the parent to resolve. LaunchedEffect cancels and
    // re-runs on every `trimmedQuery` change (mirroring SwiftUI's `.task(id:)`);
    // the delay absorbs rapid keystrokes.
    LaunchedEffect(trimmedQuery) {
        if (trimmedQuery.isEmpty()) return@LaunchedEffect
        delay(350)
        if (resolveRequestedForTag != trimmedQuery) {
            resolveRequestedForTag = trimmedQuery
            onResolveTagRequest?.invoke(trimmedQuery)
        }
    }
}

private enum class ResolveUIState { Resolving, Found, NotFound }

/**
 * "Looking up @<tag>…" — shown while the debounce window is open or the
 * parent's resolve RPC is in flight.
 */
@Composable
private fun ResolveLookupCard(trimmedQuery: String) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionLabel("Looking up")

        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .cardContainer()
                .padding(12.dp)
                .padding(vertical = 4.dp),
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
                RotatingSpinnerIcon(size = 18.dp, color = Color.White)
            }

            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                MethodCardTitle("Looking up @$trimmedQuery…")
                BasicText(
                    text = "Checking if the tag is registered",
                    style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
                )
            }

            Spacer(modifier = Modifier.weight(1f))
        }
    }
}

/**
 * "Add @<tag> as a new contact" — shown after a successful resolve. Tap goes
 * straight to save (no re-resolve, address is cached by the parent).
 */
@Composable
private fun AddContactCard(
    trimmedQuery: String,
    isSaving: Boolean,
    onTap: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionLabel("Add")

        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .scaleClickable(enabled = !isSaving) { if (!isSaving) onTap() }
                .cardContainer()
                .padding(12.dp)
                .padding(vertical = 4.dp),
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
                if (isSaving) {
                    RotatingSpinnerIcon(size = 18.dp, color = Color.White)
                } else {
                    IconShape(
                        path = IconShapes::plusIconShapePath,
                        tint = Color.White,
                        modifier = Modifier.size(15.dp),
                    )
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                MethodCardTitle(
                    if (isSaving) "Adding @$trimmedQuery…"
                    else "Add @$trimmedQuery as a new contact",
                )
                BasicText(
                    text = if (isSaving) "Saving" else "Tag verified — tap to add",
                    style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
                )
            }

            Spacer(modifier = Modifier.weight(1f))

            if (!isSaving) SmallChevron()
        }
    }
}

/**
 * "No user found for @<tag>" — terminal state when the resolve RPC reports
 * the tag is unregistered or retired.
 */
@Composable
private fun NoUserFoundCard(trimmedQuery: String) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionLabel("No result")

        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .cardContainer()
                .padding(12.dp)
                .padding(vertical = 4.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .liquidGlassCircle(
                        fallbackColor = Color.White.copy(alpha = 0.06f),
                        shadowColor = Color.Black.copy(alpha = 0.1f),
                        shadowRadius = 8.6.dp,
                    ),
                contentAlignment = Alignment.Center,
            ) {
                SFSymbol(
                    name = "xmark",
                    tint = Color.White.copy(alpha = 0.7f),
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                BasicText(
                    text = "No user found for @$trimmedQuery",
                    style = TextStyle(
                        fontFamily = AppFonts.inter,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Medium,
                        color = Color.White,
                    ),
                )
                BasicText(
                    text = "Double-check the tag and try again",
                    style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
                )
            }

            Spacer(modifier = Modifier.weight(1f))
        }
    }
}

@Composable
private fun ContactsCard(
    list: List<ContactOption>,
    onContactTap: (ContactOption) -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        modifier = Modifier
            .fillMaxWidth()
            .cardContainer()
            .padding(12.dp),
    ) {
        for (contact in list) {
            ContactRowView(
                tag = contact.tag,
                name = contact.name,
                isL1 = contact.addressKind == "ethereum-l1",
                modifier = Modifier.scaleClickable { onContactTap(contact) },
            )
        }
    }
}

// MARK: - Other Payment Methods

/**
 * Receive frame: "Other ways to receive" — two cards. Icons + copy mirror the
 * (now-retired-for-this-entry) AddFundsSheet so the look is identical.
 * Figma 7406-7619: the icon sits in a 48pt purple→cyan gradient circle.
 */
@Composable
private fun ReceiveOtherWaysSection(onPaymentMethodTap: ((String) -> Unit)?) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionLabel("Other ways to receive money")

        PaymentMethodCard(
            id = "ethereum-address",
            title = "From an Ethereum address",
            description = "Receive from MetaMask, Coinbase, or any Ethereum wallet.",
            onPaymentMethodTap = onPaymentMethodTap,
        ) {
            WalletLineIconPlaceholder(tint = Color.White, modifier = Modifier.size(24.dp))
        }

        PaymentMethodCard(
            id = "payment-link",
            title = "Via payment link",
            description = "Generate a shareable link. Anyone can pay you, no app needed.",
            onPaymentMethodTap = onPaymentMethodTap,
        ) {
            IconShape(
                path = IconShapes::chainLinkIconShapePath,
                tint = Color.White,
                modifier = Modifier.size(22.dp),
            )
        }
    }
}

/**
 * Send frame (7304-7588, "Send money"): "Other ways to send" — exactly two
 * cards, each with a 48pt purple→cyan gradient icon circle. "Via payment
 * link" routes to the send-side escrow paylink intro; "To an Ethereum
 * address" routes to the onchain transfer (withdraw) chooser.
 */
@Composable
private fun SendOtherMethodsSection(onPaymentMethodTap: ((String) -> Unit)?) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionLabel("Other ways to send")

        PaymentMethodCard(
            id = "payment-link",
            title = "Via payment link",
            description = "Generate a shareable link. You can pay anyone, no app needed.",
            onPaymentMethodTap = onPaymentMethodTap,
        ) {
            IconShape(
                path = IconShapes::chainLinkIconShapePath,
                tint = Color.White,
                modifier = Modifier.size(22.dp),
            )
        }

        PaymentMethodCard(
            id = "onchain-transfer",
            title = "To an Ethereum address",
            description = "Send to MetaMask, Coinbase, or any Ethereum wallet.",
            onPaymentMethodTap = onPaymentMethodTap,
        ) {
            WalletLineIconPlaceholder(tint = Color.White, modifier = Modifier.size(24.dp))
        }
    }
}

@Composable
private fun PaymentMethodCard(
    id: String,
    title: String,
    description: String,
    onPaymentMethodTap: ((String) -> Unit)?,
    icon: @Composable () -> Unit,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .scaleClickable { onPaymentMethodTap?.invoke(id) }
            .cardContainer()
            .padding(12.dp)
            .padding(vertical = 4.dp),
    ) {
        GradientMethodIconCircle(icon = icon)

        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            MethodCardTitle(title)
            BasicText(
                text = description,
                style = AppTypography.appCaption.copy(color = AppTheme.secondaryText),
            )
        }

        Spacer(modifier = Modifier.weight(1f))

        SmallChevron()
    }
}

// MARK: - Coming Soon (defined for parity with iOS; not currently surfaced —
// both variants render only the two "other ways" cards, per the revised Figma)

@Composable
private fun ComingSoonSection() {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionLabel("Coming soon")

        ComingSoonMethodCard(
            title = "Bank Transfer",
            description = "Buy assets directly from your bank",
        ) {
            IconShape(
                path = IconShapes::bankFillIconShapePath,
                tint = colorFromHex("#565656"),
                evenOdd = true,
                modifier = Modifier.size(18.dp),
            )
        }

        ComingSoonMethodCard(
            title = "Pay to email",
            description = "Send or request link to someone's inbox",
        ) {
            IconShape(
                path = IconShapes::mailLineIconShapePath,
                tint = colorFromHex("#565656"),
                evenOdd = true,
                modifier = Modifier.size(width = 20.dp, height = 18.dp),
            )
        }
    }
}

@Composable
private fun ComingSoonMethodCard(
    title: String,
    description: String,
    icon: @Composable () -> Unit,
) {
    PaymentCard {
        ListRow(
            title = title,
            subtitle = description,
            disabled = true,
            floatingTrailing = true,
            leading = { DimMethodIconChrome(icon = icon) },
            trailing = { ComingSoonPill() },
        )
    }
}

// MARK: - Shared bits

/** 16sp Inter-medium title with the white→gray title gradient. */
@Composable
private fun MethodCardTitle(text: String) {
    TitleGradientText(
        text = text,
        style = TextStyle(
            fontFamily = AppFonts.inter,
            fontSize = 16.sp,
            fontWeight = FontWeight.Medium,
        ),
    )
}

/** Small trailing chevron (5×8.5 on iOS). */
@Composable
private fun SmallChevron() {
    IconShape(
        path = IconShapes::chevronRightIconShapePath,
        tint = Color.White.copy(alpha = 0.5f),
        modifier = Modifier.size(width = 5.dp, height = 8.5.dp),
    )
}
