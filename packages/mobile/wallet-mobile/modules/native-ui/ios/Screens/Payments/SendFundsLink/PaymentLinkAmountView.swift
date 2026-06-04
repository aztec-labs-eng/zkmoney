import SwiftUI

/// Amount-entry screen for the redesigned paylink-create flow. Composes the
/// From card, Protect Payment toggle, Expiration picker, and Create link CTA.
/// Holds its own `@State` for amount + toggle + binding so the parent
/// `SendFundsLinkContentView` stays a routing shell.
struct PaymentLinkAmountView: View {
    var senderName: String
    var senderHandle: String
    var senderAvatarColors: [Color] = [AppTheme.purpleAccent, AppTheme.cyanAccent]
    var balance: Double = 0

    var onBack: () -> Void = {}
    var onHelp: () -> Void = {}
    var onLinkCreated: (PaymentLinkDraft) -> Void = { _ in }

    @State private var amountText: String = ""
    @State private var protectEnabled: Bool = false
    @State private var bindingType: PaymentBindingType = .email
    @State private var bindingValue: String = ""
    @State private var expirationOption: PaymentLinkExpiration = .sevenDays
    @State private var isExpirationExpanded: Bool = false
    @FocusState private var isAmountFocused: Bool

    private var amountValue: Double {
        Double(amountText.replacingOccurrences(of: ",", with: ".")) ?? 0
    }

    private var canCreateLink: Bool {
        amountValue > 0 && (!protectEnabled || !bindingValue.trimmingCharacters(in: .whitespaces).isEmpty)
    }

