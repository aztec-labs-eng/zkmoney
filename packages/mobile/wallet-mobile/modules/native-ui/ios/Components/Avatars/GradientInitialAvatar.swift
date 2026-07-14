import SwiftUI

/// Reusable gradient avatar — a circle filled with a top-leading→bottom-trailing
/// gradient from `colors`, with the first letter of `name` centered. Pass
/// `ringed: true` for the white "story" ring used on the current user across
/// the chat bubbles, amount cards, and detail headers.
struct GradientInitialAvatar: View {
    let name: String
    let colors: [Color]
    let size: CGFloat
    var ringed: Bool = false

    private var ringWidth: CGFloat { size * 0.039 }
    private var ringInset: CGFloat { ringed ? max(2, size * 0.05) : 0 }
    private var fontSize: CGFloat { (size - ringInset * 2) * 0.42 }

    var body: some View {
        ZStack {
            if ringed {
                Circle().strokeBorder(Color.white, lineWidth: ringWidth)
            }
            Circle()
                .fill(
                    LinearGradient(
                        colors: colors,
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
                .overlay(
                    Text(initial)
                        .font(.system(size: fontSize, weight: .semibold))
                        .foregroundColor(.white)
                )
                .padding(ringInset)
        }
        .frame(width: size, height: size)
    }

    private var initial: String {
        String(name.first.map(String.init) ?? "?").uppercased()
    }
}

// MARK: - Preview

#Preview("Default") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        GradientInitialAvatar(
            name: "Honk",
            colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
            size: 64
        )
    }
}

#Preview("Ringed") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        GradientInitialAvatar(
            name: "Alice",
            colors: [AppTheme.accentPink, AppTheme.accentGold],
            size: 96,
            ringed: true
        )
    }
}

#Preview("Sizes") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HStack(spacing: 12) {
            GradientInitialAvatar(name: "A", colors: [AppTheme.purpleAccent, AppTheme.cyanAccent], size: 32)
            GradientInitialAvatar(name: "B", colors: [AppTheme.accentGreen, AppTheme.cyanAccent], size: 48)
            GradientInitialAvatar(name: "C", colors: [AppTheme.accentPink, AppTheme.accentGold], size: 64, ringed: true)
            GradientInitialAvatar(name: "?", colors: [AppTheme.purpleAccent, AppTheme.accentPink], size: 80)
        }
    }
}
