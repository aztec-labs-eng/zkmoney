import SwiftUI

struct ConnectWalletContentView: View {
    @ObservedObject var viewModel: ConnectWalletViewModel
    var onWalletTap: ((String) -> Void)?
    var onOtherWalletsTap: (() -> Void)?
    var onTransferManuallyTap: (() -> Void)?
    var onBack: (() -> Void)?

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            VStack(spacing: 0) {
                // Nav bar
                navBar(animateOut: animateOut)
                    .padding(.horizontal, 16)

                // Content
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(spacing: 24) {
                        // Section label + wallet list
                        VStack(alignment: .leading, spacing: 12) {
                            // "Select a wallet" label
                            Text("Select a wallet")
                                .font(.system(size: 12, weight: .medium))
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
                                            .font(.system(size: 18, weight: .semibold))
                                            .foregroundColor(AppTheme.secondaryText)
                                            .offset(y: -2)
                                    }
                                    .frame(width: 40, height: 40)
                                    .background(Color.white.opacity(0.1))
                                    .clipShape(Circle())

                                    Text("Wallet Connect")
                                        .font(.system(size: 16, weight: .bold))
                                        .foregroundStyle(AppTheme.titleTextGradient)

                                    Spacer()
                                }
                                .padding(12)
                                .background(Color.white.opacity(0.05))
                                .clipShape(RoundedRectangle(cornerRadius: 12))
                            }
                            .buttonStyle(ScaleButtonStyle())
                        }

                        // Transfer manually link
                        Button(action: { onTransferManuallyTap?() }) {
                            Text("Transfer manually")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundColor(Color(hex: "#E1E1E1"))
                                .underline()
                        }
                    }
                    .padding(.horizontal, 24)
                    .padding(.top, 8)
                }
            }
        }
    }

    // MARK: - Nav Bar

    private func navBar(animateOut: @escaping () -> Void) -> some View {
        HStack {
            Button(action: {
                animateOut()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                    onBack?()
                }
            }) {
                BackArrowShape()
                    .fill(Color.white)
                    .frame(width: 13, height: 11.25)
            }
            .frame(width: 40, height: 40)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: Color.white.opacity(0.03),
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))

            Spacer()

            Text("Connect a Wallet")
                .font(.system(size: 18, weight: .semibold))
                .foregroundColor(.white)
                .tracking(0.3)

            Spacer()

            Color.clear
                .frame(width: 40, height: 40)
        }
        .padding(.vertical, 13)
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
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(AppTheme.titleTextGradient)

                Spacer()

                // Badges
                if wallet.isConnected {
                    Text("Connected")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2)
                        .background(AppTheme.purpleCyanGradient)
                        .clipShape(Capsule())
                } else if wallet.isRecent {
                    Text("Recent")
                        .font(.system(size: 12, weight: .medium))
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
            .background(Color.white.opacity(0.05))
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(ScaleButtonStyle())
    }

    private var walletIconPlaceholder: some View {
        Circle()
            .fill(Color.white.opacity(0.1))
            .frame(width: 40, height: 40)
    }
}
