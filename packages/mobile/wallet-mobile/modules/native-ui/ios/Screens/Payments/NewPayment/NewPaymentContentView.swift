import SwiftUI

// MARK: - New Payment Content View

struct NewPaymentContentView: View {
    @ObservedObject var viewModel: NewPaymentViewModel
    var onBack: (() -> Void)?
    var onContactTap: ((ContactOption) -> Void)?
    /// Fires when the user taps "+ New Contact" or the "Add @&lt;tag&gt; as a new
    /// contact" CTA. Carries the current `searchText`. The parent uses the
    /// cached `resolveTag` address (no re-RPC) to write through ContactStorage.
    var onAddContactTap: ((String) -> Void)?
    /// Fires after a short debounce on `trimmedQuery` while the no-local-match
    /// panel is showing — asks the parent to resolve the tag on-chain so the
    /// panel can switch between "Looking up…", "Add @<tag>", and "No user
    /// found for @<tag>".
    var onResolveTagRequest: ((String) -> Void)?
    var onGoToContactsTap: (() -> Void)?
    var onPaymentMethodTap: ((String) -> Void)?
    var onDepositTap: (() -> Void)?
    /// Preview-only seed for `searchText`. Production callers leave this at
    /// the default empty string. Applied once via `.onAppear` so user edits
    /// aren't clobbered.
    var initialSearchText: String = ""

    @State private var searchText: String = ""
    @State private var showingScanner: Bool = false
    @FocusState private var isSearchFocused: Bool

    /// Tag the view has most recently dispatched `onResolveTagRequest` for.
    /// Used to avoid re-firing the same request when SwiftUI re-runs the
    /// debounce `.task` block (which it can for unrelated reasons).
    @State private var resolveRequestedForTag: String = ""

    private var contacts: [ContactOption] { viewModel.contacts }

    /// Most-recently-added contacts, newest first, capped at 5. Contacts are
    /// appended on add (see `ContactStorage.addEntry`), so the tail of the
    /// list is newest.
    private var recentContacts: [ContactOption] {
        Array(contacts.suffix(5).reversed())
    }

    private var trimmedQuery: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private var filteredContacts: [ContactOption] {
        guard !trimmedQuery.isEmpty else { return contacts }
        return contacts.filter {
            let name = $0.name.lowercased()
            let tag = $0.tag.lowercased()
            let address = ($0.address ?? "").lowercased()
            let tagNoAt = tag.hasPrefix("@") ? String(tag.dropFirst()) : tag
            return name.contains(trimmedQuery)
                || tag.contains(trimmedQuery)
                || tagNoAt.contains(trimmedQuery)
                || address.contains(trimmedQuery)
        }
    }

    var body: some View {
        // Tab-root pattern (matches `ProfileTabContentView`,
        // `ActivityView`, etc.): just gate the content on `viewModel.visible`
        // with no `ModalContainerView` wrapper. The previous slide-in-from-
        // the-right animation was a holdover from when this surface was
        // pushed like a sub-screen — it's incongruous when entering the
        // Payments tab from the tab bar, where every other tab simply
        // appears in place.
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(body_)
    }

