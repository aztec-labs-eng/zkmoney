import SwiftUI

/// "Connect your mobile wallet" — Screen B of the Receive-from-an-Ethereum-address
/// flow (Figma node 7522-5521). A wallet picker: the user chooses Rainbow /
/// MetaMask / Coinbase / WalletConnect, which the React side connects through the
/// real WalletConnect / EIP-681 backend (`useWalletConnect`). Unlike the
/// deposit-flow ConnectWallet screen this has no "Transfer manually" button (the
/// one-time-address screen is the flow entry) and lists WalletConnect as a normal
/// row rather than a separate "other wallets" affordance.
struct ReceiveWalletPickerContentView: View {
    @ObservedObject var viewModel: ReceiveWalletPickerViewModel
    var onWalletTap: ((String) -> Void)?
    var onHelpTap: (() -> Void)?
    var onBack: (() -> Void)?

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            ZStack(alignment: .top) {
                AppTheme.backgroundGradient.ignoresSafeArea()

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Select a wallet")
                            .font(.scaledSen(12, weight: .medium))
                            .foregroundColor(AppTheme.secondaryText)

                        ForEach(viewModel.wallets) { wallet in
                            walletRow(wallet: wallet)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 24)
                    .padding(.top, 100)
                    .padding(.bottom, 24)
                }

                ScreenNavBar(
                    title: "Connect your\nmobile wallet",
                    onLeading: dismissBack(animateOut: animateOut)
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
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { onBack?() }
        }
    }

    // MARK: - Wallet row

    private func walletRow(wallet: WalletItem) -> some View {
        Button(action: { onWalletTap?(wallet.id) }) {
            HStack(spacing: 12) {
                walletLogo(wallet)

                Text(wallet.name)
                    .font(.scaledSen(16, weight: .bold))
                    .foregroundStyle(AppTheme.titleTextGradient)

                Spacer(minLength: 8)

                if wallet.isRecent {
                    Text("Recent")
                        .font(.scaledSen(12, weight: .medium))
                        .foregroundColor(AppTheme.accentGold)
                }
            }
            .padding(12)
            .cardContainer()
        }
        .buttonStyle(ScaleButtonStyle())
    }

    @ViewBuilder
    private func walletLogo(_ wallet: WalletItem) -> some View {
        if wallet.id == "walletconnect" {
            // Generic WalletConnect row — bundled logo (no remote image_url).
            Image("wallet-walletconnect", bundle: NativeUIBundle.bundle)
                .resizable()
                .scaledToFit()
                .frame(width: 40, height: 40)
                .clipShape(Circle())
        } else if let url = wallet.imageUrl, let imageURL = URL(string: url) {
            AsyncImage(url: imageURL) { phase in
                switch phase {
                case .success(let image):
                    image.resizable().aspectRatio(contentMode: .fill)
                default:
                    walletLogoPlaceholder
                }
            }
            .frame(width: 40, height: 40)
            .clipShape(Circle())
        } else {
            walletLogoPlaceholder
        }
    }

    private var walletLogoPlaceholder: some View {
        Circle().fill(Color.white.opacity(0.1)).frame(width: 40, height: 40)
    }
}

// MARK: - Preview

#Preview("Wallet picker") {
    let vm = ReceiveWalletPickerViewModel()
    vm.visible = true
    vm.wallets = [
        WalletItem(id: "rainbow", name: "Rainbow", imageUrl: nil, isConnected: false, isRecent: true),
        WalletItem(id: "metamask", name: "MetaMask", imageUrl: nil, isConnected: false, isRecent: false),
        WalletItem(id: "coinbase", name: "Coinbase", imageUrl: nil, isConnected: false, isRecent: true),
        WalletItem(id: "walletconnect", name: "Wallet Connect", imageUrl: nil, isConnected: false, isRecent: false),
    ]
    return ReceiveWalletPickerContentView(
        viewModel: vm,
        onWalletTap: { _ in },
        onHelpTap: {},
        onBack: {}
    )
}
