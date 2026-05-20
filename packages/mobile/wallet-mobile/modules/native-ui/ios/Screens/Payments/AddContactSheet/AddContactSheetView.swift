import SwiftUI
import Combine
import UIKit

class AddContactSheetViewModel: ObservableObject {
    @Published var visible: Bool = false {
        didSet {
            if visible != oldValue && visible {
                searchText = initialTag
            } else if visible != oldValue && !visible {
                searchText = ""
            }
        }
    }
    @Published var initialTag: String = ""
    @Published var isResolving: Bool = false
    @Published var errorMessage: String = ""
    @Published var savedContacts: [ContactOption] = []
    @Published var directoryContacts: [ContactOption] = []

    @Published var searchText: String = ""

    func setInitialTag(_ value: String) {
        let trimmed = value.trimmingCharacters(in: .whitespaces)
        initialTag = trimmed
        if !visible {
            searchText = trimmed
        }
    }
}

/// Bottom sheet for finding/adding a contact. Ported from ScreenTest's
/// `AddContactSheet.swift` — same four-state machine: empty / saved-only /
/// search-matches / no-results. Driven entirely by props from TS.
///
/// State machine:
///   • empty search + zero saved   → "You have no contacts yet"
///   • empty search + saved        → Recent (first 2) + Contacts (rest)
///   • search has matches          → "{N} Contact(s)" + "Not in your contacts"
///   • search has no matches       → "No results found" + "Add @&lt;q&gt;" CTA
///                                    + "Other payment methods"
struct AddContactSheetView: View {
    @ObservedObject var viewModel: AddContactSheetViewModel

    var onDismiss: (() -> Void)?
    /// User tapped a contact already in their contacts.
    var onContactTap: ((_ id: String, _ name: String, _ tag: String) -> Void)?
    /// User tapped a directory entry (not yet saved). Carries enough payload
    /// for the TS side to add it to ContactStorage directly without a
    /// resolveL2 round-trip — directory entries ship with addresses.
    var onDirectoryTap: ((_ id: String, _ name: String, _ tag: String) -> Void)?
    /// User tapped the scan button.
    var onScanTap: (() -> Void)?
    /// User tapped the "Add @&lt;query&gt; as a new contact" CTA in the
    /// no-results state. Carries the typed query as `tag`. TS resolves via
    /// TagService.
    var onSubmit: ((_ tag: String, _ name: String) -> Void)?
    /// User tapped "Payment link" in the no-results state.
    var onPaymentLinkTap: (() -> Void)?
    /// User tapped "Onchain transfer" in the no-results state.
    var onOnchainTransferTap: (() -> Void)?

    @FocusState private var isSearchFocused: Bool

    private var query: String {
        viewModel.searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private var savedMatches: [ContactOption] {
        guard !query.isEmpty else { return [] }
        return viewModel.savedContacts.filter { match($0, query) }
    }

    private var directoryMatches: [ContactOption] {
        guard !query.isEmpty else { return [] }
        let savedIds = Set(viewModel.savedContacts.map(\.id))
        return viewModel.directoryContacts
            .filter { !savedIds.contains($0.id) }
            .filter { match($0, query) }
    }

    private var hasAnyMatches: Bool {
        !savedMatches.isEmpty || !directoryMatches.isEmpty
    }

    private func match(_ c: ContactOption, _ q: String) -> Bool {
        let nameMatch = c.name.lowercased().contains(q)
        let tag = c.tag.lowercased()
        let tagNoAt = tag.hasPrefix("@") ? String(tag.dropFirst()) : tag
        return nameMatch || tag.contains(q) || tagNoAt.contains(q)
    }

    var body: some View {
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(body_)
    }

    private var body_: some View {
        ZStack(alignment: .bottom) {
            Color.black.opacity(0.6)
                .ignoresSafeArea()
                .onTapGesture {
                    if !viewModel.isResolving { onDismiss?() }
                }

            sheet
                .transition(.move(edge: .bottom))
        }
        .onChange(of: viewModel.visible) { newValue in
            if newValue {
                UIApplication.shared.sendAction(
                    #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil
                )
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                    isSearchFocused = true
                }
            } else {
                isSearchFocused = false
            }
        }
    }

    // MARK: - Sheet container

