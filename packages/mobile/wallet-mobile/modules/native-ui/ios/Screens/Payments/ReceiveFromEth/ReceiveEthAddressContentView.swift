import SwiftUI

/// "Receive from Ethereum" — Screen A of the From-an-Ethereum-address
/// receive flow. Matches Figma node 7406:7052.
///
/// Shows a one-time CREATE2 stealth deposit address (BOLD / Ethereum ERC20) the
/// user can Copy, Share, or fund by connecting a mobile wallet. The host presents
/// a first-tap warning sheet (Figma node 7458:8078) before the chosen action
/// proceeds — this view just emits the intent via the `on*Tap` closures.
struct ReceiveEthAddressContentView: View {
    @ObservedObject var viewModel: ReceiveEthAddressViewModel
    var onCopyTap: (() -> Void)?
    var onRefreshTap: (() -> Void)?
    var onShareTap: (() -> Void)?
    var onConnectWalletTap: (() -> Void)?
    var onHelpTap: (() -> Void)?
    var onBack: (() -> Void)?

    /// First-tap gate: the first Copy/Share/Connect tap shows the one-time-address
    /// warning sheet (frame 7458-8078); once acknowledged (per screen session) the
    /// actions fire directly.
    @State private var warningVisible = false
    @State private var warningAcknowledged = false
    @State private var pendingAction: WarningGatedAction?

    /// Copy-button "Copied!" feedback. Driven by the real copy event in
    /// `runAction(.copy)` — NOT the button tap — because the first tap pops the
    /// one-time-address warning instead of copying, and the copy that follows the
    /// user acknowledging the sheet must still flash the confirmation. Mirrors the
    /// shared `CopyFeedbackButton` timing (spring, cancelable 2s reset).
    @State private var copyConfirmed = false
    @State private var copyResetWork: DispatchWorkItem?

    private enum WarningGatedAction { case copy, share, connect }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { _ in
            ZStack(alignment: .top) {
                AuroraBackground()

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(spacing: 40) {
                        networkSection
                        infoSection
                    }
                    .padding(.horizontal, 24)
                    .padding(.top, 96)
                    .padding(.bottom, 32)
                }

                ScreenNavBar(
                    title: "Receive from Ethereum",
                    onLeading: { onBack?() }
                ) {
                    GlassCircleButton(action: { onHelpTap?() }, accessibilityLabel: "Help") {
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
            .floatingSheet(isPresented: $warningVisible) {
                OneTimeAddressWarningSheet(onGotIt: { acknowledgeWarning() })
            }
        }
        .onChange(of: viewModel.visible) { isVisible in
            // Re-arm the one-time-address warning for the next entry — each entry
            // shows a fresh single-use address, so the warning must reappear.
            if !isVisible {
                warningAcknowledged = false
                warningVisible = false
                pendingAction = nil
                copyResetWork?.cancel()
                copyConfirmed = false
            }
        }
    }

    /// Route a Copy/Share/Connect tap through the one-time-address warning the
    /// first time; thereafter fire the action directly.
    private func requestAction(_ action: WarningGatedAction) {
        if warningAcknowledged {
            runAction(action)
        } else {
            pendingAction = action
            warningVisible = true
        }
    }

    private func acknowledgeWarning() {
        warningAcknowledged = true
        warningVisible = false
        if let action = pendingAction {
            pendingAction = nil
            runAction(action)
        }
    }

    private func runAction(_ action: WarningGatedAction) {
        switch action {
        case .copy:
            onCopyTap?()
            flashCopied()
        case .share: onShareTap?()
        case .connect: onConnectWalletTap?()
        }
    }

