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
