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
        // Always mirror to `searchText`. Both `initialTag` and `visible`
        // arrive in the same render from TS's `open(tag)` call, but Expo
        // wraps each Prop in `DispatchQueue.main.async`, so the order in
        // which they reach the main queue is non-deterministic. If
        // `visible` lands first, its `didSet` reads a still-empty
        // `initialTag` and clears `searchText`; the subsequent
        // `setInitialTag` then has to (re-)apply the prefilled value
        // unconditionally, otherwise the user lands on an empty search
        // field even though TS passed the typed query.
        searchText = trimmed
    }
}

// MARK: - Wrapper (scrim + sheet animation, mirrors AddressEntrySheetWrapperView)

struct AddContactSheetView: View {
    @ObservedObject var viewModel: AddContactSheetViewModel

    var onDismiss: (() -> Void)?
    var onContactTap: ((_ id: String, _ name: String, _ tag: String) -> Void)?
    var onDirectoryTap: ((_ id: String, _ name: String, _ tag: String) -> Void)?
    var onSubmit: ((_ tag: String, _ name: String) -> Void)?

    @State private var scrimOpacity: Double = 0
    @State private var sheetOffset: CGFloat = UIScreen.main.bounds.height
    @State private var dragOffset: CGFloat = 0
    @State private var pendingDismissWork: DispatchWorkItem?

    var body: some View {
        ZStack {
            Color.black
                .opacity(scrimOpacity)
                .onTapGesture {
                    if !viewModel.isResolving { animateDismiss() }
                }

            VStack {
                Spacer()

                AddContactSheetContentView(
                    viewModel: viewModel,
                    onContactTap: { id, name, tag in
                        onContactTap?(id, name, tag)
                        animateDismiss()
                    },
                    onDirectoryTap: { id, name, tag in
                        onDirectoryTap?(id, name, tag)
                        animateDismiss()
                    },
                    onSubmit: { tag, name in
                        // Don't animate-dismiss here: the TS hook drives
                        // `visible=false` on success, which routes through
                        // `.onChange(of: viewModel.visible)` below. Dismissing
                        // optimistically would hide the in-flight resolve and
                        // any error state surfaced inside the manual-add card.
                        onSubmit?(tag, name)
                    }
                )
                .offset(y: sheetOffset + max(dragOffset, 0))
                .gesture(
                    DragGesture()
                        .onChanged { value in
                            if value.translation.height > 0 && !viewModel.isResolving {
                                dragOffset = value.translation.height
                            }
                        }
                        .onEnded { value in
                            if viewModel.isResolving {
                                withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) {
                                    dragOffset = 0
                                }
                                return
                            }
                            if value.translation.height > 100
                                || value.predictedEndTranslation.height > 200
                            {
                                animateDismiss()
                            } else {
                                withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) {
                                    dragOffset = 0
                                }
                            }
                        }
                )
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(scrimOpacity > 0)
        .onChange(of: viewModel.visible) { newValue in
            if newValue {
                animateIn()
            } else if scrimOpacity > 0 {
                animateDismiss()
            }
        }
    }

    private func animateIn() {
        pendingDismissWork?.cancel()
        pendingDismissWork = nil

        withAnimation(.easeOut(duration: 0.3)) {
            scrimOpacity = 0.85
        }
        withAnimation(.spring(response: 0.45, dampingFraction: 0.92)) {
            sheetOffset = 0
        }
    }

    private func animateDismiss() {
        pendingDismissWork?.cancel()

        // Resign whatever owns the keyboard before the sheet animates away,
        // otherwise a stuck keyboard sits on top of the screen we're returning
        // to (mirrors the comment in `AddressEntrySheetWrapperView`).
        UIApplication.shared.sendAction(
            #selector(UIResponder.resignFirstResponder),
            to: nil, from: nil, for: nil
        )

        withAnimation(.easeIn(duration: 0.2)) {
            scrimOpacity = 0
        }
        withAnimation(.spring(response: 0.3, dampingFraction: 0.95)) {
            sheetOffset = UIScreen.main.bounds.height
            dragOffset = 0
        }

        let work = DispatchWorkItem { [self] in
            onDismiss?()
        }
        pendingDismissWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
    }
}

// MARK: - Content
//
// Bottom-sheet for finding/adding a contact. Same four-state machine:
//   • empty search + zero saved   → "You have no contacts yet"
//   • empty search + saved        → Recent (first 2) + Contacts (rest)
//   • search has matches          → "{N} Contact(s)" + "Not in your contacts"
//   • search has no matches       → "No results found" + "Add @<q>" CTA