    /// Flash the Copy button's "Copied!" state for 2s (cancelable so repeated
    /// copies don't flicker). Matches `CopyFeedbackButton`'s behaviour, applied
    /// here from the copy event rather than the tap (see `copyConfirmed`).
    private func flashCopied() {
        withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
            copyConfirmed = true
        }
        copyResetWork?.cancel()
        let work = DispatchWorkItem {
            withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                copyConfirmed = false
            }
        }
        copyResetWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: work)
    }

    // MARK: - Network section (privacy card + address card + "or" + connect card)

    private var networkSection: some View {
        VStack(spacing: 16) {
            privacyCard
            stealthCard
            orDivisor
            connectWalletCard
        }
    }

    private var privacyCard: some View {
        HStack(spacing: 16) {
            Image("privacy-shield-eye", bundle: NativeUIBundle.bundle)
                .resizable()
                .scaledToFit()
                .frame(width: 84, height: 84)

            VStack(alignment: .leading, spacing: 4) {
                Text("Private by default")
                    .font(.scaledSen(20, weight: .bold))
                    .tracking(-0.22)
                    .foregroundColor(AppTheme.primaryText)
                Text("This is a one-time unique address. It can't be linked to your zk.money @tag.")
                    .font(.scaledSen(12))
                    .foregroundColor(AppTheme.primaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer(minLength: 0)
        }
        .padding(24)
        .background(
            LinearGradient(
                colors: [
                    AppTheme.cardGradientStart.opacity(0.82),
                    AppTheme.cardGradientEnd.opacity(0.82),
                ],
                startPoint: .leading,
                endPoint: .trailing
            )
        )
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(AppTheme.cardGradientStart, lineWidth: 1)
        )
    }

    private var stealthCard: some View {
        VStack(spacing: 24) {
            Text("Receive to this unique one-time address")
                .font(.scaledSen(20, weight: .bold))
                .tracking(-0.22)
                .foregroundColor(AppTheme.primaryText)
                .multilineTextAlignment(.center)

            addressDetailCard
            buttonRow
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 32)
        .frame(maxWidth: .infinity)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private var addressDetailCard: some View {
        VStack(spacing: 20) {
            detailRow(label: "Address") {
                HStack(spacing: 6) {
                    Text(truncatedAddress)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                        .lineLimit(1)
                    Button(action: { requestAction(.copy) }) {
                        Group {
                            if copyConfirmed {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundColor(AppTheme.primaryText)
                            } else {
                                Image("icon-file-copy-line", bundle: NativeUIBundle.bundle)
                                    .renderingMode(.template)
                                    .resizable()
                                    .scaledToFit()
                                    .frame(width: 16, height: 16)
                                    .foregroundColor(AppTheme.primaryText)
                            }
                        }
                        .frame(width: 28, height: 28)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(ScaleButtonStyle())
                    .disabled(viewModel.depositAddress.isEmpty)
                    .opacity(viewModel.depositAddress.isEmpty ? 0.5 : 1)
                    .accessibilityLabel("Copy address")
                    // Not warning-gated: regenerating doesn't expose the address.
                    Button(action: { onRefreshTap?() }) {
                        Group {
                            if viewModel.isGenerating {
                                ProgressView()
                                    .tint(.white)
                                    .scaleEffect(0.7)
                                    .frame(width: 16, height: 16)
                            } else {
                                Image(systemName: "arrow.triangle.2.circlepath")
                                    .font(.system(size: 14, weight: .semibold))
                                    .foregroundColor(AppTheme.primaryText)
                                    .frame(width: 16, height: 16)
                            }
                        }
                        .frame(width: 28, height: 28)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(ScaleButtonStyle())
                    .disabled(viewModel.isGenerating)
                    .accessibilityLabel("Generate new address")
                }
            }
            detailRow(label: "Token") {
                HStack(spacing: 6) {
                    Image("bold-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 16, height: 16)
                    Text(viewModel.tokenSymbol)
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
                    Text(viewModel.networkName)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                }
            }
            if let feeText = depositFeeText {
                detailRow(label: "Deposit fee") {
                    Text(feeText)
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

    private var buttonRow: some View {
        HStack(spacing: 12) {
            Button(action: { requestAction(.share) }) {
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

            Button(action: { requestAction(.copy) }) {
                HStack(spacing: 4) {
                    if copyConfirmed {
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
                    Text(copyConfirmed ? "Copied!" : "Copy")
                        .font(.scaledSen(18, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .frame(height: 56)
                .background(AppTheme.purpleCyanGradient)
                .clipShape(Capsule())
            }
            .buttonStyle(ScaleButtonStyle())
        }
        .disabled(viewModel.depositAddress.isEmpty)
        .opacity(viewModel.depositAddress.isEmpty ? 0.5 : 1.0)
    }

    private var orDivisor: some View {
        HStack(spacing: 24) {
            Rectangle().fill(Color.white.opacity(0.1)).frame(height: 1)
            Text("or")
                .font(.scaledSen(14, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)
            Rectangle().fill(Color.white.opacity(0.1)).frame(height: 1)
        }
    }

    private var connectWalletCard: some View {
        Button(action: { requestAction(.connect) }) {
            HStack(spacing: 8) {
                Image("icon-wallet-line", bundle: NativeUIBundle.bundle)
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 24, height: 24)
                    .foregroundColor(.white)
                    .frame(width: 48, height: 48)
                    .background(AppTheme.purpleCyanGradient)
                    .clipShape(Circle())

                VStack(alignment: .leading, spacing: 2) {
                    Text("Connect your mobile wallet")
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                    Text("Use WalletConnect, Rainbow, or MetaMask")
                        .font(.scaledSen(12))
                        .foregroundColor(AppTheme.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Spacer(minLength: 0)

                ChevronRightIconShape()
                    .fill(AppTheme.secondaryText)
                    .frame(width: 7, height: 12)
            }
            .padding(12)
            .frame(maxWidth: .infinity)
            .background(AppTheme.cardSurface)
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(ScaleButtonStyle())
    }

    // MARK: - Additional information section

    private var infoSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Additional information")
                .font(.scaledSen(16, weight: .bold))
                .tracking(0.3)
                .foregroundColor(.white)
            OneTimeAddressInfoCard()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Flat fee row value, once React has read it on-chain. `nil` while unknown
    /// so the row stays hidden rather than showing a fake $0.
    private var depositFeeText: String? {
        guard viewModel.feeReady, let fee = parseAmount(viewModel.depositFee) else { return nil }
        return String(format: "$%.2f", fee)
    }

    /// `0x4a88F2...3d6A9f` — first 8 + "..." + last 6.
    private var truncatedAddress: String {
        let a = viewModel.depositAddress
        if a.isEmpty { return "Generating…" }
        guard a.count > 14 else { return a }
        return "\(a.prefix(8))...\(a.suffix(6))"
    }
}

// MARK: - Preview

#Preview("Address ready") {
    let vm = ReceiveEthAddressViewModel()
    vm.visible = true
    vm.depositAddress = "0x4a88F2C9b1E3aaBcDe19284Cd773d6A9f"
    vm.depositFee = "0.25"
    vm.feeReady = true
    return ReceiveEthAddressContentView(
        viewModel: vm,
        onCopyTap: {},
        onRefreshTap: {},
        onShareTap: {},
        onConnectWalletTap: {},
        onHelpTap: {},
        onBack: {}
    )
}

#Preview("Generating") {
    let vm = ReceiveEthAddressViewModel()
    vm.visible = true
    vm.depositAddress = ""
    vm.isGenerating = true
    return ReceiveEthAddressContentView(viewModel: vm)
}
