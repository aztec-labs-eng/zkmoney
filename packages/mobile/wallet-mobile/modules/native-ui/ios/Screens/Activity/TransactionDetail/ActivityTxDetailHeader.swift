import SwiftUI

struct ActivityTxDetailHeader: View {
    var title: String = "Transaction details"
    var onClose: () -> Void = {}

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 4) {
                Image(systemName: "clock.arrow.circlepath")
                    .font(.appSectionHead)
                    .foregroundColor(.white)
                Text(title)
                    .font(.appSectionHead)
                    .tracking(0.3)
                    .foregroundStyle(
                        LinearGradient(
                            colors: [.white, Color(hex: "#DEDEDE")],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
            }
            Spacer()
            GlassCircleButton(action: onClose, accessibilityLabel: "Close") {
                Image(systemName: "xmark")
                    .font(.appCardTitle)
                    .foregroundColor(.white)
            }
            .accessibilityIdentifier("tx-detail-close")
        }
    }
}

// MARK: - Preview

#Preview {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ActivityTxDetailHeader(
            title: "Transaction details",
            onClose: { print("close") }
        )
        .padding(24)
    }
}