    var body: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 24) {
                    amountCard
                    protectPaymentSection
                    expirationSection
                }
                .padding(.horizontal, 24)
                .padding(.top, 104)
                .padding(.bottom, 24)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                bottomBar
            }

            topBar
        }
        .colorScheme(.dark)
        // Disable UIScrollView's `delaysContentTouches` so the Create-link
        // CTA and the amount chips respond immediately (see equivalent
        // comment in `ContactAmountFlowContentView`).
        .disableScrollViewTouchDelay()
        // Tap-outside-to-dismiss (see equivalent comment in
        // `ContactAmountFlowContentView`).
        .contentShape(Rectangle())
        .onTapGesture { isAmountFocused = false }
        // Defer the auto-focus by one frame so a race-mount — where this
        // view appears for one frame during a parent transition (e.g.
        // sibling-flow Done dispatching `visible: false` + `step:
        // "amount"` on the Expo bridge in non-deterministic order) —
        // doesn't pop the decimal-pad keyboard. `.task` is bound to the
        // view's lifetime, so the sleep is cancelled if the view
        // unmounts before it resolves and the focus assignment never
        // runs. Mirrors the focus-on-visible-change gating used by
        // `ContactAmountFlowContentView`.
        .task {
            try? await Task.sleep(nanoseconds: 100_000_000)
            if !Task.isCancelled {
                isAmountFocused = true
            }
        }
    }

    // MARK: - Top Bar

    private var topBar: some View {
        TopNavBar(
            title: "Payment link",
            leading: {
                TopNavIconButton(systemName: "arrow.left", accessibilityLabel: "Back", action: {
                    // Drop focus before navigating back so the decimal-pad
                    // keyboard dismisses immediately. Without this, if the
                    // surrounding navigator doesn't promptly tear down the
                    // amount surface, the numpad can linger on screen.
                    isAmountFocused = false
                    onBack()
                })
            },
            trailing: {
                TopNavIconButton(systemName: "questionmark", accessibilityLabel: "Help", action: onHelp)
            }
        )
        .background(alignment: .top) {
            AuroraTopBarBackdrop(maskFadeStart: 0.5)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }

    // MARK: - Amount Card (editable)

    private var amountCard: some View {
        AmountSourceCard(
            senderName: senderName,
            senderHandle: senderHandle,
            senderAvatarColors: senderAvatarColors,
            balance: balance,
            amount: { amountField }
        )
        .contentShape(Rectangle())
        .onTapGesture { isAmountFocused = true }
    }

    private var amountField: some View {
        HStack(spacing: 0) {
            Text("-$")
            ZStack(alignment: .trailing) {
                // Always-visible display so the amount stays readable when
                // the decimal-pad is dismissed (see equivalent comment in
                // `ContactAmountFlowContentView.negativeAmountField`).
                Text(amountText.isEmpty ? "0.00" : amountText)
                    .foregroundColor(
                        amountText.isEmpty ? AppTheme.secondaryText : AppTheme.primaryText
                    )
                    .opacity(isAmountFocused ? 0 : 1)

                TextField("0.00", text: $amountText)
                    .keyboardType(.decimalPad)
                    .multilineTextAlignment(.trailing)
                    .focused($isAmountFocused)
                    .fixedSize(horizontal: true, vertical: false)
                    .opacity(isAmountFocused ? 1 : 0)
                    .accessibilityIdentifier("paylink-amount-input")
            }
        }
        .tint(AppTheme.purpleAccent)
    }

    // MARK: - Protect Payment

    private var protectPaymentSection: some View {
        ProtectPaymentSection(
            isOn: $protectEnabled,
            bindingType: $bindingType,
            bindingValue: $bindingValue
        )
    }

    // MARK: - Expiration

    private var expirationSection: some View {
        ExpirationDurationPicker(
            selection: $expirationOption,
            isExpanded: $isExpirationExpanded
        )
    }

    // MARK: - Bottom bar (CTA + chips above keyboard)

    private var bottomBar: some View {
        VStack(spacing: 12) {
            PrimaryGradientButton(title: "Create link") {
                guard canCreateLink else { return }
                isAmountFocused = false
                onLinkCreated(currentDraft)
            }
            .opacity(canCreateLink ? 1 : 0.3)
            .disabled(!canCreateLink)
            .accessibilityIdentifier("paylink-create-cta")

            AmountChipRow(values: [10, 25, 50, 250]) { value in
                amountText = String(value)
                // Defer focus by one runloop tick so it survives the
                // body-level tap-outside gesture if both fire in the same
                // frame (see equivalent comment in
                // `ContactAmountFlowContentView`).
                DispatchQueue.main.async {
                    isAmountFocused = true
                }
            }
        }
        .padding(.horizontal, 24)
        .padding(.top, 12)
        // Push the chips/CTA above the iPhone home-indicator gesture zone
        // (see equivalent comment in `ContactAmountFlowContentView`).
        .padding(.bottom, 40)
        .background(AppTheme.surfaceDark.opacity(0.95))
    }

    private var currentDraft: PaymentLinkDraft {
        PaymentLinkDraft(
            amount: amountValue,
            senderName: senderName,
            senderHandle: senderHandle,
            isProtected: protectEnabled,
            bindingType: bindingType,
            bindingValue: bindingValue.trimmingCharacters(in: .whitespaces),
            expiration: expirationOption
        )
    }
}

// MARK: - Protect Payment Section

/// "Protect Payment" toggle + (when on) binding-type chips + binding field.
struct ProtectPaymentSection: View {
    @Binding var isOn: Bool
    @Binding var bindingType: PaymentBindingType
    @Binding var bindingValue: String

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeaderWithInfo(text: "Protect Payment")

            VStack(spacing: 24) {
                HStack {
                    Text("Require validation to claim")
                        .font(.appBodyMedium)
                        .foregroundColor(.white)
                    Spacer(minLength: 8)
                    GradientToggle(isOn: $isOn)
                        .accessibilityIdentifier("protection-toggle")
                }
                .padding(.vertical, 4)

                if isOn {
                    bindToBlock
                    valueBlock
                }
            }
            .padding(12)
            .cardContainer()
        }
    }

    private var bindToBlock: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Bind payment to")
                .font(.appCaptionMedium)
                .foregroundColor(AppTheme.secondaryText)

            HStack(spacing: 12) {
                // X-handle binding is hidden until the claim path supports it
                // (the TS side currently rejects `validationType == "x"` with
                // "x protection not yet supported"). The `.xHandle` enum case
                // and bridge plumbing are left intact — re-add the chip below
                // to bring it back once backend support lands.
                BindingChip(
                    title: PaymentBindingType.email.label,
                    isSelected: bindingType == .email,
                    accessibilityIdentifier: "pill-email",
                    action: { bindingType = .email }
                )
                Spacer(minLength: 0)
            }
        }
    }

    private var valueBlock: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(bindingType.fieldLabel)
                .font(.appCaptionMedium)
                .foregroundColor(AppTheme.secondaryText)

            BindingField(
                text: $bindingValue,
                placeholder: bindingType.placeholder,
                keyboardType: bindingType.keyboardType
            )
        }
    }
}

