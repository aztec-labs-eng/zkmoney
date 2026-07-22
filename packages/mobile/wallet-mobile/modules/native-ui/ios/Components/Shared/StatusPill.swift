import SwiftUI

/// Flat status tag — a small `[icon] [label]` pill with a translucent white
/// background and a 4pt rounded-rectangle clip. Used for transaction status
/// badges (Successful / Unclaimed / You owe) and similar verification /
/// state indicators.
///
/// Distinct from `LiquidGlassPill`, which is a Capsule with the iOS 26 glass
/// effect — that primitive is for tiny accent badges (chat bubbles, transaction
/// kind chips). `StatusPill` is for prominent state indication where the flat
/// look reads better and labels are larger (14pt vs 10pt).
///
/// Pass `icon: nil` for label-only pills (e.g. an "Unverified" state).
struct StatusPill: View {
    let label: String
    var icon: String? = nil
    var labelColor: Color = .white
    var iconColor: Color = .white

    var body: some View {
        HStack(spacing: 4) {
            if let icon {
                Image(systemName: icon)
                    .font(.appCaptionMedium)
                    .foregroundColor(iconColor)
            }
            Text(label)
                .font(.appBodyMedium)
                .foregroundColor(labelColor)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(
            RoundedRectangle(cornerRadius: 4)
                .fill(Color.white.opacity(0.1))
        )
    }
}

// MARK: - Preview

#Preview("Variants") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 16) {
            StatusPill(label: "Successful", icon: "checkmark.circle.fill", iconColor: AppTheme.accentGreen)
            StatusPill(label: "Unclaimed", icon: "clock.fill", iconColor: AppTheme.accentGold)
            StatusPill(label: "You owe", icon: "exclamationmark.circle.fill", labelColor: AppTheme.accentPink, iconColor: AppTheme.accentPink)
            StatusPill(label: "Unverified")
        }
        .padding(24)
    }
}
