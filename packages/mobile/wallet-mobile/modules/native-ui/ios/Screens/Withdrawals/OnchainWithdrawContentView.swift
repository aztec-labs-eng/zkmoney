import SwiftUI
import UIKit

struct OnchainWithdrawRecentWallet: Identifiable, Equatable {
    let id: String
    let address: String
    let alias: String
    let imageUrl: String?
    let provenance: String
}

struct OnchainWithdrawContentView: View {
    @ObservedObject var viewModel: OnchainWithdrawViewModel
    var onBack: (() -> Void)?
    var onSubmit: ((String, String, String, String) -> Void)?

    @State private var mode: Mode = .recent
    @State private var addressText: String = ""
    @State private var aliasText: String = ""
    @State private var amountText: String = ""
    @State private var provenance: String = "saved-recipient"
    @FocusState private var focusedField: Field?

    private enum Mode {
        case recent
        case form
    }

    private enum Field: Hashable {
        case address
        case amount
    }

    private var canSubmit: Bool {
        validateAddress(addressText) == nil && parsedAmount > 0 && parsedAmount <= viewModel.balanceRaw
    }

    private var parsedAmount: Double {
        Double(amountText.replacingOccurrences(of: ",", with: ".")) ?? 0
    }

    private var displayBalance: String {
        viewModel.balanceDisplay.isEmpty ? "\(String(format: "%.2f", viewModel.balanceRaw)) USDC" : viewModel.balanceDisplay
    }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            ZStack {
                AuroraBackground()

                VStack(spacing: 0) {
                    ScreenNavBar(
                        title: "Onchain Withdraw",
                        onLeading: {
                            // When the screen was entered with a prefill (chat-
                            // bubble Withdraw), the recent-wallets picker isn't
                            // part of the user's mental flow — back should pop
                            // straight out, not surface an unrelated picker.
                            if mode == .form && viewModel.prefillAddress.isEmpty {
                                withAnimation(.spring(response: 0.35, dampingFraction: 0.9)) {
                                    mode = .recent
                                    focusedField = nil
                                }
                            } else {
                                dismiss(animateOut: animateOut)
                            }
                        },
                        trailing: {
                            helpButton
                        }
                    )
                    .padding(.horizontal, 16)

                    Group {
                        switch mode {
                        case .recent:
                            recentWalletsView
                        case .form:
                            formView
                        }
                    }
                    .padding(.horizontal, 24)
                    .padding(.top, 44)
                    .padding(.bottom, 24)
                }
            }
            // Tap-outside-to-dismiss (see equivalent comment in
            // `ContactAmountFlowContentView`).
            .contentShape(Rectangle())
            .onTapGesture { focusedField = nil }
        }
        .onChange(of: viewModel.visible) { visible in
            if visible {
                // Chat-bubble Withdraw entry passes a non-empty prefillAddress
                // and expects the screen to land directly on `.form` with the
                // address pre-populated, skipping the recent-wallets picker.
                // Other entries (openSendToL1) leave prefillAddress empty and
                // get the existing `.recent` landing.
                if !viewModel.prefillAddress.isEmpty {
                    applyPrefill(
                        address: viewModel.prefillAddress,
                        alias: viewModel.prefillAlias,
                        provenance: viewModel.prefillProvenance
                    )
                } else {
                    resetToRecent()
                }
            }
        }
    }

    private var helpButton: some View {
        Button(action: {}) {
            Image(systemName: "questionmark.circle")
                .font(.system(size: 17, weight: .semibold))
                .foregroundColor(AppTheme.cyanAccent)
                .frame(width: 40, height: 40)
                .background(
                    Circle().fill(
                        LinearGradient(
                            colors: [
                                AppTheme.cardGradientStart.opacity(0.15),
                                AppTheme.cardGradientEnd.opacity(0.15),
                            ],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    )
                )
                .overlay(Circle().strokeBorder(AppTheme.divider, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Onchain withdrawal help")
    }

    private var recentWalletsView: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 12) {
                Text("Recent")
                    .font(.appCaptionMedium)
                    .foregroundColor(AppTheme.secondaryText)

                if viewModel.recentWallets.isEmpty {
                    emptyRecentCard
                } else {
                    VStack(spacing: 16) {
                        ForEach(viewModel.recentWallets) { wallet in
                            Button(action: { select(wallet) }) {
                                recentWalletRow(wallet)
                            }
                            .buttonStyle(ScaleButtonStyle())
                        }
                    }
                    .padding(12)
                    .background(
                        RoundedRectangle(cornerRadius: 12)
                            .fill(Color.white.opacity(0.05))
                    )
                }
            }

            Spacer(minLength: 24)

            PrimaryGradientButton(title: "New wallet") {
                startNewWallet()
            }
        }
    }

    private var emptyRecentCard: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("No recent wallets yet")
                .font(.appCardTitle)
                .foregroundColor(AppTheme.primaryText)
            Text("Wallets you previously used for deposits will appear here.")
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12).fill(Color.white.opacity(0.05)))
    }

    private func recentWalletRow(_ wallet: OnchainWithdrawRecentWallet) -> some View {
        HStack(spacing: 8) {
            walletAvatar(imageUrl: wallet.imageUrl)

            VStack(alignment: .leading, spacing: 4) {
                Text(wallet.alias.isEmpty ? "External Wallet" : wallet.alias)
                    .font(.appCardTitleMedium)
                    .foregroundStyle(AppTheme.cardTitleGradient)
                    .lineLimit(1)

                highlightedAddress(wallet.address, size: 12)
                    .lineLimit(1)
            }

            Spacer(minLength: 8)

            ChevronRight()
        }
        .padding(.vertical, 4)
    }

    private var formView: some View {
        VStack(spacing: 0) {
            VStack(spacing: 24) {
                lockedNetworkField
                addressField
                amountField
            }

            Spacer(minLength: 24)

            VStack(spacing: 24) {
                Divider().background(Color.white.opacity(0.14))

                VStack(spacing: 8) {
                    detailRow(label: "Estimated time", value: viewModel.etaText)
                    detailRow(label: "Fees", value: "0 \(viewModel.tokenSymbol)")
                }
            }

            Spacer(minLength: 24)

            Button(action: submit) {
                Text("Withdraw funds")
                    .font(.appSectionHead)
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 56)
                    .background(AppTheme.purpleCyanGradient)
                    .clipShape(Capsule())
            }
            .buttonStyle(ScaleButtonStyle())
            .disabled(!canSubmit)
            .opacity(canSubmit ? 1 : 0.3)
            .accessibilityLabel(canSubmit ? "Withdraw funds" : "Withdraw funds disabled")
        }
    }

    private var lockedNetworkField: some View {
        inputGroup(label: "Network") {
            HStack {
                Text("Ethereum(ERC20)")
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.primaryText)
                Spacer()
                Image(systemName: "lock.fill")
                    .font(.appBody)
                    .foregroundColor(AppTheme.secondaryText)
            }
            .withdrawInputChrome()
        }
    }

    private var addressField: some View {
        inputGroup(label: "Address") {
            HStack(spacing: 8) {
                TextField("Enter or paste address", text: $addressText)
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.primaryText)
                    .keyboardType(.asciiCapable)
                    .autocorrectionDisabled(true)
                    .textInputAutocapitalization(.never)
                    .focused($focusedField, equals: .address)

                Button(action: pasteAddress) {
                    ScanIconShape()
                        .fill(AppTheme.primaryText)
                        .frame(width: 18, height: 18)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Paste address")
            }
            .withdrawInputChrome()
        }
    }

    private var amountField: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text("Amount")
                    .font(.appBody)
                    .foregroundColor(AppTheme.secondaryText)
                Spacer()
                Text("Balance: \(displayBalance)")
                    .font(.appBody)
                    .foregroundColor(AppTheme.secondaryText)
            }

            HStack(spacing: 8) {
                TextField("Minimum amount 1.00", text: $amountText)
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.primaryText)
                    .keyboardType(.decimalPad)
                    .focused($focusedField, equals: .amount)
                    .onChange(of: amountText) { newValue in
                        let sanitized = sanitizedAmount(newValue)
                        if sanitized != newValue {
                            amountText = sanitized
                        }
                    }

                Button(action: useMax) {
                    Text("Max")
                        .font(.appCardTitleMedium)
                        .foregroundColor(AppTheme.primaryText)
                }
                .buttonStyle(.plain)
            }
            .withdrawInputChrome(isFocused: focusedField == .amount)
        }
    }

    private func inputGroup<Content: View>(
        label: String,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
            content()
        }
    }

    private func detailRow(label: String, value: String) -> some View {
        HStack {
            Text(label)
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
            Spacer()
            Text(value.isEmpty ? "~15 minutes" : value)
                .font(.appBodyMedium)
                .foregroundColor(.white)
        }
        .padding(.vertical, 4)
    }

    private func select(_ wallet: OnchainWithdrawRecentWallet) {
        applyPrefill(address: wallet.address, alias: wallet.alias, provenance: wallet.provenance)
    }

    /// Pre-populate the form fields and switch to `.form` mode. Shared by
    /// the recent-wallet `select(_:)` path and the chat-bubble entry path
    /// (driven via `viewModel.prefillAddress`).
    private func applyPrefill(address: String, alias: String, provenance prefillProvenance: String) {
        addressText = address
        aliasText = alias
        provenance = prefillProvenance.isEmpty ? "deposit-attested" : prefillProvenance
        amountText = ""
        withAnimation(.spring(response: 0.35, dampingFraction: 0.9)) {
            mode = .form
            focusedField = .amount
        }
    }

    private func startNewWallet() {
        addressText = ""
        aliasText = ""
        provenance = "saved-recipient"
        amountText = ""
        withAnimation(.spring(response: 0.35, dampingFraction: 0.9)) {
            mode = .form
            focusedField = .address
        }
    }

    private func submit() {
        guard canSubmit else { return }
        focusedField = nil
        onSubmit?(
            addressText.trimmingCharacters(in: .whitespacesAndNewlines),
            aliasText.trimmingCharacters(in: .whitespacesAndNewlines),
            amountText.trimmingCharacters(in: .whitespacesAndNewlines),
            provenance
        )
    }

    private func pasteAddress() {
        let pasted = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !pasted.isEmpty {
            addressText = pasted
        }
    }

    private func useMax() {
        let raw = viewModel.balanceRaw
        if raw == floor(raw) {
            amountText = String(Int(raw))
        } else {
            amountText = String(format: "%g", raw)
        }
    }

    private func sanitizedAmount(_ value: String) -> String {
        var seenSeparator = false
        var result = ""
        for char in value {
            if char.isNumber {
                result.append(char)
            } else if (char == "." || char == ",") && !seenSeparator {
                seenSeparator = true
                result.append(".")
            }
        }
        return result
    }

    private func resetToRecent() {
        mode = .recent
        addressText = ""
        aliasText = ""
        amountText = ""
        provenance = "saved-recipient"
        focusedField = nil
    }

    private func dismiss(animateOut: @escaping () -> Void) {
        // Drop focus before the modal animates out so the decimal-pad
        // keyboard collapses in sync with the dismissal animation. Otherwise
        // the keyboard can outlive the modal — the focusedField change only
        // fires when the field is still on screen.
        focusedField = nil
        animateOut()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
            onBack?()
        }
    }

    private func validateAddress(_ input: String) -> String? {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("0x"), trimmed.count == 42 else { return "Invalid address" }
        guard trimmed.dropFirst(2).allSatisfy({ $0.isHexDigit }) else { return "Invalid address" }
        return nil
    }
}