    private var body_: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 24) {
                    searchBar
                    contactsSection
                    otherPaymentMethodsSection
                    // Both the send ("Send money", 7304-7588) and receive
                    // ("Receive money", 7406-7619) frames show only the two
                    // "other ways" cards — the legacy "Coming soon" section
                    // (Bank transfer / Pay to email) is no longer surfaced.
                }
                .padding(.horizontal, 24)
                .padding(.top, 100)
                .padding(.bottom, 140)
            }
            // Drop the keyboard as soon as the user starts scrolling so
            // it doesn't sit on top of the list during browsing.
            .scrollDismissesKeyboardCompat(.immediately)

            ScreenNavBar(
                title: viewModel.variant == "receive" ? "Receive money" : "Send money",
                // Receive (frame 7406-7619) is a tab root with a centered title
                // and NO back chevron; Send/New-payment keeps its back affordance.
                onLeading: (viewModel.variant != "receive" && viewModel.showBack)
                    ? {
                        isSearchFocused = false
                        onBack?()
                      }
                    : nil
            )
            .padding(.horizontal, 16)
            .background(alignment: .top) {
                AuroraTopBarBackdrop(maskFadeStart: 0.5)
                    .ignoresSafeArea(edges: .top)
                    .allowsHitTesting(false)
            }
        }
        // Tap anywhere outside an interactive element (TextField, Button)
        // to dismiss the search keyboard. SwiftUI's gesture priority means
        // Button taps and the TextField's own focus tap are consumed by
        // their respective views, so this only fires on truly empty area.
        .contentShape(Rectangle())
        .onTapGesture { isSearchFocused = false }
        // When this surface becomes visible (tab switch or initial mount),
        // resign whatever was the first responder before we appeared.
        // Without this, a keyboard from a prior screen can be mid-dismiss
        // when we render — visually a quick flash of the keyboard appearing
        // and then collapsing — which makes the tab entry feel jittery.
        .onChange(of: viewModel.visible) { isVisible in
            if isVisible {
                isSearchFocused = false
                UIApplication.shared.sendAction(
                    #selector(UIResponder.resignFirstResponder),
                    to: nil, from: nil, for: nil
                )
            }
        }
        .onAppear {
            isSearchFocused = false
            UIApplication.shared.sendAction(
                #selector(UIResponder.resignFirstResponder),
                to: nil, from: nil, for: nil
            )
            // One-shot seed for previews. Production callers leave
            // `initialSearchText` empty, so this is a no-op for them.
            if searchText.isEmpty && !initialSearchText.isEmpty {
                searchText = initialSearchText
            }
        }
    }

    // MARK: - Search Bar

    private var searchBar: some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                SearchIconShape()
                    .fill(AppTheme.secondaryText)
                    .frame(width: 18, height: 18)

                ZStack(alignment: .leading) {
                    if searchText.isEmpty {
                        Text("Search @tag")
                            .font(.scaledSen(14, weight: .medium, relativeTo: .body))
                            .foregroundColor(AppTheme.secondaryText)
                    }
                    TextField("", text: $searchText)
                        .font(.scaledSen(14, weight: .medium, relativeTo: .body))
                        .foregroundColor(.white)
                        .focused($isSearchFocused)
                        .submitLabel(.search)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                }

                if !searchText.isEmpty {
                    Button(action: {
                        searchText = ""
                    }) {
                        Image(systemName: "xmark.circle.fill")
                            .font(.appBody)
                            .foregroundColor(.white.opacity(0.5))
                    }
                }
            }
            .padding(.horizontal, 24)
            .frame(height: 40)
            .modifier(LiquidGlassCapsuleModifier(
                fallbackColor: Color.white.opacity(0.03),
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))

            Button(action: {
                isSearchFocused = false
                showingScanner = true
            }) {
                ScanIconShape()
                    .fill(AppTheme.secondaryText)
                    .frame(width: 24, height: 24)
            }
            .frame(width: 40, height: 40)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: Color.white.opacity(0.03),
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))
            .accessibilityLabel("Scan QR code")
            .accessibilityIdentifier("new-payment-scan")
            .fullScreenCover(isPresented: $showingScanner) {
                QRScannerView(
                    onClose: { showingScanner = false },
                    onScanResult: { payload in
                        searchText = payload
                        showingScanner = false
                    }
                )
            }
        }
    }

    // MARK: - Contacts (state-aware)

    /// True if any existing L2 contact's bare tag (case-insensitive, with
    /// both the leading `@` and the trailing `.zk.money` stripped) equals
    /// the typed query. Substring matches don't count — `jo` doesn't
    /// exactly match `joseph`, so the user is still allowed to add `@jo`.
    /// L1 contacts are skipped: their "tag" is a truncated address, not a
    /// registrable @tag.
    private var hasExactTagMatch: Bool {
        let needle = trimmedQuery.hasPrefix("@")
            ? String(trimmedQuery.dropFirst())
            : trimmedQuery
        guard !needle.isEmpty else { return false }
        return contacts.contains { contact in
            if contact.addressKind == "ethereum-l1" { return false }
            // Contact tags arrive from TS in the canonical `@<tag>.zk.money`
            // form (see `useContactsDirectory.contactsToNativeJson`), so we
            // strip both decorations before comparing.
            let lowered = contact.tag.lowercased()
            let noAt = lowered.hasPrefix("@") ? String(lowered.dropFirst()) : lowered
            let bareTag = noAt.hasSuffix(".zk.money")
                ? String(noAt.dropLast(".zk.money".count))
                : noAt
            return bareTag == needle
        }
    }

    @ViewBuilder
    private var contactsSection: some View {
        if trimmedQuery.isEmpty {
            recentContactsState
        } else {
            // Partial matches are still shown (so the user can tap an
            // existing contact whose tag/name contains the typed string),
            // but the Add panel is also rendered whenever there's no
            // *exact* tag match — otherwise tags that are substrings of
            // existing contacts (e.g. `@jo` vs an existing `@joseph`) have
            // no way to be added from this screen.
            VStack(alignment: .leading, spacing: 24) {
                if !filteredContacts.isEmpty {
                    searchMatchesState
                }
                if !hasExactTagMatch {
                    noMatchesState
                }
            }
        }
    }

    @ViewBuilder
    private var recentContactsState: some View {
        if contacts.isEmpty {
            emptyContactsState
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Text("Recent contacts")
                    .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                    .foregroundColor(AppTheme.secondaryText)

                contactsCard(recentContacts)

                // Only worth routing to the full Contacts page once the list
                // outgrows what's shown inline.
                if contacts.count > 3 {
                    Button(action: {
                        isSearchFocused = false
                        onGoToContactsTap?()
                    }) {
                        // Figma 7406-7619: underlined, centered, white.
                        Text("View all contacts")
                            .font(.scaledSen(14, weight: .medium, relativeTo: .body))
                            .underline()
                            .foregroundColor(AppTheme.primaryText)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 4)
                    }
                    .buttonStyle(ScaleButtonStyle())
                }
            }
        }
    }

    /// No-contacts state. Per Figma (node 5895-4669) this is a CTA card that
    /// routes to the Contacts page so the user can find a friend by @tag.
    private var emptyContactsState: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Contacts")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            Button(action: {
                isSearchFocused = false
                onGoToContactsTap?()
            }) {
                HStack(spacing: 12) {
                    ZStack {
                        UserSearchLineIconShape()
                            .fill(Color.white, style: FillStyle(eoFill: true))
                            .frame(width: 21, height: 24)
                    }
                    .frame(width: 44, height: 44)
                    .modifier(LiquidGlassCircleModifier(
                        fallbackColor: Color.white.opacity(0.2),
                        shadowColor: .black.opacity(0.1),
                        shadowRadius: 8.6
                    ))

                    VStack(alignment: .leading, spacing: 4) {
                        TitleGradientText(
                            text: "zk.money @tag",
                            font: .system(size: 16, weight: .medium)
                        )

                        Text("Find your friends unique payment tag")
                            .font(.appCaption)
                            .foregroundColor(AppTheme.secondaryText)
                    }

                    Spacer()

                    ChevronRightIconShape()
                        .fill(Color.white.opacity(0.5))
                        .frame(width: 5, height: 8.5)
                }
                .padding(.vertical, 4)
                .padding(12)
                .cardContainer()
            }
            .buttonStyle(ScaleButtonStyle())
            .accessibilityLabel("Find your friends by zk.money tag")
        }
    }

    private var searchMatchesState: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(filteredContacts.count == 1 ? "Contact" : "Contacts")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            contactsCard(filteredContacts)
        }
    }

    /// Resolution status for the current `trimmedQuery`. We only trust the
    /// VM's `resolveStatus` when its `resolvedTag` matches the on-screen
    /// query — otherwise treat as "still resolving" (the debounced request
    /// is in flight or the parent hasn't responded yet).
    private enum ResolveUIState {
        case resolving
        case found
        case notFound
    }

    private var resolveUIState: ResolveUIState {
        guard
            let resolvedTag = viewModel.resolvedTag,
            resolvedTag == trimmedQuery,
            let status = viewModel.resolveStatus
        else {
            return .resolving
        }
        switch status {
        case "found": return .found
        case "not_found": return .notFound
        default: return .resolving
        }
    }

    private var noMatchesState: some View {
        let uiState = resolveUIState
        let isSaving = viewModel.isSavingContact
        let saveError = viewModel.saveErrorMessage

        return VStack(alignment: .leading, spacing: 8) {
            Group {
                switch uiState {
                case .resolving:
                    resolveLookupCard
                case .found:
                    addContactCard(isSaving: isSaving)
                case .notFound:
                    noUserFoundCard
                }
            }

            if let saveError, !saveError.isEmpty {
                Text(saveError)
                    .font(.appCaption)
                    .foregroundColor(.red)
                    .padding(.horizontal, 4)
            }
        }
        // Debounce typing → ask the parent to resolve. SwiftUI re-runs the
        // task whenever `id` changes; the inner sleep absorbs rapid keystrokes
        // and `resolveRequestedForTag` guards against duplicate dispatches.
        .task(id: trimmedQuery) {
            let target = trimmedQuery
            guard !target.isEmpty else { return }
            try? await Task.sleep(nanoseconds: 350_000_000)
            guard target == trimmedQuery, resolveRequestedForTag != target else { return }
            resolveRequestedForTag = target
            onResolveTagRequest?(target)
        }
    }

    /// "Looking up @<tag>…" — shown while the debounce window is open or the
    /// parent's resolve RPC is in flight.
    private var resolveLookupCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Looking up")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            HStack(spacing: 12) {
                ZStack {
                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                }
                .frame(width: 44, height: 44)
                .modifier(LiquidGlassCircleModifier(
                    fallbackColor: Color.white.opacity(0.2),
                    shadowColor: .black.opacity(0.1),
                    shadowRadius: 8.6
                ))

                VStack(alignment: .leading, spacing: 4) {
                    TitleGradientText(
                        text: "Looking up @\(trimmedQuery)…",
                        font: .system(size: 16, weight: .medium)
                    )
                    Text("Checking if the tag is registered")
                        .font(.appCaption)
                        .foregroundColor(AppTheme.secondaryText)
                }

                Spacer()
            }
            .padding(.vertical, 4)
            .padding(12)
            .cardContainer()
        }
        .accessibilityLabel("Looking up @\(trimmedQuery)")
    }

    /// "Add @<tag> as a new contact" — shown after a successful resolve. Tap
    /// goes straight to save (no re-resolve, address is cached by the parent).
    private func addContactCard(isSaving: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Add")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            Button(action: {
                guard !isSaving else { return }
                isSearchFocused = false
                onAddContactTap?(searchText)
            }) {
                HStack(spacing: 12) {
                    ZStack {
                        if isSaving {
                            ProgressView()
                                .progressViewStyle(CircularProgressViewStyle(tint: .white))
                        } else {
                            PlusIconShape()
                                .fill(Color.white)
                                .frame(width: 15, height: 15)
                        }
                    }
                    .frame(width: 44, height: 44)
                    .modifier(LiquidGlassCircleModifier(
                        fallbackColor: Color.white.opacity(0.2),
                        shadowColor: .black.opacity(0.1),
                        shadowRadius: 8.6
                    ))

                    VStack(alignment: .leading, spacing: 4) {
                        TitleGradientText(
                            text: isSaving
                                ? "Adding @\(trimmedQuery)…"
                                : "Add @\(trimmedQuery) as a new contact",
                            font: .system(size: 16, weight: .medium)
                        )
                        Text(isSaving ? "Saving" : "Tag verified — tap to add")
                            .font(.appCaption)
                            .foregroundColor(AppTheme.secondaryText)
                    }

                    Spacer()

                    if !isSaving {
                        ChevronRightIconShape()
                            .fill(Color.white.opacity(0.5))
                            .frame(width: 5, height: 8.5)
                    }
                }
                .padding(.vertical, 4)
                .padding(12)
                .cardContainer()
            }
            .buttonStyle(ScaleButtonStyle())
            .disabled(isSaving)
            .accessibilityLabel(
                isSaving
                    ? "Adding @\(trimmedQuery)"
                    : "Add @\(trimmedQuery) as a new contact"
            )
        }
    }

    /// "No user found for @<tag>" — terminal state when the resolve RPC
    /// reports the tag is unregistered or retired.
    private var noUserFoundCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("No result")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            HStack(spacing: 12) {
                ZStack {
                    Image(systemName: "xmark")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white.opacity(0.7))
                }
                .frame(width: 44, height: 44)
                .modifier(LiquidGlassCircleModifier(
                    fallbackColor: Color.white.opacity(0.06),
                    shadowColor: .black.opacity(0.1),
                    shadowRadius: 8.6
                ))

                VStack(alignment: .leading, spacing: 4) {
                    Text("No user found for @\(trimmedQuery)")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundColor(.white)
                    Text("Double-check the tag and try again")
                        .font(.appCaption)
                        .foregroundColor(AppTheme.secondaryText)
                }

                Spacer()
            }
            .padding(.vertical, 4)
            .padding(12)
            .cardContainer()
        }
        .accessibilityLabel("No user found for @\(trimmedQuery)")
    }

    private func contactsCard(_ list: [ContactOption]) -> some View {
        VStack(spacing: 16) {
            ForEach(list) { contact in
                Button(action: {
                    isSearchFocused = false
                    onContactTap?(contact)
                }) {
                    ContactRowView(
                        tag: contact.tag,
                        name: contact.name,
                        isL1: contact.addressKind == "ethereum-l1"
                    )
                }
                .buttonStyle(ScaleButtonStyle())
            }
        }
        .padding(12)
        .cardContainer()
    }

    // MARK: - Other Payment Methods

    @ViewBuilder
    private var otherPaymentMethodsSection: some View {
        if viewModel.variant == "receive" {
            receiveOtherWaysSection
        } else {
            sendOtherMethodsSection
        }
    }

    // Receive frame: "Other ways to receive" — two cards. Icons + copy mirror
    // the (now-retired-for-this-entry) AddFundsSheet so the look is identical.
    private var receiveOtherWaysSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Other ways to receive money")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            // Figma 7406-7619: the icon sits in a 48pt purple→cyan gradient
            // circle (not the translucent-glass chrome the send cards use).
            paymentMethodCard(
                id: "ethereum-address",
                iconGradient: true,
                customIcon: {
                    Image("icon-wallet-line", bundle: NativeUIBundle.bundle)
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .foregroundColor(.white)
                        .frame(width: 24, height: 24)
                },
                title: "From an Ethereum address",
                description: "Receive from MetaMask, Coinbase, or any Ethereum wallet."
            )

            paymentMethodCard(
                id: "payment-link",
                iconGradient: true,
                customIcon: {
                    ChainLinkIconShape()
                        .fill(Color.white)
                        .frame(width: 22, height: 22)
                },
                title: "Via payment link",
                description: "Generate a shareable link. Anyone can pay you, no app needed."
            )
        }
    }

    // Send frame (7304-7588, "Send money"): "Other ways to send" — exactly two
    // cards, each with a 48pt purple→cyan gradient icon circle (matching the
    // receive frame's treatment). "Via payment link" routes to the send-side
    // escrow paylink intro; "To an Ethereum address" routes to the onchain
    // transfer (withdraw) chooser. The legacy "Claim payment link" card and the
    // "Coming soon" section are no longer surfaced here.
    private var sendOtherMethodsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Other ways to send")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            paymentMethodCard(
                id: "payment-link",
                iconGradient: true,
                customIcon: {
                    ChainLinkIconShape()
                        .fill(Color.white)
                        .frame(width: 22, height: 22)
                },
                title: "Via payment link",
                description: "Generate a shareable link. You can pay anyone, no app needed."
            )

            paymentMethodCard(
                id: "onchain-transfer",
                iconGradient: true,
                customIcon: {
                    Image("icon-wallet-line", bundle: NativeUIBundle.bundle)
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .foregroundColor(.white)
                        .frame(width: 24, height: 24)
                },
                title: "To an Ethereum address",
                description: "Send to MetaMask, Coinbase, or any Ethereum wallet."
            )
        }
    }

    // MARK: - Coming Soon

    private var comingSoonSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Coming soon")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            comingSoonMethodCard(
                title: "Bank Transfer",
                description: "Buy assets directly from your bank",
                icon: {
                    BankFillIconShape()
                        .fill(Color(hex: "#565656"), style: FillStyle(eoFill: true))
                        .frame(width: 18, height: 18)
                }
            )

            comingSoonMethodCard(
                title: "Pay to email",
                description: "Send or request link to someone's inbox",
                icon: {
                    MailLineIconShape()
                        .fill(Color(hex: "#565656"), style: FillStyle(eoFill: true))
                        .frame(width: 20, height: 18)
                }
            )
        }
    }

    private func comingSoonMethodCard<Icon: View>(
        title: String,
        description: String,
        @ViewBuilder icon: @escaping () -> Icon
    ) -> some View {
        PaymentCard {
            ListRow(
                title: title,
                subtitle: description,
                disabled: true,
                floatingTrailing: true,
                leading: {
                    DimMethodIconChrome(icon: icon)
                },
                trailing: {
                    ComingSoonPill()
                }
            )
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(title), coming soon")
    }

    /// Icon chrome for `paymentMethodCard`. Send cards use the translucent
    /// glass circle; receive cards (Figma 7406-7619) use a 48pt purple→cyan
    /// gradient circle.
    @ViewBuilder
    private func methodIconChrome<Icon: View>(
        gradient: Bool,
        @ViewBuilder icon: () -> Icon
    ) -> some View {
        if gradient {
            ZStack { icon() }
                .frame(width: 48, height: 48)
                .background(Circle().fill(AppTheme.purpleCyanGradient))
                .clipShape(Circle())
                .shadow(color: .black.opacity(0.1), radius: 8.6)
        } else {
            ZStack { icon() }
                .frame(width: 44, height: 44)
                .modifier(LiquidGlassCircleModifier(
                    fallbackColor: Color.white.opacity(0.2),
                    shadowColor: .black.opacity(0.1),
                    shadowRadius: 8.6
                ))
        }
    }

    private func paymentMethodCard<Icon: View>(
        id: String,
        iconGradient: Bool = false,
        @ViewBuilder customIcon: () -> Icon,
        title: String,
        description: String
    ) -> some View {
        Button(action: {
            onPaymentMethodTap?(id)
        }) {
            HStack(spacing: 12) {
                methodIconChrome(gradient: iconGradient, icon: customIcon)

                VStack(alignment: .leading, spacing: 4) {
                    TitleGradientText(
                        text: title,
                        font: .system(size: 16, weight: .medium)
                    )

                    Text(description)
                        .font(.appCaption)
                        .foregroundColor(AppTheme.secondaryText)
                }

                Spacer()

                ChevronRightIconShape()
                    .fill(Color.white.opacity(0.5))
                    .frame(width: 5, height: 8.5)
            }
            .padding(.vertical, 4)
            .padding(12)
            .cardContainer()
        }
        .buttonStyle(ScaleButtonStyle())
    }

}

