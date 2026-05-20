import SwiftUI

struct ConnectWalletContentView: View {
    @ObservedObject var viewModel: ConnectWalletViewModel
    var onWalletTap: ((String) -> Void)?
    var onOtherWalletsTap: (() -> Void)?
    var onTransferManuallyTap: (() -> Void)?
    var onBack: (() -> Void)?

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            ZStack(alignment: .top) {
                // Content
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(spacing: 24) {
                        // Section label + wallet list
                        VStack(alignment: .leading, spacing: 12) {
                            // "Select a wallet" label
                            Text("Select a wallet")
                                .font(.appCaptionMedium)
                                .foregroundStyle(AppTheme.titleTextGradient)

                            // Wallet rows
                            ForEach(viewModel.wallets) { wallet in
                                walletRow(wallet: wallet)
                            }

                            // WalletConnect / Other wallets row
                            Button(action: { onOtherWalletsTap?() }) {
                                HStack(spacing: 12) {
                                    ZStack {
                                        Text("...")
                                            .font(.appSectionHead)
                                            .foregroundColor(AppTheme.secondaryText)
                                            .offset(y: -2)
                                    }
                                    .frame(width: 40, height: 40)
                                    .background(Color.white.opacity(0.1))
                                    .clipShape(Circle())

                                    Text("Wallet Connect")
                                        .font(.appCardTitle)
                                        .foregroundStyle(AppTheme.titleTextGradient)

                                    Spacer()
                                }
                                .padding(12)
                                .cardContainer()
                            }
                            .buttonStyle(ScaleButtonStyle())
                        }
                    }
                    .padding(.horizontal, 24)
                    .padding(.top, 100)
                    .padding(.bottom, 16)
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    PrimaryGradientButton(
                        title: "Transfer manually",
                        style: .dark,
                        action: { onTransferManuallyTap?() }
                    )
                    .padding(.horizontal, 24)
                    .padding(.bottom, 24)
                }

                // Nav bar
                ScreenNavBar(title: "Connect a Wallet", onLeading: dismissBack(animateOut: animateOut))
                    .padding(.horizontal, 16)
                    .background(alignment: .top) {
                        ModalTopBarBackdrop(maskFadeStart: 0.5)
                            .ignoresSafeArea(edges: .top)
                            .allowsHitTesting(false)
                    }
            }
        }
    }

    private func dismissBack(animateOut: @escaping () -> Void) -> () -> Void {
        return {
            animateOut()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                onBack?()
            }
        }
    }

    // MARK: - Wallet Row

    private func walletRow(wallet: WalletItem) -> some View {
        Button(action: { onWalletTap?(wallet.id) }) {
            HStack(spacing: 12) {
                // Wallet icon
                if let url = wallet.imageUrl, let imageURL = URL(string: url) {
                    AsyncImage(url: imageURL) { phase in
                        switch phase {
                        case .success(let image):
                            image
                                .resizable()
                                .aspectRatio(contentMode: .fill)
                        case .failure:
                            walletIconPlaceholder
                        case .empty:
                            walletIconPlaceholder
                        @unknown default:
                            walletIconPlaceholder
                        }
                    }
                    .frame(width: 40, height: 40)
                    .clipShape(Circle())
                } else {
                    walletIconPlaceholder
                }

                // Wallet name
                Text(wallet.name)
                    .font(.appCardTitle)
                    .foregroundStyle(AppTheme.titleTextGradient)

                Spacer()

                // Badges
                if wallet.isConnected {
                    Text("Connected")
                        .font(.appCaptionMedium)
                        .foregroundColor(.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2)
                        .background(AppTheme.purpleCyanGradient)
                        .clipShape(Capsule())
                } else if wallet.isRecent {
                    Text("Recent")
                        .font(.appCaptionMedium)
                        .foregroundColor(.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2)
                        .background(Color(hex: "#1A1A1A"))
                        .overlay(
                            Capsule()
                                .stroke(Color(hex: "#2A2A2A"), lineWidth: 1)
                        )
                        .clipShape(Capsule())
                }
            }
            .padding(12)
            .cardContainer()
        }
        .buttonStyle(ScaleButtonStyle())
    }

    private var walletIconPlaceholder: some View {
        Circle()
            .fill(Color.white.opacity(0.1))
            .frame(width: 40, height: 40)
    }
}

// MARK: - Preview

#Preview("Empty") {
    let vm = ConnectWalletViewModel()
    vm.visible = true
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ConnectWalletContentView(
            viewModel: vm,
            onWalletTap: { id in print("wallet_\(id)") },
            onOtherWalletsTap: { print("other_wallets") },
            onTransferManuallyTap: { print("transfer_manually") },
            onBack: { print("back") }
        )
    }
}

#Preview("With Wallets") {
    let vm = ConnectWalletViewModel()
    vm.visible = true
    vm.wallets = [
        WalletItem(id: "metamask", name: "MetaMask", imageUrl: nil, isConnected: true, isRecent: false),
        WalletItem(id: "rainbow", name: "Rainbow", imageUrl: nil, isConnected: false, isRecent: true),
        WalletItem(id: "trust", name: "Trust Wallet", imageUrl: nil, isConnected: false, isRecent: false),
    ]
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ConnectWalletContentView(
            viewModel: vm,
            onWalletTap: { id in print("wallet_\(id)") },
            onOtherWalletsTap: { print("other_wallets") },
            onTransferManuallyTap: { print("transfer_manually") },
            onBack: { print("back") }
        )
    }
}
