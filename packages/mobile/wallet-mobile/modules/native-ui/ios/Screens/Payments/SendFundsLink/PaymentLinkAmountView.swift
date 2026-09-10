import SwiftUI
import UIKit

/// "Send money by paylink" — create-form step for the redesigned escrow paylink
/// flow (Figma nodes 7585:10551 / 10671). Visually mirrors the requester-side
/// `ReceiveMoneyLinkContentView` form (privacy banner → "Your address / Token /
/// Network" card → Amount chips + Note + Link expiration) and adds a **Protect
/// payment** section (Require email to claim). Holds its own `@State` for the
/// ephemeral inputs; "Create link" fires `onCreateLink` DIRECTLY — there is no
/// separate confirm sheet in the redesign (the previous amount → confirm →
/// create round-trip was dropped).
///
/// `onCreateLink` carries `(amount, note, expirationDays, protectionEnabled,
/// validationType, validationValue)` — the exact tuple `SendFundsLinkContentView`
/// forwards to the bridge `onSendTap` event, which the React layer hands to
/// `createDirectPaylink` / `createEmailPaylink`. Amount is REQUIRED (an escrow
/// can't be $0), so the CTA gates on a positive amount (+ a non-empty email when
/// protection is on).
struct PaymentLinkAmountView: View {
    var senderName: String
    var senderHandle: String
    /// The user's own pay-to identity, e.g. "honktheg00se.zk.money".
    var userAddress: String
    var balance: Double = 0
    /// Dev-only: offer the short-window `.testShort` expiry option. Set from
    /// `__DEV__` at the RN layer; false (and absent) in release.
    var showTestExpiryOption: Bool = false

    var onBack: () -> Void = {}
    var onHelp: () -> Void = {}
    /// (amount, note, expirationDays, protectionEnabled, validationType, validationValue)
    var onCreateLink: (String, String, Int, Bool, String, String) -> Void = { _, _, _, _, _, _ in }

    @State private var selectedChip: Int? = nil
    @State private var customAmount: String = ""
    @State private var note: String = ""
    @State private var expiration: PaymentLinkExpiration = .sevenDays
    @State private var expiryExpanded = false
    @State private var protectEnabled: Bool = false
    @State private var email: String = ""
    @FocusState private var customAmountFocused: Bool
    @FocusState private var noteFocused: Bool
    @FocusState private var emailFocused: Bool

    private let chipValues = [10, 25, 50]

    /// Effective amount string for the create payload ("" when none chosen).
    private var enteredAmount: String {
        if let chip = selectedChip { return String(chip) }
        return customAmount.trimmingCharacters(in: .whitespaces)
    }

    private var amountValue: Double {
        parseAmount(enteredAmount) ?? 0
    }

    private var canCreateLink: Bool {
        amountValue > 0 && (!protectEnabled || !email.trimmingCharacters(in: .whitespaces).isEmpty)
    }

