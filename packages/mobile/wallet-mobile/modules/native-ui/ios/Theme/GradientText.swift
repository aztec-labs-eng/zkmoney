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

/// Text with a white → gray gradient (for section titles, card titles).
struct TitleGradientText: View {
    let text: String
    var font: Font = .appTitleSmall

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
            GradientText(text: "zk.money", font: .scaledSen(18, weight: .semibold, relativeTo: .headline))
            TitleGradientText(text: "Welcome back", font: .appTitleMedium)
            TitleGradientText(text: "Total balance")
        }
        .padding(24)
    }
}