// MARK: - Preview

private struct NewPaymentContentViewPreviewHost: View {
    let contacts: [ContactOption]
    var initialSearchText: String = ""
    var resolvedTag: String? = nil
    var resolveStatus: String? = nil
    var isSavingContact: Bool = false
    var saveErrorMessage: String? = nil
    var variant: String = "send"

    var body: some View {
        let vm = NewPaymentViewModel()
        vm.visible = true
        vm.showBack = true
        vm.variant = variant
        vm.contacts = contacts
        vm.resolvedTag = resolvedTag
        vm.resolveStatus = resolveStatus
        vm.isSavingContact = isSavingContact
        vm.saveErrorMessage = saveErrorMessage
        return ZStack(alignment: .bottom) {
            AppTheme.backgroundGradient.ignoresSafeArea()
            NewPaymentContentView(
                viewModel: vm,
                onBack: { print("back") },
                onContactTap: { c in print("contact_\(c.tag)") },
                onAddContactTap: { q in print("add_contact_\(q)") },
                onResolveTagRequest: { q in print("resolve_\(q)") },
                onGoToContactsTap: { print("go_to_contacts") },
                onPaymentMethodTap: { id in print("method_\(id)") },
                onDepositTap: { print("deposit") },
                initialSearchText: initialSearchText
            )

            TabBarShell(viewModel: Self.previewTabBarViewModel())
                .frame(height: 100)
        }
    }

