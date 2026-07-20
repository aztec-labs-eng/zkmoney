import SwiftUI

/// Small Liquid Glass pill — `[icon] [label]` or `[label] [icon]`. The base
/// primitive used by `TransactionKindChip`, the contact chat bubbles, and the
/// send/request amount cards. Wraps `LiquidGlassCapsuleModifier` so callers
/// pick up the iOS 26 glass effect with a graceful fallback.
struct LiquidGlassPill: View {
    let label: String
    let icon: String
    /// Optional custom icon view (type-erased). When set, takes precedence over
    /// `icon`. Use this to host a Streamline `Shape` traced from Figma instead
    /// of an SF Symbol — wrap the shape in `AnyView` at the call site.
    var customIcon: AnyView? = nil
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
                iconSlot
                labelView
            } else {
                labelView
                iconSlot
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

    @ViewBuilder
    private var iconSlot: some View {
        if let customIcon = customIcon {
            customIcon
        } else {
            Image(systemName: icon)
                .font(.system(size: iconFontSize, weight: .medium))
                .foregroundColor(foreground)
        }
    }
}

// MARK: - Preview

#Preview("Variants") {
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