    private var sheet: some View {
        VStack(spacing: 0) {
            dragHandle
            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 24) {
                    titleBlock
                    searchRow
                    content
                }
                .padding(.horizontal, 24)
                .padding(.top, 4)
                .padding(.bottom, 48)
            }
            .scrollDismissesKeyboardCompat(.immediately)
        }
        .frame(maxHeight: UIScreen.main.bounds.height * 0.92)
        .background(
            RoundedRectangle(cornerRadius: 28, style: .continuous)
                .fill(Color(hex: "#0F0E18"))
                .ignoresSafeArea(edges: .bottom)
        )
        // Tap on any empty area of the sheet dismisses the search keyboard.
        // Button taps and the TextField focus tap are consumed by their own
        // gestures, so this only fires on truly empty regions.
        .contentShape(Rectangle())
        .onTapGesture { isSearchFocused = false }
    }

    private var dragHandle: some View {
        SheetDragHandle()
            .padding(.top, 8)
            .padding(.bottom, 16)
    }

    // MARK: - Title

    private var titleBlock: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Add new contact")
                .font(.appDisplay)
                .tracking(0.3)
                .foregroundStyle(AppTheme.titleTextGradient)
                .frame(maxWidth: .infinity, alignment: .leading)

            Text(subtitleAttributed)
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var subtitleAttributed: AttributedString {
        var bold = AttributeContainer()
        bold.font = .system(size: 14, weight: .bold)

        var result = AttributedString("Search by ")
        result += AttributedString("tag or email", attributes: bold)
        result += AttributedString(" or scan their ")
        result += AttributedString("QR code", attributes: bold)
        return result
    }

    // MARK: - Search row

    private var searchRow: some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                SearchIconShape()
                    .fill(AppTheme.secondaryText)
                    .frame(width: 18, height: 18)

                TextField("@tag or X handle", text: $viewModel.searchText)
                    .font(.appBodyMedium)
                    .foregroundColor(.white)
                    .focused($isSearchFocused)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)

                if !viewModel.searchText.isEmpty {
                    Button(action: { viewModel.searchText = "" }) {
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

            Button(action: { onScanTap?() }) {
                ScanIconShape()
                    .fill(AppTheme.secondaryText)
                    .frame(width: 18, height: 18)
            }
            .frame(width: 40, height: 40)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: Color.white.opacity(0.03),
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))
        }
    }

    // MARK: - Content (state machine)

    @ViewBuilder
    private var content: some View {
        if query.isEmpty {
            if viewModel.savedContacts.isEmpty {
                emptyState
            } else {
                savedContactsState
            }
        } else if hasAnyMatches {
            searchResultsState
        } else {
            noResultsState
        }
    }

    // MARK: - Empty (no contacts yet)

    private var emptyState: some View {
        Text("You have no contacts yet")
            .font(.appCaptionMedium)
            .foregroundColor(AppTheme.secondaryText)
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(.top, 8)
    }

    // MARK: - Saved contacts (no search)

    private var savedContactsState: some View {
        let recents = Array(viewModel.savedContacts.prefix(2))
        let rest = Array(viewModel.savedContacts.dropFirst(2))

        return VStack(spacing: 24) {
            section(label: "Recent contacts") {
                contactsCard(recents, isDirectory: false)
            }

            if !rest.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    sectionLabel("Contacts")
                    contactsCard(rest, isDirectory: false)
                }
            }
        }
    }

    // MARK: - Search results

    private var searchResultsState: some View {
        VStack(spacing: 24) {
            if !savedMatches.isEmpty {
                section(label: pluralize(count: savedMatches.count, singular: "Contact")) {
                    contactsCard(savedMatches, isDirectory: false)
                }
            }

            if !directoryMatches.isEmpty {
                section(label: "Not in your contacts") {
                    contactsCard(directoryMatches, isDirectory: true)
                }
            }
        }
    }

    // MARK: - No results

    private var noResultsState: some View {
        VStack(spacing: 24) {
            // Original ScreenTest "No results found" card.
            paymentCard {
                HStack(spacing: 12) {
                    ZStack {
                        Image(systemName: "xmark")
                            .font(.appBodySemibold)
                            .foregroundColor(.white)
                    }
                    .frame(width: 44, height: 44)
                    .modifier(LiquidGlassCircleModifier(
                        fallbackColor: Color.white.opacity(0.03),
                        shadowColor: .black.opacity(0.1),
                        shadowRadius: 8.6
                    ))

                    Text("No results found")
                        .font(.appCardTitleMedium)
                        .foregroundStyle(AppTheme.titleTextGradient)

                    Spacer(minLength: 0)
                }
            }

            // Manual add path — fills the gap left by the directory not
            // having an entry for the typed query. Fires `onSubmit` which TS
            // routes through TagService.resolveL2.
            Button(action: {
                let trimmed = viewModel.searchText.trimmingCharacters(in: .whitespaces)
                guard !trimmed.isEmpty else { return }
                onSubmit?(trimmed, "")
            }) {
                paymentCard {
                    HStack(spacing: 12) {
                        ZStack {
                            if viewModel.isResolving {
                                ProgressView()
                                    .progressViewStyle(CircularProgressViewStyle(tint: .white))
                                    .scaleEffect(0.8)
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
                                text: "Add @\(query) as a new contact",
                                font: .system(size: 16, weight: .medium)
                            )
                            if !viewModel.errorMessage.isEmpty {
                                Text(viewModel.errorMessage)
                                    .font(.appCaption)
                                    .foregroundColor(Color(hex: "#FF6B6B"))
                            } else {
                                Text("We'll resolve the tag for you")
                                    .font(.appCaption)
                                    .foregroundColor(AppTheme.secondaryText)
                            }
                        }

                        Spacer(minLength: 0)

                        Image(systemName: "chevron.right")
                            .font(.appCaptionMedium)
                            .foregroundColor(Color.white.opacity(0.5))
                    }
                }
            }
            .buttonStyle(ScaleButtonStyle())
            .disabled(viewModel.isResolving)

            VStack(alignment: .leading, spacing: 8) {
                sectionLabel("Other payment methods")

                paymentMethodCard(
                    systemIcon: "link",
                    title: "Payment link",
                    description: "Send or request a payment to anyone",
                    action: { onPaymentLinkTap?() }
                )

                paymentMethodCard(
                    systemIcon: "arrow.up.arrow.down",
                    title: "Onchain transfer",
                    description: "Deposit or withdraw USDC to any wallet",
                    action: { onOnchainTransferTap?() }
                )
            }
        }
    }

    // MARK: - Helpers

    private func section<Content: View>(label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionLabel(label)
            content()
        }
    }

    private func sectionLabel(_ text: String) -> some View {
        Text(text)
            .font(.appCaptionMedium)
            .foregroundColor(AppTheme.secondaryText)
    }

    private func contactsCard(_ contacts: [ContactOption], isDirectory: Bool) -> some View {
        VStack(spacing: 16) {
            ForEach(contacts) { contact in
                Button(action: {
                    isSearchFocused = false
                    if isDirectory {
                        onDirectoryTap?(contact.id, contact.name, contact.tag)
                    } else {
                        onContactTap?(contact.id, contact.name, contact.tag)
                    }
                }) {
                    ContactRowView(name: contact.name, tag: contact.tag)
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityLabel(isDirectory ? "Add \(contact.name)" : "Open \(contact.name)")
            }
        }
        .padding(12)
        .cardContainer()
    }

    private func paymentCard<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        content()
            .padding(.vertical, 4)
            .padding(12)
            .cardContainer()
    }

    private func paymentMethodCard(
        systemIcon: String,
        title: String,
        description: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            paymentCard {
                HStack(spacing: 12) {
                    ZStack {
                        Image(systemName: systemIcon)
                            .font(.appCardTitleMedium)
                            .foregroundColor(.white)
                    }
                    .frame(width: 44, height: 44)
                    .modifier(LiquidGlassCircleModifier(
                        fallbackColor: Color.white.opacity(0.2),
                        shadowColor: .black.opacity(0.1),
                        shadowRadius: 8.6
                    ))

                    VStack(alignment: .leading, spacing: 4) {
                        TitleGradientText(
                            text: title,
                            font: .system(size: 16, weight: .medium)
                        )
                        Text(description)
                            .font(.appCaption)
                            .foregroundColor(AppTheme.secondaryText)
                    }

                    Spacer(minLength: 0)

                    Image(systemName: "chevron.right")
                        .font(.appCaptionMedium)
                        .foregroundColor(Color.white.opacity(0.5))
                }
            }
        }
        .buttonStyle(ScaleButtonStyle())
    }

    private func pluralize(count: Int, singular: String) -> String {
        "\(count) \(singular)\(count == 1 ? "" : "s")"
    }
}

