import SwiftUI

/// Full-screen list of saved contacts. Reachable from "Go to contacts" on the
/// New Payment screen. Has its own search field and an always-visible
/// "+ New Contact" CTA at the top of the list.
struct ContactsView: View {
    @ObservedObject var viewModel: ContactsViewModel

    var onBack: (() -> Void)?
    var onContactTap: ((ContactOption) -> Void)?
    var onAddContactTap: (() -> Void)?

    @State private var searchText: String = ""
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
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            VStack(spacing: 0) {
                ScreenNavBar(title: "Contacts", onLeading: {
                    isSearchFocused = false
                    animateOut()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                        onBack?()
                    }
                })
                .padding(.horizontal, 16)

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 16) {
                        searchBar
                        addContactCard
                        listSection
                    }
                    .padding(.horizontal, 24)
                    .padding(.top, 16)
                    .padding(.bottom, 48)
                }
                .scrollDismissesKeyboardCompat(.immediately)
            }
            // Tap outside any interactive element dismisses the keyboard.
            .contentShape(Rectangle())
            .onTapGesture { isSearchFocused = false }
        }
    }

    // MARK: - Search bar

    private var searchBar: some View {
        HStack(spacing: 8) {
            SearchIconShape()
                .fill(AppTheme.secondaryText)
                .frame(width: 18, height: 18)

            TextField("Search tag or name", text: $searchText)
                .font(.appBodyMedium)
                .foregroundColor(.white)
                .focused($isSearchFocused)
                .submitLabel(.search)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)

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
    }

    // MARK: - "+ New Contact" CTA (always visible)

    private var addContactCard: some View {
        Button(action: {
            isSearchFocused = false
            onAddContactTap?()
        }) {
            HStack(spacing: 12) {
                ZStack {
                    PlusIconShape()
                        .fill(Color.white)
                        .frame(width: 15, height: 15)
                }
                .frame(width: 44, height: 44)
                .modifier(LiquidGlassCircleModifier(
                    fallbackColor: Color.white.opacity(0.2),
                    shadowColor: .black.opacity(0.1),
                    shadowRadius: 8.6
                ))

                VStack(alignment: .leading, spacing: 4) {
                    TitleGradientText(
                        text: "New Contact",
                        font: .system(size: 16, weight: .medium)
                    )
                    Text("@tag, email")
                        .font(.appCaption)
                        .foregroundColor(AppTheme.secondaryText)
                }

                Spacer()

                Image(systemName: "chevron.right")
                    .font(.appCaptionMedium)
                    .foregroundColor(Color.white.opacity(0.5))
            }
            .padding(.vertical, 4)
            .padding(12)
            .cardContainer()
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityLabel("Add new contact")
    }

    // MARK: - List / empty / no-match

    @ViewBuilder
    private var listSection: some View {
        if viewModel.contacts.isEmpty {
            emptyState
        } else if filteredContacts.isEmpty {
            noMatchState
        } else {
            contactsList
        }
    }

    private var contactsList: some View {
        VStack(spacing: 16) {
            ForEach(filteredContacts) { contact in
                Button(action: {
                    isSearchFocused = false
                    onContactTap?(contact)
                }) {
                    ContactRowView(name: contact.name, tag: contact.tag)
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityLabel("Open \(contact.name)")
            }
        }
        .padding(12)
        .cardContainer()
    }

    private var emptyState: some View {
        Text("You have no contacts yet")
            .font(.appBodyMedium)
            .foregroundColor(AppTheme.secondaryText)
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(.vertical, 24)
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
        ContactOption(id: "3", name: "Carol Lee", tag: "@carol", address: "0x742d35Cc6634C0532925a3b844Bc9e7595f0bEb0", addressKind: "l1"),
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
