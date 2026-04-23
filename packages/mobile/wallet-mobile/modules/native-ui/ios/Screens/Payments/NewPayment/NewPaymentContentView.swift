import SwiftUI

// MARK: - Contact data model

struct ContactOption: Identifiable {
    let id: String
    let name: String
    let tag: String
}

// MARK: - New Payment Content View

struct NewPaymentContentView: View {
    @ObservedObject var viewModel: NewPaymentViewModel
    var onBack: (() -> Void)?
    var onContactTap: ((String, String, String) -> Void)?
    var onNewContactTap: ((String, String) -> Void)?  // (tag, name)
    var onGoToContactsTap: (() -> Void)?
    var onPaymentMethodTap: ((String) -> Void)?
    var onDepositTap: (() -> Void)?

    @State private var searchText: String = ""
    @FocusState private var isSearchFocused: Bool

    @State private var showAddContact: Bool = false
    @State private var addContactName: String = ""
    @State private var addContactTag: String = ""
    @FocusState private var isAddContactNameFocused: Bool
    @FocusState private var isAddContactTagFocused: Bool

    private var contacts: [ContactOption] { viewModel.contacts }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            VStack(spacing: 0) {
                ScreenNavBar(title: "New Payment", onLeading: {
                    animateOut()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                        onBack?()
                    }
                })
                .padding(.horizontal, 16)

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 24) {
                        searchBar
                        recentContactsSection
                        addSection
                        otherPaymentMethodsSection
                        depositFundsSection
                    }
                    .padding(.horizontal, 24)
                    .padding(.top, 24)
                    .padding(.bottom, 48)
                }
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

                TextField("Search tag or email", text: $searchText)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(.white)
                    .focused($isSearchFocused)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)

                if !searchText.isEmpty {
                    Button(action: {
                        searchText = ""
                    }) {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 14))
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

            Button(action: {}) {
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

    // MARK: - Recent Contacts

    private var recentContactsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Recent contacts")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)

            VStack(spacing: 16) {
                ForEach(contacts) { contact in
                    Button(action: {
                        onContactTap?(contact.id, contact.name, contact.tag)
                    }) {
                        contactRow(contact: contact)
                    }
                    .buttonStyle(ScaleButtonStyle())
                }
            }
            .padding(12)
            .background(Color.white.opacity(0.05))
            .clipShape(RoundedRectangle(cornerRadius: 12))

            Button(action: {
                onGoToContactsTap?()
            }) {
                Text("Go to contacts")
                    .font(.system(size: 12))
                    .foregroundColor(AppTheme.secondaryText)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 4)
            }
            .buttonStyle(ScaleButtonStyle())
        }
    }

    private func contactRow(contact: ContactOption) -> some View {
        ContactRowView(name: contact.name, tag: contact.tag)
    }

    // MARK: - Add Section

    private var addSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Add")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)

            if showAddContact {
                addContactInputView
            } else {
                Button(action: {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        showAddContact = true
                    }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                        isAddContactNameFocused = true
                    }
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
                                .font(.system(size: 12))
                                .foregroundColor(AppTheme.secondaryText)
                        }

                        Spacer()

                        Image(systemName: "chevron.right")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundColor(Color.white.opacity(0.5))
                    }
                    .padding(.vertical, 4)
                    .padding(12)
                    .background(Color.white.opacity(0.05))
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(ScaleButtonStyle())
            }
        }
        .onChange(of: viewModel.addContactState) { newState in
            if newState == "success" {
                withAnimation(.easeInOut(duration: 0.2)) {
                    showAddContact = false
                    addContactName = ""
                    addContactTag = ""
                }
            }
        }
    }

    private var addContactInputView: some View {
        VStack(spacing: 8) {
            VStack(spacing: 0) {
                // Name field
                HStack(spacing: 8) {
                    Image(systemName: "person")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                        .frame(width: 20)

                    TextField("Name (optional)", text: $addContactName)
                        .font(.system(size: 16, weight: .medium))
                        .foregroundColor(.white)
                        .focused($isAddContactNameFocused)
                        .submitLabel(.next)
                        .autocorrectionDisabled()
                        .onSubmit { isAddContactTagFocused = true }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)

                Divider()
                    .background(Color.white.opacity(0.1))

                // Tag field
                HStack(spacing: 8) {
                    Text("@")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                        .frame(width: 20)

                    TextField("tag", text: $addContactTag)
                        .font(.system(size: 16, weight: .medium))
                        .foregroundColor(.white)
                        .focused($isAddContactTagFocused)
                        .submitLabel(.done)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .onSubmit { submitAddContact() }

                    if viewModel.addContactState == "resolving" {
                        ProgressView()
                            .progressViewStyle(CircularProgressViewStyle(tint: .white))
                            .scaleEffect(0.8)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .background(Color.white.opacity(0.05))
            .clipShape(RoundedRectangle(cornerRadius: 12))

            // Action buttons
            HStack(spacing: 8) {
                Button(action: {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        showAddContact = false
                        addContactName = ""
                        addContactTag = ""
                    }
                }) {
                    Text("Cancel")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                        .padding(.horizontal, 20)
                        .padding(.vertical, 10)
                        .background(Color.white.opacity(0.05))
                        .clipShape(Capsule())
                }

                Spacer()

                Button(action: { submitAddContact() }) {
                    Text("Add Contact")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(.white)
                        .padding(.horizontal, 20)
                        .padding(.vertical, 10)
                        .background(addContactTag.isEmpty ? Color.white.opacity(0.1) : Color(red: 0.35, green: 0.37, blue: 0.78))
                        .clipShape(Capsule())
                }
                .disabled(addContactTag.isEmpty || viewModel.addContactState == "resolving")
            }

            if !viewModel.addContactError.isEmpty {
                Text(viewModel.addContactError)
                    .font(.system(size: 12))
                    .foregroundColor(Color(red: 0.9, green: 0.4, blue: 0.5))
                    .padding(.horizontal, 4)
            }
        }
    }

    private func submitAddContact() {
        let tag = addContactTag.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !tag.isEmpty else { return }
        guard viewModel.addContactState != "resolving" else { return }
        let name = addContactName.trimmingCharacters(in: .whitespacesAndNewlines)
        onNewContactTap?(tag, name)
    }

    // MARK: - Other Payment Methods

    private var otherPaymentMethodsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Other payment methods")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)

            paymentMethodCard(
                id: "payment-link",
                systemIcon: "link",
                title: "Create payment link",
                description: "Send or request a payment to anyone"
            )

            paymentMethodCard(
                id: "claim-paylink",
                systemIcon: "arrow.down.circle",
                title: "Claim payment link",
                description: "Paste a link to claim funds"
            )

            paymentMethodCard(
                id: "pay-to-email",
                systemIcon: "envelope",
                title: "Pay to email",
                description: "Send or request link to someone's inbox"
            )

            paymentMethodCard(
                id: "pay-to-x",
                customIcon: {
                    Text("\u{1D54F}")
                        .font(.system(size: 16, weight: .bold))
                        .foregroundColor(.white)
                },
                title: "Pay to X handle",
                description: "Send or request link to someone's X"
            )

            paymentMethodCard(
                id: "send-to-l1",
                systemIcon: "arrow.up.right",
                title: "Send to L1 address",
                description: "Withdraw to an Ethereum address"
            )
        }
    }

    private func paymentMethodCard(
        id: String,
        systemIcon: String,
        title: String,
        description: String
    ) -> some View {
        paymentMethodCard(
            id: id,
            customIcon: {
                Image(systemName: systemIcon)
                    .font(.system(size: 16, weight: .medium))
                    .foregroundColor(.white)
            },
            title: title,
            description: description
        )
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
                        .font(.system(size: 12))
                        .foregroundColor(AppTheme.secondaryText)
                }

                Spacer()

                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(Color.white.opacity(0.5))
            }
            .padding(.vertical, 4)
            .padding(12)
            .background(Color.white.opacity(0.05))
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(ScaleButtonStyle())
    }

    // MARK: - Deposit Funds

    private var depositFundsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Deposit funds")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)

            Button(action: {
                onDepositTap?()
            }) {
                HStack(spacing: 12) {
                    Image("usdc-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(width: 44, height: 44)
                        .clipShape(Circle())

                    VStack(alignment: .leading, spacing: 4) {
                        TitleGradientText(
                            text: "Onchain deposit",
                            font: .system(size: 16, weight: .medium)
                        )

                        Text("Transfer USDC from your wallet")
                            .font(.system(size: 12))
                            .foregroundColor(AppTheme.secondaryText)
                    }

                    Spacer()

                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(Color.white.opacity(0.5))
                }
                .padding(.vertical, 4)
                .padding(12)
                .background(Color.white.opacity(0.05))
                .clipShape(RoundedRectangle(cornerRadius: 12))
            }
            .buttonStyle(ScaleButtonStyle())
        }
    }
}