private struct AddContactSheetContentView: View {
    @ObservedObject var viewModel: AddContactSheetViewModel

    var onContactTap: ((_ id: String, _ name: String, _ tag: String) -> Void)?
    var onDirectoryTap: ((_ id: String, _ name: String, _ tag: String) -> Void)?
    var onSubmit: ((_ tag: String, _ name: String) -> Void)?

    @FocusState private var isSearchFocused: Bool
    @State private var showingScanner: Bool = false

    private var safeAreaBottom: CGFloat {
        guard let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let window = windowScene.windows.first else { return 34 }
        return window.safeAreaInsets.bottom
    }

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
                .padding(.bottom, safeAreaBottom + 24)
            }
            .scrollDismissesKeyboardCompat(.immediately)
        }
        .frame(maxWidth: .infinity)
        .frame(maxHeight: UIScreen.main.bounds.height * 0.92)
        .background(AppTheme.background)
        .clipShape(TopRoundedRectangle(radius: 24))
        .shadow(color: .black.opacity(0.5), radius: 26, x: 0, y: 0)
        // Tap on any empty area of the sheet dismisses the search keyboard.
        .contentShape(Rectangle())
        .onTapGesture { isSearchFocused = false }
        .onChange(of: viewModel.visible) { newValue in
            if newValue {
                UIApplication.shared.sendAction(
                    #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil
                )
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                    isSearchFocused = true
                }
            } else {
                isSearchFocused = false
            }
        }
    }

    // MARK: - Drag handle

    private var dragHandle: some View {
        Capsule()
            .fill(Color.white.opacity(0.3))
            .frame(width: 36, height: 5)
            .padding(.top, 8)
            .padding(.bottom, 12)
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

                // Overlay-placeholder pattern (mirrors NewPaymentContentView's
                // searchBar) so the placeholder text uses
                // `AppTheme.secondaryText` instead of SwiftUI's default near-
                // invisible placeholder color.
                ZStack(alignment: .leading) {
                    if viewModel.searchText.isEmpty {
                        Text("@tag or X handle")
                            .font(.appBodyMedium)
                            .foregroundColor(AppTheme.secondaryText)
                    }
                    TextField("", text: $viewModel.searchText)
                        .font(.appBodyMedium)
                        .foregroundColor(.white)
                        .focused($isSearchFocused)
                        .submitLabel(.search)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                }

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
            .fullScreenCover(isPresented: $showingScanner) {
                QRScannerView(
                    onClose: { showingScanner = false },
                    onScanResult: { payload in
                        viewModel.searchText = payload
                        showingScanner = false
                    }
                )
            }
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

            // Manual add path — fills the gap left by the directory not having
            // an entry for the typed query. Fires `onSubmit`; TS routes through
            // TagService.resolveL2.
            Button(action: {
                let trimmed = viewModel.searchText.trimmingCharacters(in: .whitespaces)
                guard !trimmed.isEmpty else { return }
                isSearchFocused = false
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

    private func pluralize(count: Int, singular: String) -> String {
        "\(count) \(singular)\(count == 1 ? "" : "s")"
    }
}

// MARK: - Preview

private struct AddContactSheetPreviewHost: View {
    let savedContacts: [ContactOption]
    let initialSearch: String
    @StateObject private var vm = AddContactSheetViewModel()

    var body: some View {
        ZStack {
            AppTheme.backgroundGradient.ignoresSafeArea()
            AddContactSheetView(
                viewModel: vm,
                onDismiss: { print("dismiss") },
                onContactTap: { id, _, _ in print("contact_tap_\(id)") },
                onDirectoryTap: { id, _, _ in print("directory_tap_\(id)") },
                onSubmit: { tag, _ in print("submit_\(tag)") }
            )
        }
        .onAppear {
            vm.savedContacts = savedContacts
            vm.searchText = initialSearch
            vm.visible = true
        }
    }
}

#Preview("Empty") {
    AddContactSheetPreviewHost(savedContacts: [], initialSearch: "")
}

#Preview("Saved Contacts") {
    AddContactSheetPreviewHost(
        savedContacts: [
            ContactOption(id: "1", name: "Alice Anderson", tag: "@alice", address: nil, addressKind: "aztec-l2"),
            ContactOption(id: "2", name: "Bob Brown", tag: "@bob", address: nil, addressKind: "aztec-l2"),
            ContactOption(id: "3", name: "Carol Chen", tag: "@carol", address: nil, addressKind: "aztec-l2"),
        ],
        initialSearch: ""
    )
}

#Preview("No Results") {
    AddContactSheetPreviewHost(savedContacts: [], initialSearch: "honktheg00se")
}
