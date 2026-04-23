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
                    .font(.system(size: 12))
                    .foregroundColor(AppTheme.secondaryText)
            }

            Spacer()

            Image(systemName: "chevron.right")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color.white.opacity(0.5))
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
    }
}
