import SwiftUI

struct HomeBalanceErrorTab: View {
    let message: String
    var closeTitle: String = "Close"
    var reportTitle: String = "Report"
    var onClose: () -> Void
    var onReport: () -> Void

    private static let errorColor = AppTheme.accentPink

    private let brandGradient = AppTheme.purpleCyanGradient

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.appBody)
                    .foregroundColor(Self.errorColor)
                    .padding(.top, 1)

                Text(message)
                    .font(.appBodyMedium)
                    .foregroundColor(Self.errorColor)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: 12) {
                Button(action: onClose) {
                    Text(closeTitle)
                        .font(.appBodySemibold)
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .background(
                            Capsule()
                                .fill(Color.white.opacity(0.05))
                        )
                        .shadow(color: .black.opacity(0.05), radius: 22, x: 0, y: 0)
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityIdentifier("home-balance-error-close")

                Button(action: onReport) {
                    Text(reportTitle)
                        .font(.appBodySemibold)
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .background(Capsule().fill(brandGradient))
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityIdentifier("home-balance-error-report")
            }
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: 8)
                .fill(Self.errorColor.opacity(0.1))
                .overlay(
                    RoundedRectangle(cornerRadius: 8)
                        .strokeBorder(Self.errorColor.opacity(0.1), lineWidth: 1)
                )
        )
    }
}

// MARK: - Preview

#Preview("Default") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HomeBalanceErrorTab(
            message: "We couldn't load your balance. Please try again.",
            onClose: { print("close") },
            onReport: { print("report") }
        )
        .padding(20)
    }
}