// MARK: - Section header with info chip

/// Tiny header row (`label  ⓘ`) used above amount-entry sections.
struct SectionHeaderWithInfo: View {
    let text: String

    var body: some View {
        HStack(spacing: 4) {
            Text(text)
                .font(.appCaptionMedium)
                .foregroundColor(AppTheme.secondaryText)
            Image(systemName: "info.circle")
                .font(.appMicro)
                .foregroundColor(AppTheme.secondaryText)
        }
    }
}

// MARK: - Binding chip

private struct BindingChip: View {
    let title: String
    let isSelected: Bool
    let accessibilityIdentifier: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.appBodySemibold)
                .foregroundColor(.white)
                .padding(.horizontal, 24)
                .padding(.vertical, 8)
                .background(background)
                .clipShape(Capsule())
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityIdentifier(accessibilityIdentifier)
    }

    @ViewBuilder
    private var background: some View {
        if isSelected {
            AppTheme.purpleCyanGradient
        } else {
            Color.white.opacity(0.05)
        }
    }
}

// MARK: - Binding field

private struct BindingField: View {
    @Binding var text: String
    let placeholder: String
    var keyboardType: UIKeyboardType = .default

    var body: some View {
        ZStack(alignment: .leading) {
            if text.isEmpty {
                Text(placeholder)
                    .font(.appBodyMedium)
                    .foregroundColor(AppTheme.secondaryText)
            }
            TextField("", text: $text)
                .font(.appBodyMedium)
                .foregroundColor(.white)
                .keyboardType(keyboardType)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .tint(AppTheme.purpleAccent)
                .accessibilityIdentifier("validation-input")
        }
        .padding(.vertical, 4)
        .padding(12)
        .cardContainer()
    }
}

// MARK: - Expiration Duration Picker

/// Expiration-Duration field. Tap to toggle a list of expiration options;
/// selecting one collapses the list and updates the binding.
struct ExpirationDurationPicker: View {
    @Binding var selection: PaymentLinkExpiration
    @Binding var isExpanded: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHeaderWithInfo(text: "Expiration Duration")

            collapsedRow

            if isExpanded {
                expandedList
            }
        }
    }

    private var collapsedRow: some View {
        Button(action: {
            withAnimation(.easeInOut(duration: 0.2)) { isExpanded.toggle() }
        }) {
            HStack {
                Text(selection.label)
                    .font(.appBodyMedium)
                    .foregroundColor(.white)
                Spacer(minLength: 8)
                Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                    .font(.appBodyMedium)
                    .foregroundColor(.white)
            }
            .padding(.vertical, 4)
            .padding(12)
            .cardContainer()
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("expiry-dropdown")
    }

    private var expandedList: some View {
        VStack(spacing: 0) {
            ForEach(PaymentLinkExpiration.allCases, id: \.self) { option in
                Button(action: {
                    selection = option
                    withAnimation(.easeInOut(duration: 0.2)) { isExpanded = false }
                }) {
                    HStack {
                        Text(option.label)
                            .font(.appBodyMedium)
                            .foregroundColor(option == selection ? AppTheme.primaryText : AppTheme.secondaryText)
                        Spacer(minLength: 0)
                    }
                    .padding(.vertical, 12)
                    .padding(.horizontal, 12)
                    .background(
                        RoundedRectangle(cornerRadius: 12)
                            .fill(option == selection ? Color.white.opacity(0.05) : Color.clear)
                    )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("expiry-option-\(option.days)")
            }
        }
        .padding(12)
        .cardContainer()
    }
}

// MARK: - Preview

#Preview {
    PaymentLinkAmountView(
        senderName: "Honk",
        senderHandle: "@honktheg00se",
        balance: 1234.56,
        onBack: { print("back") },
        onHelp: { print("help") },
        onLinkCreated: { _ in print("link_created") }
    )
}