    var body: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 40) {
                    VStack(spacing: 16) {
                        OnchainPrivacyBanner()
                        formCard
                    }
                    buttonsRow
                }
                .padding(.horizontal, 24)
                .padding(.top, 104)
                .padding(.bottom, 32)
            }

            topBar
        }
        .colorScheme(.dark)
    }

    // MARK: - Top Bar

    private var topBar: some View {
        ScreenNavBar(
            title: "Send money by paylink",
            onLeading: {
                dismissKeyboard()
                onBack()
            }
        ) {
            GlassCircleButton(action: onHelp, accessibilityLabel: "Help") {
                Image("icon-question-line", bundle: NativeUIBundle.bundle)
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 24, height: 24)
                    .foregroundColor(.white)
            }
        }
        .padding(.horizontal, 16)
        .background(alignment: .top) {
            AuroraTopBarBackdrop(maskFadeStart: 0.5)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }

    // MARK: - Form card

    private var formCard: some View {
        VStack(spacing: 24) {
            Text("Create your payment link")
                .font(.scaledSen(20, weight: .bold))
                .tracking(-0.22)
                .foregroundColor(AppTheme.primaryText)
                .multilineTextAlignment(.center)

            networkDetailCard

            VStack(spacing: 12) {
                amountField
                noteField
            }

            expiryField

            protectField
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 32)
        .frame(maxWidth: .infinity)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private var networkDetailCard: some View {
        VStack(spacing: 20) {
            detailRow(label: "Your address") {
                Text(userAddress)
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            detailRow(label: "Token") {
                HStack(spacing: 6) {
                    Image("dai-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 16, height: 16)
                    Text("DAI")
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                }
            }
            detailRow(label: "Network") {
                HStack(spacing: 6) {
                    Image("eth-network-icon", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 16, height: 16)
                        .clipShape(Circle())
                    Text("Ethereum")
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                }
            }
        }
        .padding(24)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
        )
    }

    // MARK: - Amount

    private var amountField: some View {
        VStack(alignment: .leading, spacing: 4) {
            // Required for an escrow link — the "(optional)" Figma label is
            // dropped (an escrow can't lock $0; the CTA gates on amount > 0).
            fieldLabel("Amount")
            HStack(spacing: 8) {
                ForEach(chipValues, id: \.self) { value in
                    amountChip(value)
                }
                customAmountChip
            }
        }
    }

    private func amountChip(_ value: Int) -> some View {
        let isSelected = selectedChip == value
        return Button(action: {
            selectedChip = value
            customAmount = ""
            dismissKeyboard()
        }) {
            Text("$\(value)")
                .font(.scaledSen(14, weight: .semibold))
                .foregroundColor(isSelected ? .white : AppTheme.secondaryText)
                .frame(maxWidth: .infinity)
                .frame(height: 48)
                .background(chipBackground(isSelected))
                .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(ScaleButtonStyle())
    }

    private var customAmountChip: some View {
        let isActive = selectedChip == nil && !customAmount.isEmpty
        return HStack(spacing: 2) {
            Text("$")
                .font(.scaledSen(14, weight: .medium))
                .foregroundColor(customAmount.isEmpty ? AppTheme.secondaryText : AppTheme.primaryText)
            TextField("", text: $customAmount)
                .font(.scaledSen(14, weight: .medium))
                .foregroundColor(AppTheme.primaryText)
                .keyboardType(.decimalPad)
                .focused($customAmountFocused)
                .tint(AppTheme.purpleAccent)
                .accessibilityIdentifier("paylink-amount-input")
                .onChange(of: customAmount) { newValue in
                    if !newValue.isEmpty { selectedChip = nil }
                }
        }
        .padding(.horizontal, 12)
        .frame(width: 120, height: 48)
        .background(chipBackground(isActive))
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .contentShape(Rectangle())
        .onTapGesture { customAmountFocused = true }
    }

    @ViewBuilder
    private func chipBackground(_ isSelected: Bool) -> some View {
        if isSelected {
            AppTheme.purpleCyanGradient
        } else {
            AppTheme.cardSurface
        }
    }

    // MARK: - Note

    /// The funding transfer's meta holds 48 UTF-8 bytes of memo beside the link's own lanes (sdk
    /// `PAYLINK_MEMO_MAX_BYTES`). Cut at a character boundary so typing can never overfill it.
    static func clampNote(_ text: String, maxBytes: Int = 48) -> String {
        var out = ""
        var bytes = 0
        for ch in text {
            bytes += ch.utf8.count
            if bytes > maxBytes { break }
            out.append(ch)
        }
        return out
    }

    private var noteField: some View {
        VStack(alignment: .leading, spacing: 4) {
            fieldLabel("Add note (optional)")
            ZStack(alignment: .leading) {
                if note.isEmpty {
                    Text("e.g. pizza dinner")
                        .font(.scaledSen(14, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                }
                TextField("", text: $note)
                    .font(.scaledSen(14, weight: .medium))
                    .foregroundColor(AppTheme.primaryText)
                    .tint(AppTheme.purpleAccent)
                    .focused($noteFocused)
                    .submitLabel(.done)
                    .onSubmit { noteFocused = false }
                    .onChange(of: note) { note = Self.clampNote($0) }
            }
            .padding(.horizontal, 12)
            .frame(height: 48)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(AppTheme.cardSurface)
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
    }

    // MARK: - Expiration

    private var expiryField: some View {
        VStack(alignment: .leading, spacing: 4) {
            fieldLabel("Link expiration")
            VStack(spacing: 8) {
                Button(action: {
                    dismissKeyboard()
                    withAnimation(.easeInOut(duration: 0.2)) { expiryExpanded.toggle() }
                }) {
                    HStack {
                        Text(expiration.label)
                            .font(.scaledSen(14, weight: .medium))
                            .foregroundColor(.white)
                        Spacer(minLength: 8)
                        Image("icon-arrow-down-s-line", bundle: NativeUIBundle.bundle)
                            .renderingMode(.template)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 24, height: 24)
                            .foregroundColor(.white)
                            .rotationEffect(.degrees(expiryExpanded ? 180 : 0))
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity)
                    .background(AppTheme.cardSurface)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("expiry-dropdown")

                if expiryExpanded {
                    VStack(spacing: 12) {
                        ForEach(
                            PaymentLinkExpiration.allCases.filter { $0 != .testShort || showTestExpiryOption },
                            id: \.self
                        ) { option in
                            Button(action: {
                                expiration = option
                                withAnimation(.easeInOut(duration: 0.2)) { expiryExpanded = false }
                            }) {
                                Text(option.label)
                                    .font(.scaledSen(14, weight: .medium))
                                    .foregroundColor(
                                        option == expiration ? AppTheme.primaryText : AppTheme.secondaryText
                                    )
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 12)
                                    .background(
                                        RoundedRectangle(cornerRadius: 12)
                                            .fill(option == expiration ? Color.white.opacity(0.05) : Color.clear)
                                    )
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("expiry-option-\(option.days)")
                        }
                    }
                    .padding(12)
                    .background(AppTheme.cardSurface)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                }
            }
        }
    }

    // MARK: - Protect payment

    private var protectField: some View {
        VStack(alignment: .leading, spacing: 4) {
            fieldLabel("Protect payment")
            VStack(spacing: 24) {
                HStack {
                    Text("Require email to claim")
                        .font(.scaledSen(14, weight: .medium))
                        .foregroundColor(AppTheme.primaryText)
                    Spacer(minLength: 8)
                    GradientToggle(isOn: $protectEnabled)
                        .accessibilityIdentifier("protection-toggle")
                }

                if protectEnabled {
                    ZStack(alignment: .leading) {
                        if email.isEmpty {
                            Text("example@email.com")
                                .font(.scaledSen(14, weight: .medium))
                                .foregroundColor(AppTheme.secondaryText)
                        }
                        TextField("", text: $email)
                            .font(.scaledSen(14, weight: .medium))
                            .foregroundColor(AppTheme.primaryText)
                            .keyboardType(.emailAddress)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                            .tint(AppTheme.purpleAccent)
                            .focused($emailFocused)
                            .submitLabel(.done)
                            .onSubmit { emailFocused = false }
                            .accessibilityIdentifier("validation-input")
                    }
                    .padding(.horizontal, 12)
                    .frame(height: 48)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(AppTheme.cardSurface)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                }
            }
            .padding(12)
            .background(AppTheme.cardSurface)
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
    }

    // MARK: - Bottom buttons (Back + Create link)

    private var buttonsRow: some View {
        HStack(spacing: 8) {
            Button(action: {
                dismissKeyboard()
                onBack()
            }) {
                Text("Back")
                    .font(.scaledSen(18, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 56)
                    .background(Color.white.opacity(0.1))
                    .clipShape(Capsule())
                    .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
            }
            .buttonStyle(ScaleButtonStyle())

            Button(action: {
                guard canCreateLink else { return }
                dismissKeyboard()
                onCreateLink(
                    canonicalAmountText(enteredAmount),
                    note.trimmingCharacters(in: .whitespaces),
                    expiration.days,
                    protectEnabled,
                    "email",
                    email.trimmingCharacters(in: .whitespaces)
                )
            }) {
                Text("Create link")
                    .font(.scaledSen(18, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 56)
                    .background(AppTheme.purpleCyanGradient)
                    .clipShape(Capsule())
                    .opacity(canCreateLink ? 1 : 0.5)
            }
            .buttonStyle(ScaleButtonStyle())
            .disabled(!canCreateLink)
            .accessibilityIdentifier("paylink-create-cta")
        }
    }

    // MARK: - Shared helpers

    private func fieldLabel(_ text: String) -> some View {
        Text(text)
            .font(.scaledSen(12, weight: .medium))
            .foregroundColor(AppTheme.secondaryText)
    }

    private func detailRow<Trailing: View>(
        label: String,
        @ViewBuilder trailing: () -> Trailing
    ) -> some View {
        HStack(spacing: 8) {
            Text(label)
                .font(.scaledSen(14))
                .foregroundColor(AppTheme.secondaryText)
            Spacer(minLength: 0)
            trailing()
        }
    }

    private func dismissKeyboard() {
        customAmountFocused = false
        noteFocused = false
        emailFocused = false
        UIApplication.shared.sendAction(
            #selector(UIResponder.resignFirstResponder),
            to: nil, from: nil, for: nil
        )
    }
}

// MARK: - Preview

#Preview("Protect off") {
    PaymentLinkAmountView(
        senderName: "Honk",
        senderHandle: "@honktheg00se",
        userAddress: "honktheg00se.zk.money",
        balance: 1234.56,
        onBack: { print("back") },
        onHelp: { print("help") },
        onCreateLink: { amount, note, days, prot, kind, val in
            print("create \(amount) \(note) \(days) \(prot) \(kind) \(val)")
        }
    )
}
