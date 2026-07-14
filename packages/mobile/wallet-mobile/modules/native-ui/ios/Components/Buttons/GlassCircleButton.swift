import SwiftUI

/// 40x40 glass-circle button used across nav bars and trailing icon slots.
/// Pass `action: nil` for a non-tappable decorative variant (e.g. avatar in trailing slot).
struct GlassCircleButton<Content: View>: View {
    let action: (() -> Void)?
    let accessibilityLabel: String?
    @ViewBuilder let content: () -> Content

    init(
        action: (() -> Void)? = nil,
        accessibilityLabel: String? = nil,
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.action = action
        self.accessibilityLabel = accessibilityLabel
        self.content = content
    }

    var body: some View {
        Group {
            if let action {
                Button(action: action) {
                    content()
                        .frame(width: 40, height: 40)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
            } else {
                content()
                    .frame(width: 40, height: 40)
            }
        }
        .frame(width: 40, height: 40)
        .modifier(LiquidGlassCircleModifier(
            fallbackColor: Color.white.opacity(0.03),
            shadowColor: .black.opacity(0.1),
            shadowRadius: 5.5
        ))
        .modifier(AccessibilityLabelModifier(label: accessibilityLabel))
    }
}

private struct AccessibilityLabelModifier: ViewModifier {
    let label: String?

    func body(content: Content) -> some View {
        if let label {
            content.accessibilityLabel(label)
        } else {
            content
        }
    }
}

// MARK: - Preview

#Preview("Tappable") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        GlassCircleButton(
            action: { print("glass_circle_tapped") },
            accessibilityLabel: "Close"
        ) {
            Image(systemName: "xmark")
                .font(.system(size: 16, weight: .medium))
                .foregroundColor(.white)
        }
    }
}

#Preview("Decorative") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        GlassCircleButton {
            Image(systemName: "person.fill")
                .font(.system(size: 16, weight: .medium))
                .foregroundColor(.white)
        }
    }
}
