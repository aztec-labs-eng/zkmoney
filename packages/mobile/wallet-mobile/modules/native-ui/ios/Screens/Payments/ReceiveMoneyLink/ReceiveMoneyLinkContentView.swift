import SwiftUI
import UIKit

/// "Request money by paylink" — the requester-side payment-link flow (Figma nodes
/// 7406:7050 form / 7406:7051 result). One screen with an internal `step` switch:
///
///   form   — collect an OPTIONAL amount / note / expiry for a link that lets
///            anyone pay the user's @tag (Token BOLD, Network Ethereum ERC20).
///   result — show the generated link as a QR with Share / Copy.
///
/// Requester-side UI only: the link string is generated client-side by the React
/// `useReceiveMoneyLink` hook (no backend write, no escrow contract). What
/// happens when someone OPENS the link (payment routing) is deferred — see
/// DESIGN.md §3.4. This is NOT the send-side escrow paylink.
struct ReceiveMoneyLinkContentView: View {
    @ObservedObject var viewModel: ReceiveMoneyLinkViewModel
    var onBack: (() -> Void)?
    /// (amount, note, expirationDays) — fired on "Create link".
    var onCreateLink: ((String, String, Int) -> Void)?
    var onCopyLink: (() -> Void)?
    var onShareLink: (() -> Void)?

    // Form-input state lives here (not in a child subview) so it survives the
    // form↔result step switch: the user can pop Back and keep their entries.
    @State private var selectedChip: Int? = nil
    @State private var customAmount: String = ""
    @State private var note: String = ""
    /// Days until expiry; 0 is the bridge sentinel for the ~5-min test window.
    @State private var expirationDays = 7
    @State private var expiryExpanded = false
    @State private var showCustomExpirySheet = false
    @State private var customDaysText = ""
    @State private var showExpiryInfo = false
    @FocusState private var customAmountFocused: Bool
    @FocusState private var noteFocused: Bool

    private let chipValues = [10, 25, 50]
    private let expiryPresetDays = [7, 30]

