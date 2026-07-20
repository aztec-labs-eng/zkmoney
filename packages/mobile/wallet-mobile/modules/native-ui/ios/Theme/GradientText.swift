import SwiftUI

/// Text with a purple → cyan gradient mask (for card labels like "zk.money").
struct GradientText: View {
    let text: String
    var font: Font = .system(size: 12, weight: .regular)

    var body: some View {
        Text(text)
            .font(font)
            .overlay(AppTheme.purpleCyanGradient)
            .mask(Text(text).font(font))
    }
}

/// Text with a white → gray gradient (for section titles, card titles).
struct TitleGradientText: View {
    let text: String
    var font: Font = .system(size: 20, weight: .semibold)

    var body: some View {
        Text(text)
            .font(font)
            .overlay(AppTheme.titleTextGradient)
            .mask(Text(text).font(font))
    }
}

// MARK: - Preview

#Preview("Variants") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(alignment: .leading, spacing: 20) {
            GradientText(text: "zk.money", font: .system(size: 18, weight: .semibold))
            TitleGradientText(text: "Welcome back", font: .system(size: 24, weight: .semibold))
            TitleGradientText(text: "Total balance")
        }
        .padding(24)
    }
}
