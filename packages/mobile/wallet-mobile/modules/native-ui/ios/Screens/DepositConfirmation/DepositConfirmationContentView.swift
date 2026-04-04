import SwiftUI

struct DepositConfirmationContentView: View {
    @ObservedObject var viewModel: DepositConfirmationViewModel
    var onDepositAgainTap: (() -> Void)?
    var onDoneTap: (() -> Void)?
    var onBack: (() -> Void)?

    private let purpleCyanGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .leading,
        endPoint: .trailing
    )

    private var dateLabel: String {
        let formatter = DateFormatter()
        formatter.dateFormat = "dd MMMM"
        return formatter.string(from: Date())
    }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            VStack(spacing: 0) {
                // Nav header
                walletNavBar(animateOut: animateOut)
                    .padding(.horizontal, 16)

                VStack(spacing: 16) {
                    // Date label
                    Text(dateLabel)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                        .padding(.top, 8)

                    // Transaction card
                    transactionCard

                    Spacer()

                    // Action buttons
                    HStack(spacing: 8) {
                        Button(action: { onDepositAgainTap?() }) {
                            Text("Deposit")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundColor(.white)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 14)
                                .background(Color.white.opacity(0.08))
                                .clipShape(Capsule())
                        }
                        .buttonStyle(ScaleButtonStyle())

                        Button(action: { onDoneTap?() }) {
                            Text("Done")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundColor(.white)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 14)
                                .background(purpleCyanGradient)
                                .clipShape(Capsule())
                        }
                        .buttonStyle(ScaleButtonStyle())
                    }
                    .padding(.bottom, 16)
                }
                .padding(.horizontal, 24)
            }
        }
    }

    // MARK: - Wallet Nav Bar

    private func walletNavBar(animateOut: @escaping () -> Void) -> some View {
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

            VStack(spacing: 2) {
                Text(viewModel.walletName)
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)
                    .tracking(0.3)

                HStack(spacing: 4) {
                    Text(viewModel.walletAddress)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(Color(hex: "#E1E1E1"))

                    Image(systemName: "link")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundColor(Color(hex: "#E1E1E1").opacity(0.6))
                }
            }

            Spacer()

            // Wallet icon
            if let url = viewModel.walletImageUrl, let imageURL = URL(string: url) {
                AsyncImage(url: imageURL) { phase in
                    switch phase {
                    case .success(let image):
                        image
                            .resizable()
                            .aspectRatio(contentMode: .fill)
                    default:
                        Image(systemName: "wallet.pass")
                            .font(.system(size: 20))
                            .foregroundColor(.white.opacity(0.3))
                    }
                }
                .frame(width: 40, height: 40)
                .clipShape(Circle())
            } else {
                Image(systemName: "wallet.pass")
                    .font(.system(size: 20))
                    .foregroundColor(.white.opacity(0.3))
                    .frame(width: 40, height: 40)
            }
        }
        .padding(.vertical, 13)
    }

    // MARK: - Transaction Card

    private var transactionCard: some View {
        VStack(spacing: 12) {
            HStack {
                // Deposit icon
                ZStack {
                    Image(systemName: "arrow.down")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(width: 32, height: 32)
                .background(purpleCyanGradient)
                .clipShape(Circle())

                VStack(alignment: .leading, spacing: 2) {
                    Text("Deposit")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)

                    Text("\(viewModel.amount) \(viewModel.currency)")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                }

                Spacer()
            }

            // Status
            statusView
        }
        .padding(16)
        .background(Color.white.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    // MARK: - Status View

    @ViewBuilder
    private var statusView: some View {
        HStack(spacing: 6) {
            switch viewModel.txStatus {
            case "pending":
                ProgressView()
                    .tint(AppTheme.secondaryText)
                    .scaleEffect(0.7)
                Text("Pending...")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)

            case "confirmed":
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 14))
                    .foregroundColor(Color(hex: "#22C55E"))
                Text("Confirmed")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(Color(hex: "#22C55E"))

            case "failed":
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 14))
                    .foregroundColor(Color(hex: "#EF4444"))
                Text(viewModel.txError ?? "Failed")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(Color(hex: "#EF4444"))
                    .lineLimit(2)

            default:
                EmptyView()
            }

            Spacer()
        }
        .padding(.horizontal, 6)
    }
}
