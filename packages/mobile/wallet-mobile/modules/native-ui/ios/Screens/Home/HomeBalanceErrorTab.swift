import SwiftUI

struct HomeBalanceErrorTab: View {
    let message: String
    var closeTitle: String = "Close"
    var reportTitle: String = "Report"
    var onClose: () -> Void
    var onReport: () -> Void

    private static let errorColor = Color(hex: "#FE708B")

    private let brandGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .leading,
        endPoint: .trailing
    )

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 14))
                    .foregroundColor(Self.errorColor)
                    .padding(.top, 1)

                Text(message)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(Self.errorColor)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: 12) {
                Button(action: onClose) {
                    Text(closeTitle)
                        .font(.system(size: 14, weight: .semibold))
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
                        .font(.system(size: 14, weight: .semibold))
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
