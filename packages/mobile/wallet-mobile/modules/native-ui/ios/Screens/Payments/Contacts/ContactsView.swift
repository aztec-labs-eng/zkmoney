import SwiftUI

/// Full-screen list of saved contacts. Reachable from "Go to contacts" on the
/// New Payment screen. Shows a search field, a QR scan button, and the full
/// contact list under an "All contacts" header — matches Figma 5603:2222.
struct ContactsView: View {
    @ObservedObject var viewModel: ContactsViewModel

    var onBack: (() -> Void)?
    var onContactTap: ((ContactOption) -> Void)?
    /// Tap on the "Add @<tag> as a new contact" CTA in the no-local-match
    /// panel. Carries the typed query. The parent uses the already-resolved
    /// address (see `resolveStatus`) to write through ContactStorage — no
    /// re-RPC.
    var onAddContactTap: ((String) -> Void)?
    /// Fires (debounced ~350ms) when the search query doesn't match any local
    /// contact — asks the parent to resolve the tag on-chain so the panel can
    /// switch between "Looking up…", "Add @<tag>", and "No user found for
    /// @<tag>". Mirrors `NewPaymentContentView`.
    var onResolveTagRequest: ((String) -> Void)?
    /// Top-right QR button (Figma 7446-*): the "show my QR / @tag" entry.
    /// Optional — wired from the bridge when a destination exists; the button
    /// renders regardless so the header matches the design.
    var onShowMyCode: (() -> Void)?

    @State private var searchText: String = ""
    @State private var showingScanner: Bool = false
    @FocusState private var isSearchFocused: Bool

    /// Tag the view has most recently dispatched `onResolveTagRequest` for.
    /// Guards against re-firing the same request when SwiftUI re-runs the
    /// debounce `.task` block.
    @State private var resolveRequestedForTag: String = ""

    private var trimmedQuery: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private var filteredContacts: [ContactOption] {
        let q = trimmedQuery
        guard !q.isEmpty else { return viewModel.contacts }
        return viewModel.contacts.filter {
            let name = $0.name.lowercased()
            let tag = $0.tag.lowercased()
            let address = ($0.address ?? "").lowercased()
            let tagNoAt = tag.hasPrefix("@") ? String(tag.dropFirst()) : tag
            return name.contains(q) || tag.contains(q) || tagNoAt.contains(q) || address.contains(q)
        }
    }

    /// True if any existing L2 contact's bare tag (case-insensitive, `@` and
    /// `.zk.money` stripped) equals the typed query. Substring matches don't
    /// count — `jo` doesn't exactly match `joseph`, so `@jo` can still be
    /// added. L1 contacts are skipped: their "tag" is a truncated address.
    private var hasExactTagMatch: Bool {
        let needle = trimmedQuery.hasPrefix("@")
            ? String(trimmedQuery.dropFirst())
            : trimmedQuery
        guard !needle.isEmpty else { return false }
        return viewModel.contacts.contains { contact in
            if contact.addressKind == "ethereum-l1" { return false }
            let lowered = contact.tag.lowercased()
            let noAt = lowered.hasPrefix("@") ? String(lowered.dropFirst()) : lowered
            let bareTag = noAt.hasSuffix(".zk.money")
                ? String(noAt.dropLast(".zk.money".count))
                : noAt
            return bareTag == needle
        }
    }

