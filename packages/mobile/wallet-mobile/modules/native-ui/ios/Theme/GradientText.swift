import SwiftUI

/// Text with a purple → cyan gradient mask (for card labels like "zk.money").
struct GradientText: View {
    let text: String
    var font: Font = .appCaption

    var body: some View {
        Text(text)
            .font(font)
            .overlay(AppTheme.purpleCyanGradient)
            .mask(Text(text).font(font))
    }
}

/// Solid-white title text (for section titles, card titles).
struct TitleText: View {
    let text: String
    var font: Font = .appTitleSmall

    var body: some View {
        Text(text)
            .font(font)
            .foregroundColor(.white)
    }
}

// MARK: - Preview

#Preview("Variants") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(alignment: .leading, spacing: 20) {
            GradientText(text: "zk.money", font: .scaledSen(18, weight: .semibold, relativeTo: .headline))
            TitleText(text: "Welcome back", font: .appTitleMedium)
            TitleText(text: "Total balance")
        }
        .padding(24)
    }
}
