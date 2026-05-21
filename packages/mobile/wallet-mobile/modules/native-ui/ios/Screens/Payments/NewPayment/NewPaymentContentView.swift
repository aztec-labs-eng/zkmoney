import SwiftUI

// MARK: - New Payment Content View

struct NewPaymentContentView: View {
    @ObservedObject var viewModel: NewPaymentViewModel
    var onBack: (() -> Void)?
    var onContactTap: ((ContactOption) -> Void)?
    /// Fires when the user taps "+ New Contact" or the "Add @&lt;tag&gt; as a new
    /// contact" CTA. Carries the current `searchText` so the sheet can pre-fill
    /// `initialTag`.
    var onAddContactTap: ((String) -> Void)?
    var onGoToContactsTap: (() -> Void)?
    var onPaymentMethodTap: ((String) -> Void)?
    var onDepositTap: (() -> Void)?

    @State private var searchText: String = ""
    @State private var showingScanner: Bool = false
    @FocusState private var isSearchFocused: Bool

    private var contacts: [ContactOption] { viewModel.contacts }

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
                    comingSoonSection
                }
                .padding(.horizontal, 24)
                .padding(.top, 100)
                .padding(.bottom, 140)
            }
            // Drop the keyboard as soon as the user starts scrolling so
            // it doesn't sit on top of the list during browsing.
            .scrollDismissesKeyboardCompat(.immediately)

            ScreenNavBar(
                title: "New payment",
                onLeading: viewModel.showBack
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
                        Text("Search @tag, name or wallet")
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

    @ViewBuilder
    private var contactsSection: some View {
        if trimmedQuery.isEmpty {
            recentContactsState
        } else if !filteredContacts.isEmpty {
            searchMatchesState
        } else {
            noMatchesState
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

                contactsCard(contacts)

                Button(action: {
                    isSearchFocused = false
                    onGoToContactsTap?()
                }) {
                    Text("Go to contacts")
                        .font(.appCaption)
                        .foregroundColor(AppTheme.secondaryText)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 4)
                }
                .buttonStyle(ScaleButtonStyle())
            }
        }
    }

    private var emptyContactsState: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Contacts")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            Text("You have no contacts yet")
                .font(.appCaptionMedium)
                .foregroundColor(AppTheme.secondaryText)
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.vertical, 16)
                .cardContainer()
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

    private var noMatchesState: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Add")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            Button(action: {
                isSearchFocused = false
                onAddContactTap?(searchText)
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
                            text: "Add @\(trimmedQuery) as a new contact",
                            font: .system(size: 16, weight: .medium)
                        )
                        Text("We'll resolve the tag for you")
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
            .accessibilityLabel("Add @\(trimmedQuery) as a new contact")
        }
    }

    private func contactsCard(_ list: [ContactOption]) -> some View {
        VStack(spacing: 16) {
            ForEach(list) { contact in
                Button(action: {
                    isSearchFocused = false
                    onContactTap?(contact)
                }) {
                    ContactRowView(name: contact.name, tag: contact.tag)
                }
                .buttonStyle(ScaleButtonStyle())
            }
        }
        .padding(12)
        .cardContainer()
    }

    // MARK: - Other Payment Methods

    private var otherPaymentMethodsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Other payment methods")
                .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                .foregroundColor(AppTheme.secondaryText)

            paymentMethodCard(
                id: "payment-link",
                customIcon: {
                    ChainLinkIconShape()
                        .fill(Color.white)
                        .frame(width: 20, height: 20)
                },
                title: "Payment link",
                description: "Send or request a payment to anyone"
            )

            paymentMethodCard(
                id: "onchain-transfer",
                customIcon: {
                    Image("usdc-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(width: 44, height: 44)
                        .clipShape(Circle())
                },
                title: "Onchain transfer",
                description: "Deposit or withdraw USDC to any wallet"
            )

            paymentMethodCard(
                id: "claim-paylink",
                customIcon: {
                    DepositTrayIconShape()
                        .fill(Color.white)
                        .frame(width: 20, height: 20)
                },
                title: "Claim payment link",
                description: "Redeem a link someone sent you"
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

    private func paymentMethodCard<Icon: View>(
        id: String,
        @ViewBuilder customIcon: () -> Icon,
        title: String,
        description: String
    ) -> some View {
        Button(action: {
            onPaymentMethodTap?(id)
        }) {
            HStack(spacing: 12) {
                ZStack {
                    customIcon()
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

    var body: some View {
        let vm = NewPaymentViewModel()
        vm.visible = true
        vm.showBack = true
        vm.contacts = contacts
        return ZStack(alignment: .bottom) {
            AppTheme.backgroundGradient.ignoresSafeArea()
            NewPaymentContentView(
                viewModel: vm,
                onBack: { print("back") },
                onContactTap: { c in print("contact_\(c.tag)") },
                onAddContactTap: { q in print("add_contact_\(q)") },
                onGoToContactsTap: { print("go_to_contacts") },
                onPaymentMethodTap: { id in print("method_\(id)") },
                onDepositTap: { print("deposit") }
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
