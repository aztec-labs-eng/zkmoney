import SwiftUI

struct ActivityTxDetailHeader: View {
    var title: String = "Transaction details"
    var onClose: () -> Void = {}

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 4) {
                Image(systemName: "clock.arrow.circlepath")
                    .font(.system(size: 18, weight: .regular))
                    .foregroundColor(.white)
                Text(title)
                    .font(.system(size: 18, weight: .regular))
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
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(.white)
            }
            .accessibilityIdentifier("tx-detail-close")
        }
    }
}
