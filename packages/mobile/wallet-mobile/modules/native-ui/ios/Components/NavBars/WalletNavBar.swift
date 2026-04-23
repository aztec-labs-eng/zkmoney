import SwiftUI

/// Shared header used by wallet-related screens (WalletDetail, WalletHistory).
/// Renders: back arrow (left), wallet name + truncated address (center), wallet icon (right).
struct WalletNavBar: View {
    let walletName: String
    let walletAddress: String
    let walletImageUrl: String?
    let onBack: () -> Void

    var body: some View {
        HStack {
            Button(action: onBack) {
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
                Text(walletName)
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)
                    .tracking(0.3)

                HStack(spacing: 4) {
                    Text(walletAddress)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(Color(hex: "#E1E1E1"))

                    Image(systemName: "link")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundColor(Color(hex: "#E1E1E1").opacity(0.6))
                }
            }

            Spacer()

            // Wallet icon
            if let url = walletImageUrl, let imageURL = URL(string: url) {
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
}
