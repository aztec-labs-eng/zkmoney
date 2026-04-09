import SwiftUI

// MARK: - Wrapper view that observes the ViewModel

struct AddFundsSheetWrapperView: View {
    @ObservedObject var viewModel: AddFundsSheetViewModel
    var onDismiss: (() -> Void)?
    var onConnectWalletTap: (() -> Void)?
    var onFaucetTap: (() -> Void)?

    @State private var scrimOpacity: Double = 0
    @State private var sheetOffset: CGFloat = UIScreen.main.bounds.height
    @State private var dragOffset: CGFloat = 0
    @State private var pendingDismissWork: DispatchWorkItem?

    var body: some View {
        ZStack {
            // Dark scrim
            Color.black
                .opacity(scrimOpacity)
                .onTapGesture { animateDismiss() }

            // Bottom sheet
            VStack {
                Spacer()

                AddFundsSheetContentView(
                    onConnectWalletTap: {
                        onConnectWalletTap?()
                        animateDismiss()
                    },
                    onFaucetTap: {
                        onFaucetTap?()
                        animateDismiss()
                    }
                )
                .offset(y: sheetOffset + max(dragOffset, 0))
                .gesture(
                    DragGesture()
                        .onChanged { value in
                            if value.translation.height > 0 {
                                dragOffset = value.translation.height
                            }
                        }
                        .onEnded { value in
                            if value.translation.height > 100
                                || value.predictedEndTranslation.height > 200
                            {
                                animateDismiss()
                            } else {
                                withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) {
                                    dragOffset = 0
                                }
                            }
                        }
                )
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(scrimOpacity > 0)
        .onChange(of: viewModel.visible) { newValue in
            if newValue {
                animateIn()
            } else if scrimOpacity > 0 {
                animateDismiss()
            }
        }
    }

    private func animateIn() {
        pendingDismissWork?.cancel()
        pendingDismissWork = nil

        withAnimation(.easeOut(duration: 0.3)) {
            scrimOpacity = 0.85
        }
        withAnimation(.spring(response: 0.45, dampingFraction: 0.92)) {
            sheetOffset = 0
        }
    }

    private func animateDismiss() {
        pendingDismissWork?.cancel()

        withAnimation(.easeIn(duration: 0.2)) {
            scrimOpacity = 0
        }
        withAnimation(.spring(response: 0.3, dampingFraction: 0.95)) {
            sheetOffset = UIScreen.main.bounds.height
            dragOffset = 0
        }

        let work = DispatchWorkItem { [self] in
            onDismiss?()
        }
        pendingDismissWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
    }
}

// MARK: - Sheet Content

struct AddFundsSheetContentView: View {
    var onConnectWalletTap: (() -> Void)?
    var onFaucetTap: (() -> Void)?

    private var safeAreaBottom: CGFloat {
        guard let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let window = windowScene.windows.first else { return 34 }
        return window.safeAreaInsets.bottom
    }

    var body: some View {
        VStack(spacing: 0) {
            // Drag handle
            Capsule()
                .fill(Color.white.opacity(0.3))
                .frame(width: 36, height: 5)
                .padding(.top, 8)
                .padding(.bottom, 12)

            // Content
            VStack(alignment: .leading, spacing: 24) {
                // Title section
                VStack(alignment: .leading, spacing: 4) {
                    TitleGradientText(
                        text: "Fund your account",
                        font: .system(size: 32, weight: .semibold)
                    )

                    Text("Deposit USDC from your wallet to start sending privately")
                        .font(.system(size: 14))
                        .foregroundColor(AppTheme.secondaryText)
                        .lineLimit(nil)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.vertical, 4)
                }

                // Fund type options
                VStack(spacing: 8) {
                    Button(action: {
                        onConnectWalletTap?()
                    }) {
                        connectWalletRow
                    }
                    .buttonStyle(ScaleButtonStyle())

                    bankDepositRow
                        .opacity(0.4)

                    Button(action: {
                        onFaucetTap?()
                    }) {
                        faucetRow
                    }
                    .buttonStyle(ScaleButtonStyle())
                }
            }
            .padding(.horizontal, 24)
            .padding(.bottom, safeAreaBottom + 24)
        }
        .frame(maxWidth: .infinity)
        .background(Color(hex: "#121212"))
        .clipShape(TopRoundedRectangle(radius: 24))
        .shadow(color: .black.opacity(0.5), radius: 26, x: 0, y: 0)
    }

    // MARK: - Connect Wallet Row

    private var connectWalletRow: some View {
        HStack(spacing: 12) {
            Image("usdc-logo", bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(width: 44, height: 44)
                .clipShape(Circle())

            VStack(alignment: .leading, spacing: 4) {
                TitleGradientText(
                    text: "Onchain deposit",
                    font: .system(size: 16, weight: .medium)
                )
                Text("Transfer USDC from your wallet")
                    .font(.system(size: 12))
                    .foregroundColor(AppTheme.secondaryText)
            }

            Spacer()

            Image(systemName: "chevron.right")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color.white.opacity(0.5))
        }
        .padding(.vertical, 16)
        .padding(.horizontal, 12)
        .background(Color.white.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    // MARK: - Bank Deposit Row (disabled)

    private var bankDepositRow: some View {
        HStack(alignment: .top, spacing: 12) {
            ZStack {
                Image(systemName: "creditcard")
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(AppTheme.iconGradient)
            }
            .frame(width: 44, height: 44)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: AppTheme.sendFundsButtonBackground
            ))

            VStack(alignment: .leading, spacing: 4) {
                Text("Bank transfer")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundColor(Color(hex: "#565656"))

                Text("Buy assets directly from your bank")
                    .font(.system(size: 12))
                    .foregroundColor(Color(hex: "#565656"))
            }

            Spacer()

            Text("Coming soon")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(.white)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(AppTheme.purpleCyanGradient)
                .clipShape(Capsule())
        }
        .padding(.vertical, 16)
        .padding(.horizontal, 12)
        .background(Color.white.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    // MARK: - Dev Faucet Row

    private var faucetRow: some View {
        HStack(spacing: 12) {
            ZStack {
                Image(systemName: "drop.fill")
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(AppTheme.iconGradient)
            }
            .frame(width: 44, height: 44)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: AppTheme.sendFundsButtonBackground
            ))

            VStack(alignment: .leading, spacing: 4) {
                TitleGradientText(
                    text: "Dev faucet",
                    font: .system(size: 16, weight: .medium)
                )
                Text("Get test USDC tokens")
                    .font(.system(size: 12))
                    .foregroundColor(AppTheme.secondaryText)
            }

            Spacer()

            Image(systemName: "chevron.right")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color.white.opacity(0.5))
        }
        .padding(.vertical, 16)
        .padding(.horizontal, 12)
        .background(Color.white.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }
}
