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
    var trailingIcon: String? = nil
    var isLoading: Bool = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                HStack(spacing: 4) {
                    Text(title)
                        .font(.appSectionHead)
                        .foregroundColor(.white)
                    if let trailingIcon {
                        Image(systemName: trailingIcon)
                            .font(.appCardTitle)
                            .foregroundColor(.white)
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
        .disabled(isLoading)
    }

    @ViewBuilder private var background: some View {
        switch style {
        case .gradient: AppTheme.purpleCyanGradient
        case .dark:     Color(hex: "#1A1A1A")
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
