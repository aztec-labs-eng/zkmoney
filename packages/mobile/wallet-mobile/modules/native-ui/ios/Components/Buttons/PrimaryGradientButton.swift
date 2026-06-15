import SwiftUI

/// Full-width capsule primary CTA used across onboarding, account creation, and
/// other high-emphasis flows. Two visual styles: `.gradient` (purple→cyan, the
/// default) and `.dark` (`#1A1A1A` fill + `#2A2A2A` border). Optional SF Symbol
/// trailing icon (e.g. "arrow.right"). Height is fixed at 56pt, label is 18pt
/// semibold white. Caller controls outer width via `.frame(width:)` — default
/// is full-available-width.
struct PrimaryGradientButton: View {
    enum Style {
        case gradient
        case dark
    }

    let title: String
    var style: Style = .gradient
    /// SF Symbol name for a trailing icon. Used across the app's non-onboarding
    /// buttons. Prefer `trailingAsset` for screens that must match exact Figma
    /// glyphs.
    var trailingIcon: String? = nil
    /// Name of a Figma-exported template image in the native-ui asset catalog,
    /// rendered as a 24pt trailing glyph tinted to match the label. Takes
    /// precedence over `trailingIcon` when both are set.
    var trailingAsset: String? = nil
    var isLoading: Bool = false
    /// Faint-but-OPAQUE disabled rendering. Prefer this over dimming the
    /// whole button with `.opacity(...)` at the call site: on transparent
    /// bottom bars the scrolled content shows through a translucent button,
    /// which reads as a rendering glitch. Here the gradient is weakened by
    /// compositing it over a solid dark fill instead, so the capsule stays
    /// fully opaque. Also disables the button.
    var isDisabled: Bool = false
    let action: () -> Void

    private var labelColor: Color {
        isDisabled ? Color.white.opacity(0.5) : .white
    }

    var body: some View {
        Button(action: action) {
            ZStack {
                HStack(spacing: 4) {
                    Text(title)
                        .font(.appSectionHead)
                        .foregroundColor(labelColor)
                    if let trailingAsset {
                        Image(trailingAsset, bundle: NativeUIBundle.bundle)
                            .renderingMode(.template)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 24, height: 24)
                            .foregroundColor(labelColor)
                    } else if let trailingIcon {
                        Image(systemName: trailingIcon)
                            .font(.appCardTitle)
                            .foregroundColor(labelColor)
                    }
                }
                .opacity(isLoading ? 0 : 1)

                if isLoading {
                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                }
            }
            .frame(maxWidth: .infinity)
            .frame(height: 56)
            .background(background)
            .overlay(
                Capsule().strokeBorder(
                    style == .dark ? Color(hex: "#2A2A2A") : Color.clear,
                    lineWidth: 1
                )
            )
            .clipShape(Capsule())
        }
        .buttonStyle(ScaleButtonStyle())
        .disabled(isLoading || isDisabled)
    }

    @ViewBuilder private var background: some View {
        switch style {
        case .gradient:
            if isDisabled {
                // Same hue as the enabled gradient at ~30% strength, but
                // composited over a solid dark base so the result is opaque.
                ZStack {
                    Color(hex: "#1A1A1A")
                    AppTheme.purpleCyanGradient.opacity(0.3)
                }
            } else {
                AppTheme.purpleCyanGradient
            }
        case .dark:
            Color(hex: "#1A1A1A")
        }
    }
}

// MARK: - Preview

#Preview("Gradient") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        PrimaryGradientButton(
            title: "Continue",
            trailingIcon: "arrow.right",
            action: { print("continue_tapped") }
        )
        .padding(20)
    }
}

#Preview("Dark") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        PrimaryGradientButton(
            title: "Skip for now",
            style: .dark,
            action: { print("skip_tapped") }
        )
        .padding(20)
    }
}

#Preview("Loading") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        PrimaryGradientButton(
            title: "Submitting…",
            isLoading: true,
            action: { print("noop") }
        )
        .padding(20)
    }
}