    /// Standard 4-tab layout used in production. Lets the previews render
    /// with the same `TabBarShell` overlay React adds at runtime.
    private static func previewTabBarViewModel() -> TabBarViewModel {
        let vm = TabBarViewModel()
        vm.activeTab = "payments"
        vm.tabs = [
            TabConfig(name: "index", label: "Home", icon: "house.fill"),
            TabConfig(name: "activity", label: "Activity", icon: "clock.fill"),
            TabConfig(name: "payments", label: "Payments", icon: "arrow.up.arrow.down"),
            TabConfig(name: "profile", label: "Profile", icon: "person.crop.circle.fill"),
        ]
        return vm
    }
}

#Preview("Empty") {
    NewPaymentContentViewPreviewHost(contacts: [])
}

#Preview("With Contacts") {
    NewPaymentContentViewPreviewHost(contacts: [
        ContactOption(
            id: "1",
            name: "Alice",
            tag: "@alice",
            address: "0x1234abcd",
            addressKind: "tag"
        ),
        ContactOption(
            id: "2",
            name: "Bob",
            tag: "@bob",
            address: "0xdeadbeef",
            addressKind: "tag"
        ),
        ContactOption(
            id: "3",
            name: "Carol",
            tag: "@carol",
            address: "0xfeedface",
            addressKind: "tag"
        ),
    ])
}

