import SwiftUI

/// "No transactions yet" placeholder used in `ContactDetailContentView`. Falls
/// back to the existing `chat-bubbles` asset shipped with wallet-mobile.
struct ContactDetailEmptyState: View {
    var body: some View {
        VStack(spacing: 24) {
            Image("chat-bubbles", bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(width: 118, height: 121)

            Text("No transactions yet")
                .font(.appCardTitleMedium)
                .foregroundStyle(
                    LinearGradient(
                        colors: [.white, Color(hex: "#DEDEDE")],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
        }
    }
}

// MARK: - Preview

#Preview {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ContactDetailEmptyState()
    }
}
