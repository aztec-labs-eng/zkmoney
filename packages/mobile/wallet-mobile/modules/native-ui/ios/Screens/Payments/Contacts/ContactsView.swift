import SwiftUI

/// Full-screen list of saved contacts. Reachable from "Go to contacts" on the
/// New Payment screen. Shows a search field, a QR scan button, and the full
/// contact list under an "All contacts" header — matches Figma 5603:2222.
struct ContactsView: View {
    @ObservedObject var viewModel: ContactsViewModel

    var onBack: (() -> Void)?
    var onContactTap: ((ContactOption) -> Void)?
    var onAddContactTap: (() -> Void)?
    /// Top-right QR button (Figma 7446-*): the "show my QR / @tag" entry.
    /// Optional — wired from the bridge when a destination exists; the button
    /// renders regardless so the header matches the design.
    var onShowMyCode: (() -> Void)?

    @State private var searchText: String = ""
    @State private var showingScanner: Bool = false
    @FocusState private var isSearchFocused: Bool

    private var filteredContacts: [ContactOption] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return viewModel.contacts }
        return viewModel.contacts.filter {
            let name = $0.name.lowercased()
            let tag = $0.tag.lowercased()
            let address = ($0.address ?? "").lowercased()
            let tagNoAt = tag.hasPrefix("@") ? String(tag.dropFirst()) : tag
            return name.contains(q) || tag.contains(q) || tagNoAt.contains(q) || address.contains(q)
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
        VStack(alignment: .leading, spacing: 8) {
            Text("All contacts")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            if viewModel.contacts.isEmpty {
                emptyState
            } else if filteredContacts.isEmpty {
                noMatchState
            } else {
                contactsList
            }
        }
    }

    private var contactsList: some View {
        VStack(spacing: 16) {
            ForEach(filteredContacts) { contact in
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

    private var noMatchState: some View {
        Text("No contacts match")
            .font(.appBodyMedium)
            .foregroundColor(AppTheme.secondaryText)
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(.vertical, 24)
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
            onAddContactTap: { print("add_contact") }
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
            onAddContactTap: { print("add_contact") }
        )
    }
}