#Preview("Receive money") {
    NewPaymentContentViewPreviewHost(
        contacts: [
            ContactOption(
                id: "1",
                name: "cyphergirl",
                tag: "@cyphergirl",
                address: "0x1234abcd",
                addressKind: "tag"
            ),
            ContactOption(
                id: "2",
                name: "theo",
                tag: "@theo",
                address: "0xdeadbeef",
                addressKind: "tag"
            ),
            ContactOption(
                id: "3",
                name: "niall",
                tag: "@niall",
                address: "0xfeedface",
                addressKind: "tag"
            ),
        ],
        variant: "receive"
    )
}

// MARK: Resolve-flow previews
//
// All three seed `searchText = "alice"`. With no local match, the view
// renders `noMatchesState` — whose UI then branches on `resolvedTag` /
// `resolveStatus`.

#Preview("Resolve — Looking up") {
    NewPaymentContentViewPreviewHost(
        contacts: [],
        initialSearchText: "alice",
        resolvedTag: nil,
        resolveStatus: nil
    )
}

#Preview("Resolve — Found (Add CTA)") {
    NewPaymentContentViewPreviewHost(
        contacts: [],
        initialSearchText: "alice",
        resolvedTag: "alice",
        resolveStatus: "found"
    )
}

#Preview("Resolve — Not found") {
    NewPaymentContentViewPreviewHost(
        contacts: [],
        initialSearchText: "alice",
        resolvedTag: "alice",
        resolveStatus: "not_found"
    )
}