// MARK: - Preview

#Preview("Empty") {
    let vm = AddContactSheetViewModel()
    vm.visible = true
    return AddContactSheetView(
        viewModel: vm,
        onDismiss: { print("dismiss") },
        onContactTap: { _, _, _ in print("contact_tap") },
        onDirectoryTap: { _, _, _ in print("directory_tap") },
        onScanTap: { print("scan") },
        onSubmit: { _, _ in print("submit") },
        onPaymentLinkTap: { print("payment_link") },
        onOnchainTransferTap: { print("onchain_transfer") }
    )
}

#Preview("Saved Contacts") {
    let vm = AddContactSheetViewModel()
    vm.visible = true
    vm.savedContacts = [
        ContactOption(id: "1", name: "Alice Anderson", tag: "@alice", address: nil, addressKind: "aztec-l2"),
        ContactOption(id: "2", name: "Bob Brown", tag: "@bob", address: nil, addressKind: "aztec-l2"),
        ContactOption(id: "3", name: "Carol Chen", tag: "@carol", address: nil, addressKind: "aztec-l2"),
    ]
    return AddContactSheetView(
        viewModel: vm,
        onDismiss: { print("dismiss") }
    )
}

#Preview("No Results") {
    let vm = AddContactSheetViewModel()
    vm.visible = true
    vm.searchText = "honktheg00se"
    return AddContactSheetView(
        viewModel: vm,
        onDismiss: { print("dismiss") },
        onSubmit: { _, _ in print("submit") },
        onPaymentLinkTap: { print("payment_link") },
        onOnchainTransferTap: { print("onchain_transfer") }
    )
}