    var body: some View {
        // Tab-root pattern matching `NewPaymentContentView` /
        // `ContactDetailContentView` — gate on `viewModel.visible` with no
        // `ModalContainerView` wrapper so the screen uses the same
        // `AuroraBackground` as the rest of the app instead of the modal's
        // dark + radial-purple stack.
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
                }
                .padding(.horizontal, 24)
                .padding(.top, 100)
                // Matches `NewPaymentContentView` — clears the floating
                // `TabBarShell` overlay so the last row is fully visible.
                .padding(.bottom, 140)
            }
            .scrollDismissesKeyboardCompat(.immediately)

            ScreenNavBar(
                title: "Contacts",
                onLeading: {
                    isSearchFocused = false
                    onBack?()
                },
                trailing: {
                    // Figma 7446-*: 40pt purple→cyan gradient circle with the
                    // qr-code-line glyph (exact Figma SVG → icon-qr-code-line).
                    Button(action: {
                        isSearchFocused = false
                        onShowMyCode?()
                    }) {
                        Image("icon-qr-code-line", bundle: NativeUIBundle.bundle)
                            .renderingMode(.template)
                            .resizable()
                            .scaledToFit()
                            .foregroundColor(.white)
                            .frame(width: 24, height: 24)
                            .frame(width: 40, height: 40)
                            .background(Circle().fill(AppTheme.purpleCyanGradient))
                            .clipShape(Circle())
                            .shadow(color: .black.opacity(0.1), radius: 5.5)
                    }
                    .buttonStyle(ScaleButtonStyle())
                    .accessibilityLabel("Show my QR code")
                    .accessibilityIdentifier("contacts-my-qr")
                }
            )
            .padding(.horizontal, 16)
            .background(alignment: .top) {
                AuroraTopBarBackdrop(maskFadeStart: 0.5)
                    .ignoresSafeArea(edges: .top)
                    .allowsHitTesting(false)
            }
        }
        // Tap outside any interactive element dismisses the keyboard.
        .contentShape(Rectangle())
        .onTapGesture { isSearchFocused = false }
    }

    // MARK: - Search bar (with QR scan button)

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
                    Button(action: { searchText = "" }) {
                        Image(systemName: "xmark.circle.fill")
                            .font(.appBody)
                            .foregroundColor(.white.opacity(0.5))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear search")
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
            .accessibilityIdentifier("contacts-scan")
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

    // MARK: - Contacts section (header + list / empty / no-match)

    @ViewBuilder
    private var contactsSection: some View {
        if trimmedQuery.isEmpty {
            allContactsState
        } else {
            // A search may partially match saved contacts (shown) while still
            // having no *exact* tag match — in which case we also render the
            // resolve panel so an unsaved @tag can be looked up + added, the
            // same behaviour as the Send/Receive picker.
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

    private var searchMatchesState: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(filteredContacts.count == 1 ? "Contact" : "Contacts")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            contactsList(filteredContacts)
        }
    }

    private var allContactsState: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("All contacts")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            if viewModel.contacts.isEmpty {
                emptyState
            } else {
                contactsList(viewModel.contacts)
            }
        }
    }

    private func contactsList(_ list: [ContactOption]) -> some View {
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
                .accessibilityLabel("Open \(contact.name)")
            }
        }
        .padding(12)
        .cardContainer()
    }

    private var emptyState: some View {
        ContactsEmptyState()
    }

    // MARK: - Resolve panel (unsaved @tag lookup + inline add)

    /// Resolution status for the current `trimmedQuery`. We only trust the
    /// VM's `resolveStatus` when its `resolvedTag` matches the on-screen query
    /// — otherwise treat as "still resolving" (the debounced request is in
    /// flight or the parent hasn't responded yet). Mirrors
    /// `NewPaymentContentView`.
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
}

// MARK: - Preview

#Preview("Empty") {
    let vm = ContactsViewModel()
    vm.visible = true
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ContactsView(
            viewModel: vm,
            onBack: { print("back") },
            onContactTap: { c in print("contact_\(c.name)") },
            onAddContactTap: { q in print("add_contact_\(q)") },
            onResolveTagRequest: { q in print("resolve_\(q)") }
        )
    }
}

#Preview("With Contacts") {
    let vm = ContactsViewModel()
    vm.visible = true
    vm.contacts = [
        ContactOption(id: "1", name: "Alice Cooper", tag: "@alice", address: nil, addressKind: nil),
        ContactOption(id: "2", name: "Bob Smith", tag: "@bob", address: nil, addressKind: nil),
        // Labelled L1 wallet — shows the saved label over the address.
        ContactOption(id: "l1:rainbow:0x742d", name: "My cold wallet", tag: "0x742d...bEb0", address: "0x742d35Cc6634C0532925a3b844Bc9e7595f0bEb0", addressKind: "ethereum-l1"),
        // Unknown L1 wallet (no saved label) — falls back to the address.
        ContactOption(id: "l1:unknown:0x9aE2", name: "External Wallet", tag: "0x9aE2...1C7d", address: "0x9aE2f1c4b3D6789012345678901234567890C71d", addressKind: "ethereum-l1"),
        ContactOption(id: "4", name: "David Kim", tag: "@davidk", address: nil, addressKind: nil),
    ]
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ContactsView(
            viewModel: vm,
            onBack: { print("back") },
            onContactTap: { c in print("contact_\(c.name)") },
            onAddContactTap: { q in print("add_contact_\(q)") },
            onResolveTagRequest: { q in print("resolve_\(q)") }
        )
    }
}
