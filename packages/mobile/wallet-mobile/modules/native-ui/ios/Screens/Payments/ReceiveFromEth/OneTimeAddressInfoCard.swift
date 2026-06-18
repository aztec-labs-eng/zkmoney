import SwiftUI

/// The shared "Risk of loss / changes every time / keep single use" info card.
///
/// Rendered both as the "Additional information" section on the
/// Receive-from-an-Ethereum-address screen (Figma node 7406:7052) and inside
/// the first-tap warning sheet (Figma node 7458:8078). Keeping the three
/// one-time-address points in one place means the screen and the warning sheet
/// can never drift apart.
struct OneTimeAddressInfoCard: View {
    var body: some View {
        VStack(spacing: 32) {
            point(
                icon: "icon-coins-line",
                title: "Risk of loss",
                body: "Only send USDC on Ethereum (ERC20). Sending wrong requires manual recovery."
            )
            point(
                icon: "icon-reset-left-line",
                title: "This address changes every time",
                body: "A new address is generated each time you open this screen. Don't save it for future use."
            )
            point(
                icon: "icon-shield-check-line",
                title: "Keep it single use",
                body: "Sending to this address more than once reduces your privacy. Use it only one time."
            )
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private func point(icon: String, title: String, body: String) -> some View {
        HStack(spacing: 12) {
            Image(icon, bundle: NativeUIBundle.bundle)
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: 24, height: 24)
                .foregroundColor(.white)
                .frame(width: 48, height: 48)
                .background(Color.white.opacity(0.1))
                .clipShape(Circle())

            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)
                Text(body)
                    .font(.scaledSen(12))
                    .foregroundColor(AppTheme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer(minLength: 0)
        }
    }
}

// MARK: - Preview

#Preview("Info card") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        OneTimeAddressInfoCard()
            .padding(24)
    }
}
