import SwiftUI

/// Amount-entry screen for the Receive-from-an-Ethereum-address flow (Figma
/// nodes 7585-11042 / 7585-11092). Header = the connected wallet (name +
/// address + a gradient wallet badge); a Balance/MAX row; an amount selector
/// (a small "Receive" pill over a large signless amount); a Token/Network card;
/// and a bottom panel with a "Send money" CTA, quick-amount chips, and the
/// custom numpad. Mirrors the deposit `WalletDetailContentView` mechanics
/// (NumpadView + AmountChipRow + balance parsing) with the Figma receive layout.
struct ReceiveEthAmountContentView: View {
    @ObservedObject var viewModel: ReceiveEthAmountViewModel
    var onSendMoney: ((String) -> Void)?
    var onBack: (() -> Void)?

    @State private var amountText: String = "0"
    @State private var showConfirm: Bool = false

    // MARK: - Derived

    private var amountIsZero: Bool { amountText == "0" || amountText.isEmpty }

    private var amountIsValid: Bool {
        guard let value = Double(amountText.replacingOccurrences(of: ",", with: ".")) else { return false }
        return value > 0
    }

    private var isAwaiting: Bool { viewModel.txStatus == "awaiting_signature" }

    private var walletBalanceAmount: Double? {
        let allowed = CharacterSet(charactersIn: "0123456789.,")
        let sanitized = viewModel.balance.unicodeScalars
            .filter { allowed.contains($0) }
            .map(String.init)
            .joined()
            .replacingOccurrences(of: ",", with: ".")
        guard !sanitized.isEmpty else { return nil }
        return Double(sanitized)
    }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            ZStack(alignment: .top) {
                AppTheme.backgroundGradient.ignoresSafeArea()

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 12) {
                        VStack(spacing: 4) {
                            balanceRow
                            amountSelectorCard
                        }
                        tokenNetworkCard
                    }
                    .padding(.horizontal, 24)
                    .padding(.top, 100)
                    .padding(.bottom, 12)
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    bottomControls
                }

                ScreenNavBar(
                    title: viewModel.walletName.isEmpty ? "Connected wallet" : viewModel.walletName,
                    subtitle: viewModel.walletAddress.isEmpty ? nil : viewModel.walletAddress,
                    onLeading: dismissBack(animateOut: animateOut),
                    trailing: { walletBadge }
                )
                .padding(.horizontal, 16)
                .background(alignment: .top) {
                    ModalTopBarBackdrop(maskFadeStart: 0.5)
                        .ignoresSafeArea(edges: .top)
                        .allowsHitTesting(false)
                }
            }
        }
        .floatingSheet(isPresented: $showConfirm) {
            ReceiveConfirmSheet(
                fromAddress: viewModel.walletAddress,
                amountText: confirmAmountText,
                currency: viewModel.currency,
                networkName: viewModel.networkName,
                onBack: { showConfirm = false },
                onConfirm: confirmSend
            )
        }
        .onChange(of: viewModel.visible) { isVisible in
            if isVisible {
                amountText = "0"
            } else {
                showConfirm = false
            }
        }
    }

    private func dismissBack(animateOut: @escaping () -> Void) -> () -> Void {
        return {
            animateOut()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { onBack?() }
        }
    }

    // MARK: - Header badge (connected-wallet indicator)

    private var walletBadge: some View {
        Image("icon-wallet-line", bundle: NativeUIBundle.bundle)
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .frame(width: 20, height: 20)
            .foregroundColor(.white)
            .frame(width: 44, height: 44)
            .background(AppTheme.purpleCyanGradient)
            .clipShape(Circle())
            .accessibilityHidden(true)
    }

    // MARK: - Balance / MAX

    private var balanceRow: some View {
        HStack(spacing: 0) {
            HStack(spacing: 2) {
                Text("Balance:")
                Text(viewModel.balance)
            }
            .font(.scaledSen(12, weight: .medium))
            .foregroundColor(AppTheme.secondaryText)

            Spacer(minLength: 8)

            Button(action: fillMax) {
                Text("MAX")
                    .font(.scaledSen(12, weight: .medium))
                    .foregroundColor(AppTheme.primaryText)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Use maximum balance")
        }
    }

    private func fillMax() {
        guard let bal = walletBalanceAmount, bal > 0 else { return }
        amountText = bal == bal.rounded() ? String(Int(bal)) : String(bal)
    }

    // MARK: - Amount selector

    private var amountSelectorCard: some View {
        VStack(spacing: 12) {
            LiquidGlassPill(
                label: "Receive",
                icon: "",
                customIcon: AnyView(
                    ShareForwardFillIconShape()
                        .fill(Color.white)
                        .frame(width: 12, height: 12)
                        .scaleEffect(x: -1, y: 1)
                )
            )

            (
                Text("$").foregroundColor(AppTheme.primaryText)
                    + Text(amountText.isEmpty ? "0" : amountText)
                    .foregroundColor(amountIsZero ? AppTheme.secondaryText : AppTheme.primaryText)
            )
            .font(.scaledSen(50, weight: .semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.4)
        }
        .padding(16)
        .frame(maxWidth: .infinity)
        .background(Color.white.opacity(0.1))
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .shadow(color: .black.opacity(0.05), radius: 22, x: 0, y: 0)
    }

    // MARK: - Token / Network

    private var tokenNetworkCard: some View {
        VStack(spacing: 20) {
            detailRow(label: "Token") {
                HStack(spacing: 6) {
                    Image("usdc-logo", bundle: NativeUIBundle.bundle).resizable().scaledToFit().frame(width: 16, height: 16)
                    Text(viewModel.currency)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                }
            }
            detailRow(label: "Network") {
                HStack(spacing: 6) {
                    Image("eth-network-icon", bundle: NativeUIBundle.bundle).resizable().scaledToFit().frame(width: 16, height: 16).clipShape(Circle())
                    Text(viewModel.networkName)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                }
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
        )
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

    // MARK: - Bottom controls (CTA + chips + numpad)

    private var bottomControls: some View {
        VStack(spacing: 12) {
            PrimaryGradientButton(
                title: isAwaiting ? "Awaiting signature..." : "Send money",
                isLoading: isAwaiting,
                action: openConfirm
            )
            .opacity(amountIsValid && !isAwaiting ? 1.0 : 0.3)
            .disabled(!amountIsValid || isAwaiting)
            .accessibilityIdentifier("receive-send-money-cta")

            AmountChipRow(values: [10, 25, 50, 250], glass: false) { amount in
                amountText = String(amount)
            }

            NumpadView(amountText: $amountText)
                .padding(.top, 2)
        }
        .padding(.horizontal, 24)
        .padding(.top, 12)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity)
        .background(
            TopRoundedRectangle(radius: 24)
                .fill(Color(hex: "#161617"))
                .ignoresSafeArea(edges: .bottom)
        )
    }

    private var confirmAmountText: String {
        "$\(amountText)"
    }

    private func openConfirm() {
        guard amountIsValid && !isAwaiting else { return }
        showConfirm = true
    }

    private func confirmSend() {
        // Re-check the guard before firing (mirrors WalletDetail.submitDeposit) so
        // a tap after hand-off has begun can't kick off a second send.
        guard amountIsValid && !isAwaiting else { return }
        showConfirm = false
        onSendMoney?(amountText.replacingOccurrences(of: ",", with: "."))
    }
}

// MARK: - Preview

#Preview("Empty") {
    let vm = ReceiveEthAmountViewModel()
    vm.visible = true
    vm.walletName = "Rainbow"
    vm.walletAddress = "0x4a88F2C9b1E3(...)C7b0E3d6A9f"
    vm.balance = "$200"
    vm.currency = "USDC"
    vm.networkName = "Ethereum (ERC20)"
    return ReceiveEthAmountContentView(viewModel: vm, onSendMoney: { _ in }, onBack: {})
}

#Preview("Amount entered") {
    let vm = ReceiveEthAmountViewModel()
    vm.visible = true
    vm.walletName = "Rainbow"
    vm.walletAddress = "0x4a88F2C9b1E3(...)C7b0E3d6A9f"
    vm.balance = "$200"
    vm.currency = "USDC"
    vm.networkName = "Ethereum (ERC20)"
    let view = ReceiveEthAmountContentView(viewModel: vm, onSendMoney: { _ in }, onBack: {})
    return view
}