@ViewBuilder
private func walletAvatar(imageUrl: String?) -> some View {
    if let url = imageUrl, let imageURL = URL(string: url) {
        AsyncImage(url: imageURL) { phase in
            switch phase {
            case .success(let image):
                image
                    .resizable()
                    .aspectRatio(contentMode: .fill)
            default:
                WalletFallbackIcon()
            }
        }
        .frame(width: 44, height: 44)
        .clipShape(Circle())
    } else {
        WalletFallbackIcon()
            .frame(width: 44, height: 44)
    }
}

struct WalletFallbackIcon: View {
    var body: some View {
        ZStack {
            Circle()
                .fill(Color.white.opacity(0.03))
                .overlay(Circle().strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
            Image(systemName: "wallet.pass")
                .font(.system(size: 18, weight: .regular))
                .foregroundColor(.white)
        }
    }
}

@ViewBuilder
func highlightedAddress(_ address: String, size: CGFloat) -> some View {
    let display = compactAddress(address)
    if display.count > 8 {
        let prefix = String(display.prefix(4))
        let suffix = String(display.suffix(4))
        let middle = String(display.dropFirst(4).dropLast(4))
        (
            Text(prefix)
                .font(.system(size: size, weight: .bold, design: .monospaced))
                .foregroundColor(.white)
            + Text(middle)
                .font(.system(size: size, weight: .regular, design: .monospaced))
                .foregroundColor(AppTheme.secondaryText)
            + Text(suffix)
                .font(.system(size: size, weight: .bold, design: .monospaced))
                .foregroundColor(.white)
        )
    } else {
        Text(display)
            .font(.system(size: size, weight: .regular, design: .monospaced))
            .foregroundColor(AppTheme.secondaryText)
    }
}

func compactAddress(_ address: String) -> String {
    guard address.count > 14 else { return address }
    return "\(address.prefix(6))(…)\(address.suffix(6))"
}

private extension View {
    func withdrawInputChrome(isFocused: Bool = false) -> some View {
        self
            .padding(.horizontal, 12)
            .padding(.vertical, 16)
            .frame(maxWidth: .infinity)
            .background(AppTheme.primaryText.opacity(0.05))
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(
                        isFocused ? AppTheme.secondaryText : AppTheme.secondaryText.opacity(0.15),
                        lineWidth: 1
                    )
            )
            .clipShape(RoundedRectangle(cornerRadius: 12))
    }
}

