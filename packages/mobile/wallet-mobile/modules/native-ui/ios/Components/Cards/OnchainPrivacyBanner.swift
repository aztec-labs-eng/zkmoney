import SwiftUI

/// Gradient "Private by default" info banner shown at the top of the
/// "Receive money via link" screens (Figma nodes 7406:7050 / 7406:7051).
///
/// Visual treatment mirrors `ReceiveEthAddressContentView.privacyCard` (the same
/// purple→cyan gradient card + shield graphic), with the receive-link copy. Kept
/// as a standalone component so the form and result screens render an identical
/// banner from one source.
struct OnchainPrivacyBanner: View {
    var body: some View {
        HStack(spacing: 10) {
            Image("privacy-shield-eye", bundle: NativeUIBundle.bundle)
                .resizable()
                .scaledToFit()
                .frame(width: 60, height: 60)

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
}

// MARK: - Preview

#Preview("Private by default banner") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        OnchainPrivacyBanner()
            .padding(24)
    }
}
