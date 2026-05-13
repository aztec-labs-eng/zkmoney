import SwiftUI

/// Small Liquid Glass pill — `[icon] [label]` or `[label] [icon]`. The base
/// primitive used by `TransactionKindChip`, the contact chat bubbles, and the
/// send/request amount cards. Wraps `LiquidGlassCapsuleModifier` so callers
/// pick up the iOS 26 glass effect with a graceful fallback.
struct LiquidGlassPill: View {
    let label: String
    let icon: String
    var iconLeading: Bool = false
    var foreground: Color = .white
    var tint: Color? = nil
    var tintOpacity: Double = 0
    var fallbackFill: Color = Color.white.opacity(0.03)
    var labelFontSize: CGFloat = 10
    var labelTracking: CGFloat = 0
    var iconFontSize: CGFloat = 9
    var horizontalPadding: CGFloat = 8
    var verticalPadding: CGFloat = 2
    var shadowColor: Color = Color.black.opacity(0.1)
    var shadowRadius: CGFloat = 4

    var body: some View {
        HStack(spacing: 4) {
            if iconLeading {
                iconView
                labelView
            } else {
                labelView
                iconView
            }
        }
        .padding(.horizontal, horizontalPadding)
        .padding(.vertical, verticalPadding)
        .modifier(LiquidGlassCapsuleModifier(
            fallbackColor: fallbackFill,
            tintColor: tint,
            tintOpacity: tintOpacity,
            shadowColor: shadowColor,
            shadowRadius: shadowRadius
        ))
    }

    private var labelView: some View {
        Text(label)
            .font(.system(size: labelFontSize, weight: .medium))
            .tracking(labelTracking)
            .foregroundColor(foreground)
    }

    private var iconView: some View {
        Image(systemName: icon)
            .font(.system(size: iconFontSize, weight: .medium))
            .foregroundColor(foreground)
    }
}

// MARK: - Preview

#Preview {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 16) {
            LiquidGlassPill(label: "Received", icon: "arrowshape.turn.up.left.fill", iconLeading: true)
            LiquidGlassPill(label: "You sent", icon: "arrowshape.turn.up.right.fill")
            LiquidGlassPill(
                label: "You owe",
                icon: "clock.fill",
                foreground: AppTheme.accentGold,
                tint: AppTheme.accentGold,
                tintOpacity: 0.18,
                fallbackFill: AppTheme.accentGold.opacity(0.08)
            )
        }
        .padding(24)
    }
}