// MARK: - Preview

#Preview("Empty Recent") {
    let vm = OnchainWithdrawViewModel()
    vm.visible = true
    vm.recentWallets = []
    vm.balanceDisplay = "500.00 USDC"
    vm.balanceRaw = 500
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        OnchainWithdrawContentView(
            viewModel: vm,
            onBack: { print("back") },
            onSubmit: { addr, alias, amount, prov in
                print("submit \(addr) \(alias) \(amount) \(prov)")
            }
        )
    }
}

#Preview("With Recent Wallets") {
    let vm = OnchainWithdrawViewModel()
    vm.visible = true
    vm.recentWallets = [
        OnchainWithdrawRecentWallet(
            id: "1",
            address: "0x1234567890abcdef1234567890abcdef12345678",
            alias: "Trezor",
            imageUrl: nil,
            provenance: "deposit-attested"
        ),
        OnchainWithdrawRecentWallet(
            id: "2",
            address: "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
            alias: "Cold Storage",
            imageUrl: nil,
            provenance: "saved-recipient"
        ),
    ]
    vm.balanceDisplay = "1,234.56 USDC"
    vm.balanceRaw = 1234.56
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        OnchainWithdrawContentView(
            viewModel: vm,
            onBack: { print("back") },
            onSubmit: { _, _, _, _ in print("submit") }
        )
    }
}
