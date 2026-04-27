import SwiftUI

/// Amount-entry screen for the redesigned paylink-create flow. Composes the
/// From card, Protect Payment toggle, Expiration picker, and Create link CTA.
/// Holds its own `@State` for amount + toggle + binding so the parent
/// `SendFundsLinkContentView` stays a routing shell.
struct PaymentLinkAmountView: View {
    var senderName: String
    var senderHandle: String
    var senderAvatarColors: [Color] = [Color(hex: "#A000FF"), Color(hex: "#0099FF")]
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
                .padding(.top, 24)
                .padding(.bottom, 24)
            }
            .padding(.top, 80)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                bottomBar
            }

            topBar
        }
        .colorScheme(.dark)
        .onAppear { isAmountFocused = true }
    }

    // MARK: - Top Bar

    private var topBar: some View {
        TopNavBar(
            title: "Payment link",
            leading: {
                TopNavIconButton(systemName: "arrow.left", accessibilityLabel: "Back", action: onBack)
            },
            trailing: {
                TopNavIconButton(systemName: "questionmark", accessibilityLabel: "Help", action: onHelp)
            }
        )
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
            TextField("0.00", text: $amountText)
                .keyboardType(.decimalPad)
                .multilineTextAlignment(.trailing)
                .focused($isAmountFocused)
                .fixedSize(horizontal: true, vertical: false)
                .accessibilityIdentifier("paylink-amount-input")
        }
        .tint(Color(hex: "#A000FF"))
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
            }
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 12)
        .background(Color(hex: "#070707").opacity(0.95))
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
                        .font(.system(size: 14, weight: .medium))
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
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(Color.white.opacity(0.05))
            )
        }
    }

    private var bindToBlock: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Bind payment to")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color(hex: "#BFC2D7"))

            HStack(spacing: 12) {
                BindingChip(
                    title: PaymentBindingType.xHandle.label,
                    isSelected: bindingType == .xHandle,
                    accessibilityIdentifier: "pill-x",
                    action: { bindingType = .xHandle }
                )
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
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color(hex: "#BFC2D7"))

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
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color(hex: "#BFC2D7"))
            Image(systemName: "info.circle")
                .font(.system(size: 11, weight: .medium))
                .foregroundColor(Color(hex: "#BFC2D7"))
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
                .font(.system(size: 14, weight: .semibold))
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
            LinearGradient(
                colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
                startPoint: .leading,
                endPoint: .trailing
            )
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
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(Color(hex: "#BFC2D7"))
            }
            TextField("", text: $text)
                .font(.system(size: 14, weight: .medium))
                .foregroundColor(.white)
                .keyboardType(keyboardType)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .tint(Color(hex: "#A000FF"))
                .accessibilityIdentifier("validation-input")
        }
        .padding(.vertical, 4)
        .padding(12)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.05))
        )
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
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(.white)
                Spacer(minLength: 8)
                Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(.white)
            }
            .padding(.vertical, 4)
            .padding(12)
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(Color.white.opacity(0.05))
            )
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
                            .font(.system(size: 14, weight: .medium))
                            .foregroundColor(option == selection ? Color(hex: "#FDFDFD") : Color(hex: "#BFC2D7"))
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
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.05))
        )
    }
}