    /// Effective amount string for the create payload ("" when none chosen).
    private var enteredAmount: String {
        if let chip = selectedChip { return String(chip) }
        return canonicalAmountText(customAmount.trimmingCharacters(in: .whitespaces))
    }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { _ in
            ZStack(alignment: .top) {
                AuroraBackground()

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(spacing: 40) {
                        VStack(spacing: 16) {
                            OnchainPrivacyBanner()
                            if viewModel.step == "result" {
                                resultCard
                            } else {
                                formCard
                            }
                        }

                        if viewModel.step != "result" {
                            formButtonsRow
                        }
                    }
                    .padding(.horizontal, 24)
                    .padding(.top, 96)
                    .padding(.bottom, 32)
                }
                .scrollDismissesKeyboardCompat(.immediately)
                .contentShape(Rectangle())
                .onTapGesture { dismissKeyboard() }

                ScreenNavBar(
                    title: "Request money by paylink",
                    onLeading: { onBack?() }
                ) {
                    GlassCircleButton(action: {}, accessibilityLabel: "Help") {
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
        }
        .disableScrollViewTouchDelay()
        .sheet(isPresented: $showCustomExpirySheet) {
            customExpirySheet
                .appSheetPresentation(detentHeight: 320)
        }
        .onChange(of: viewModel.visible) { isVisible in
            // Reset the form for the next entry so a reopen always starts clean.
            if !isVisible {
                selectedChip = nil
                customAmount = ""
                note = ""
                expirationDays = 7
                expiryExpanded = false
                showCustomExpirySheet = false
                customDaysText = ""
                showExpiryInfo = false
            }
        }
    }

    // MARK: - Form (step "form")

    private var formCard: some View {
        VStack(spacing: 24) {
            Text("New payment link")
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
                Text(viewModel.userAddress)
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            detailRow(label: "Token") {
                HStack(spacing: 6) {
                    Image("bold-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 16, height: 16)
                    Text("BOLD")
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

    private var amountField: some View {
        VStack(alignment: .leading, spacing: 4) {
            fieldLabel("Amount (optional)")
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
                // Kill inherited animations so the selection swap renders instantly.
                .transaction { $0.animation = nil }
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
                .onChange(of: customAmount) { newValue in
                    if !newValue.isEmpty { selectedChip = nil }
                }
        }
        .padding(.horizontal, 12)
        .frame(width: 120, height: 48)
        .background(chipBackground(isActive))
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .transaction { $0.animation = nil }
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
            }
            .padding(.horizontal, 12)
            .frame(height: 48)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(AppTheme.cardSurface)
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
    }

    private var expiryField: some View {
        VStack(alignment: .leading, spacing: 4) {
            fieldLabel("Link expiration")
            VStack(spacing: 8) {
                Button(action: {
                    dismissKeyboard()
                    withAnimation(.easeInOut(duration: 0.2)) { expiryExpanded.toggle() }
                }) {
                    HStack {
                        Text(expirationLabel)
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

                if expiryExpanded {
                    VStack(spacing: 12) {
                        ForEach(expiryPresetDays, id: \.self) { days in
                            expiryOptionRow(
                                label: "Expire in \(days) days",
                                isSelected: expirationDays == days
                            ) { expirationDays = days }
                        }
                        if viewModel.showTestExpiryOption {
                            expiryOptionRow(
                                label: "Expire in ~5 min (test)",
                                isSelected: expirationDays == 0
                            ) { expirationDays = 0 }
                        }
                        expiryOptionRow(label: "Custom…", isSelected: isCustomExpiry) {
                            customDaysText = ""
                            showCustomExpirySheet = true
                        }
                    }
                    .padding(12)
                    .background(AppTheme.cardSurface)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                }
            }
        }
    }

    private var isCustomExpiry: Bool {
        expirationDays != 0 && !expiryPresetDays.contains(expirationDays)
    }

    private var expirationLabel: String {
        if expirationDays == 0 { return "Expire in ~5 min (test)" }
        return expirationDays == 1 ? "Expire in 1 day" : "Expire in \(expirationDays) days"
    }

    private func expiryOptionRow(
        label: String,
        isSelected: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: {
            action()
            withAnimation(.easeInOut(duration: 0.2)) { expiryExpanded = false }
        }) {
            Text(label)
                .font(.scaledSen(14, weight: .medium))
                .foregroundColor(isSelected ? AppTheme.primaryText : AppTheme.secondaryText)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .background(
                    RoundedRectangle(cornerRadius: 12)
                        .fill(isSelected ? Color.white.opacity(0.05) : Color.clear)
                )
        }
        .buttonStyle(.plain)
    }

    /// Valid custom day count, 1 to 365; nil while the input is invalid.
    private var customDays: Int? {
        guard let days = Int(customDaysText.trimmingCharacters(in: .whitespaces)),
              (1...365).contains(days) else { return nil }
        return days
    }

    private var customExpirySheet: some View {
        VStack(alignment: .leading, spacing: 16) {
            SheetDragHandle()

            Text("Custom expiry")
                .font(.scaledSen(20, weight: .bold))
                .foregroundColor(AppTheme.primaryText)

            ZStack(alignment: .leading) {
                if customDaysText.isEmpty {
                    Text("Number of days")
                        .font(.scaledSen(14, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                }
                TextField("", text: $customDaysText)
                    .font(.scaledSen(14, weight: .medium))
                    .foregroundColor(AppTheme.primaryText)
                    .keyboardType(.numberPad)
                    .tint(AppTheme.purpleAccent)
            }
            .padding(.horizontal, 12)
            .frame(height: 48)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(AppTheme.cardSurface)
            .clipShape(RoundedRectangle(cornerRadius: 12))

            Text("1 to 365 days")
                .font(.scaledSen(12))
                .foregroundColor(AppTheme.secondaryText)

            Spacer(minLength: 8)

            HStack(spacing: 8) {
                Button(action: { showCustomExpirySheet = false }) {
                    Text("Cancel")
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
                    guard let days = customDays else { return }
                    expirationDays = days
                    showCustomExpirySheet = false
                }) {
                    Text("Set")
                        .font(.scaledSen(18, weight: .semibold))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 56)
                        .background(AppTheme.purpleCyanGradient)
                        .clipShape(Capsule())
                        .opacity(customDays == nil ? 0.5 : 1)
                }
                .buttonStyle(ScaleButtonStyle())
                .disabled(customDays == nil)
            }
        }
        .padding(.horizontal, 24)
        .padding(.top, 8)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .colorScheme(.dark)
    }

    private var formButtonsRow: some View {
        HStack(spacing: 8) {
            Button(action: { onBack?() }) {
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
                dismissKeyboard()
                onCreateLink?(enteredAmount, note.trimmingCharacters(in: .whitespaces), expirationDays)
            }) {
                Text("Create link")
                    .font(.scaledSen(18, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 56)
                    .background(AppTheme.purpleCyanGradient)
                    .clipShape(Capsule())
            }
            .buttonStyle(ScaleButtonStyle())
        }
    }

    // MARK: - Result (step "result")

    private var resultCard: some View {
        VStack(spacing: 24) {
            VStack(spacing: 4) {
                Text("Share link to get paid")
                    .font(.scaledSen(20, weight: .bold))
                    .tracking(-0.22)
                    .foregroundColor(AppTheme.primaryText)
                    .multilineTextAlignment(.center)

                HStack(spacing: 4) {
                    ChainLinkIconShape()
                        .fill(AppTheme.primaryText)
                        .frame(width: 16, height: 16)
                    Text(viewModel.linkDisplay)
                        .font(.scaledSen(16, weight: .medium))
                        .tracking(-0.176)
                        .foregroundColor(AppTheme.primaryText)
                        .underline()
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }

            QRCodeCard(payload: viewModel.linkUrl, showLabel: false, invert: true, correctionLevel: "M")

            resultDetailsCard

            resultButtonsRow
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 32)
        .frame(maxWidth: .infinity)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private var resultDetailsCard: some View {
        VStack(spacing: 20) {
            detailRow(label: "Amount") {
                Text(viewModel.amountLabel)
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)
            }
            if !viewModel.note.isEmpty {
                detailRow(label: "Note") {
                    Text(viewModel.note)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Text("Expiry duration")
                        .font(.scaledSen(14))
                        .foregroundColor(AppTheme.secondaryText)
                    Button(action: {
                        withAnimation(.easeInOut(duration: 0.2)) { showExpiryInfo.toggle() }
                    }) {
                        Image("icon-question-line", bundle: NativeUIBundle.bundle)
                            .renderingMode(.template)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 16, height: 16)
                            .foregroundColor(AppTheme.secondaryText)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("About link expiry")
                    Spacer(minLength: 0)
                    Text(viewModel.expiryLabel)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                }
                if showExpiryInfo {
                    Text("After expiry, this link can no longer be used. To receive again, generate a new link.")
                        .font(.scaledSen(12))
                        .foregroundColor(AppTheme.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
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

    private var resultButtonsRow: some View {
        HStack(spacing: 8) {
            Button(action: { onShareLink?() }) {
                HStack(spacing: 4) {
                    Image("icon-share-forward-2-line", bundle: NativeUIBundle.bundle)
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 24, height: 24)
                        .foregroundColor(.white)
                    Text("Share")
                        .font(.scaledSen(18, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .frame(height: 56)
                .background(Color.white.opacity(0.1))
                .clipShape(Capsule())
                .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
            }
            .buttonStyle(ScaleButtonStyle())

            CopyFeedbackButton(action: { onCopyLink?() }) { copied in
                HStack(spacing: 4) {
                    if copied {
                        Image(systemName: "checkmark")
                            .font(.system(size: 20, weight: .semibold))
                            .foregroundColor(.white)
                    } else {
                        Image("icon-file-copy-line", bundle: NativeUIBundle.bundle)
                            .renderingMode(.template)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 24, height: 24)
                            .foregroundColor(.white)
                    }
                    Text(copied ? "Copied!" : "Copy link")
                        .font(.scaledSen(18, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .frame(height: 56)
                .background(AppTheme.purpleCyanGradient)
                .clipShape(Capsule())
            }
        }
    }

    // MARK: - Shared row helpers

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
        UIApplication.shared.sendAction(
            #selector(UIResponder.resignFirstResponder),
            to: nil, from: nil, for: nil
        )
    }
}

// MARK: - Preview

#Preview("Form") {
    let vm = ReceiveMoneyLinkViewModel()
    vm.visible = true
    vm.step = "form"
    vm.userAddress = "honktheg00se.zk.money"
    return ReceiveMoneyLinkContentView(
        viewModel: vm,
        onBack: {},
        onCreateLink: { _, _, _ in },
        onCopyLink: {},
        onShareLink: {}
    )
}

#Preview("Result") {
    let vm = ReceiveMoneyLinkViewModel()
    vm.visible = true
    vm.step = "result"
    vm.userAddress = "honktheg00se.zk.money"
    vm.linkUrl = "https://paylink.zk.money/request#a8Kf3qZ1"
    vm.linkDisplay = "paylink.zk.money/request"
    vm.amountLabel = "$10"
    vm.note = "Pizza dinner"
    vm.expiryLabel = "7 days"
    return ReceiveMoneyLinkContentView(
        viewModel: vm,
        onBack: {},
        onCreateLink: { _, _, _ in },
        onCopyLink: {},
        onShareLink: {}
    )
}
