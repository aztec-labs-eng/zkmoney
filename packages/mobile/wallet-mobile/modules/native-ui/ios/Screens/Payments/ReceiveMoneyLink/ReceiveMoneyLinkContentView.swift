import SwiftUI
import UIKit

/// "Receive money via link" — the requester-side payment-link flow (Figma nodes
/// 7406:7050 form / 7406:7051 result). One screen with an internal `step` switch:
///
///   form   — collect an OPTIONAL amount / note / expiry for a link that lets
///            anyone pay the user's @tag (Token USDC, Network Ethereum ERC20).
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
    @State private var expiration: PaymentLinkExpiration = .sevenDays
    @State private var expiryExpanded = false
    @FocusState private var customAmountFocused: Bool
    @FocusState private var noteFocused: Bool

    private let chipValues = [10, 25, 50]

    /// Effective amount string for the create payload ("" when none chosen).
    private var enteredAmount: String {
        if let chip = selectedChip { return String(chip) }
        return customAmount.trimmingCharacters(in: .whitespaces)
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

                        if viewModel.step == "result" {
                            additionalInfoSection
                        } else {
                            formButtonsRow
                        }
                    }
                    .padding(.horizontal, 24)
                    .padding(.top, 96)
                    .padding(.bottom, 32)
                }

                ScreenNavBar(
                    title: "Receive money via link",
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
        .onChange(of: viewModel.visible) { isVisible in
            // Reset the form for the next entry so a reopen always starts clean.
            if !isVisible {
                selectedChip = nil
                customAmount = ""
                note = ""
                expiration = .sevenDays
                expiryExpanded = false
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
                    Image("usdc-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 16, height: 16)
                    Text("USDC")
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
                    Text("Ethereum (ERC20)")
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

                if expiryExpanded {
                    VStack(spacing: 12) {
                        ForEach(PaymentLinkExpiration.allCases, id: \.self) { option in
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
                        }
                    }
                    .padding(12)
                    .background(AppTheme.cardSurface)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                }
            }
        }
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
                onCreateLink?(enteredAmount, note.trimmingCharacters(in: .whitespaces), expiration.days)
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
            detailRow(label: "Expiry duration") {
                Text(viewModel.expiryLabel)
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)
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

    private var additionalInfoSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Additional information")
                .font(.scaledSen(16, weight: .bold))
                .tracking(0.3)
                .foregroundStyle(AppTheme.titleTextGradient)

            VStack(spacing: 32) {
                infoPoint(
                    icon: "icon-shield-user-line",
                    title: "About the resolver",
                    body: "A resolver routes the payment to your account. It can see that a payment was made to your @tag, but not your balance or history."
                )
                infoPoint(
                    icon: "icon-calendar-close-line",
                    title: "Link expiry",
                    body: "After expiry, this link can no longer be used. To receive again, generate a new link."
                )
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(AppTheme.cardSurface)
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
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

    private func infoPoint(icon: String, title: String, body: String) -> some View {
        HStack(spacing: 12) {
            Image(icon, bundle: NativeUIBundle.bundle)
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: 24, height: 24)
                .foregroundColor(.white)
                .frame(width: 48, height: 48)
                .background(Color.white.opacity(0.1))
                .clipShape(Circle())

            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)
                Text(body)
                    .font(.scaledSen(12))
                    .foregroundColor(AppTheme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer(minLength: 0)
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
    vm.linkUrl = "https://honktheg00se.zk.money/a8Kf3qZ1"
    vm.linkDisplay = "honktheg00se.zk.money/(...)"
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
