import SwiftUI

struct ActionButtonsView: View {
    let onAddFundsTap: () -> Void
    let onSendFundsTap: () -> Void

    var body: some View {
        HStack(spacing: 32) {
            // Add Funds — Figma: bg rgba(255,255,255,0.2), white plus icon 32x32, shadow
            Button(action: onAddFundsTap) {
                VStack(spacing: 10) {
                    ZStack {
                        PlusIconShape()
                            .fill(Color.white)
                            .frame(width: 20, height: 20)
                    }
                    .frame(width: 64, height: 64)
                    .modifier(LiquidGlassCircleModifier(
                        fallbackColor: AppTheme.addFundsButtonBackground,
                        isProminent: true,
                        shadowColor: .black.opacity(0.1),
                        shadowRadius: 8.6
                    ))

                    Text("Add Funds")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(.white)
                }
                .frame(width: 100)
            }
            .buttonStyle(ScaleButtonStyle())

            // Send Funds — Figma: bg rgba(255,255,255,0.03), #C7CDEA icon 32x32, shadow
            Button(action: onSendFundsTap) {
                VStack(spacing: 10) {
                    ZStack {
                        PaperAirplaneIconShape()
                            .fill(AppTheme.inactiveTabText)
                            .frame(width: 26, height: 26)
                    }
                    .frame(width: 64, height: 64)
                    .modifier(LiquidGlassCircleModifier(
                        fallbackColor: AppTheme.sendFundsButtonBackground,
                        shadowColor: .black.opacity(0.1),
                        shadowRadius: 8.6
                    ))

                    Text("New Payment")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(.white)
                }
                .frame(width: 100)
            }
            .buttonStyle(ScaleButtonStyle())
        }
    }
}
