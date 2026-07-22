import SwiftUI

/// 44pt Liquid Glass circle containing an SF Symbol. Uses the same
/// `LiquidGlassCircleModifier` as `ContactRowView` in the New Payment screen
/// so the glass effect on iOS 26+ is consistent across the app.
struct IconCircle: View {
    let systemName: String
    var size: CGFloat = 44
    var glyphSize: CGFloat = 18

    var body: some View {
        IconCircleChrome(size: size) {
            Image(systemName: systemName)
                .font(.system(size: glyphSize, weight: .semibold))
                .foregroundColor(.white)
        }
    }
}

/// Same chrome as `IconCircle`, but hosting a custom SwiftUI icon view
/// (e.g. a `Shape` traced from Figma) instead of an SF Symbol. Use when
/// the design calls for a specific glyph that doesn't have a matching SF
/// Symbol (the X/Twitter logo, Streamline Remix icons, etc.).
struct IconCircleChrome<Icon: View>: View {
    var size: CGFloat = 44
    @ViewBuilder var icon: () -> Icon
    var body: some View {
        ZStack { icon() }
            .frame(width: size, height: size)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: Color.white.opacity(0.20),
                shadowColor: .black.opacity(0.10),
                shadowRadius: 8
            ))
    }
}

/// Small chevron used in trailing position on settings rows — matches the
/// Figma `micro/chevron-right` glyph styling.
struct RowChevron: View {
    var body: some View {
        ChevronRightIconShape()
            .fill(Color.white.opacity(0.5))
            .frame(width: 5, height: 8.5)
    }
}

// MARK: - Preview

#Preview("Variants") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HStack(spacing: 16) {
            IconCircle(systemName: "person.crop.circle")
            IconCircle(systemName: "lock.shield")
            IconCircle(systemName: "bell.fill", size: 56, glyphSize: 22)
            RowChevron()
        }
        .padding(24)
    }
}
