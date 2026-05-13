import SwiftUI

/// Reusable contact row used in NewPayment and AddNewContact screens.
struct ContactRowView: View {
    let name: String
    let tag: String

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "person.crop.circle.fill")
                .font(.system(size: 34))
                .foregroundColor(.white.opacity(0.3))
                .frame(width: 44, height: 44)
                .modifier(LiquidGlassCircleModifier(
                    fallbackColor: Color.white.opacity(0.1),
                    shadowColor: .black.opacity(0.1),
                    shadowRadius: 8.6
                ))

            VStack(alignment: .leading, spacing: 4) {
                TitleGradientText(
                    text: name,
                    font: .system(size: 16, weight: .medium)
                )

                Text(tag)
                    .font(.appCaption)
                    .foregroundColor(AppTheme.secondaryText)
            }

            Spacer()

            Image(systemName: "chevron.right")
                .font(.appCaptionMedium)
                .foregroundColor(Color.white.opacity(0.5))
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
    }
}

// MARK: - Preview

#Preview {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 12) {
            ContactRowView(name: "Honk", tag: "@honktheg00se")
            ContactRowView(name: "Alice Doe", tag: "@alice.zk")
        }
        .padding(20)
    }
}
